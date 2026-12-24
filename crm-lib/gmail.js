// J&J CRM: its own Gmail connection. Reads mail (never sends, changes or deletes any), files every
// J&J email on the right contact, job and invoice, keeps project drafts current, and runs whenever an
// open CRM checks in (every 25 seconds) or Google tells us new mail arrived.
// Google sign-in: gmail.readonly only. Keys are kept sealed in the database, never shown again.
import { PRO_SCHEMA } from './pro.js';

export const GMAIL_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS gmail_accounts (email TEXT PRIMARY KEY, refresh TEXT NOT NULL, history_id TEXT, last_sync_at TEXT, last_ok_at TEXT, last_error TEXT, drafts_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
  "CREATE TABLE IF NOT EXISTS gmail_queue (account TEXT NOT NULL, msg_id TEXT NOT NULL, added_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (account, msg_id))",
  // So the 25-second check-in reads a handful of rows, not whole tables.
  'CREATE INDEX IF NOT EXISTS contacts_updated ON contacts(updated_at)',
  'CREATE INDEX IF NOT EXISTS jobs_updated ON jobs(updated_at)',
  'CREATE INDEX IF NOT EXISTS invoices_updated ON invoices(updated_at)',
  'CREATE INDEX IF NOT EXISTS mail_drafts_updated ON mail_drafts(updated_at)',
];
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const OWN = ['jaden@jjcoastalcomplete.pro', 'info@jjcoastalcomplete.pro', 'amber@jjcoastalcomplete.pro', 'crm@in.jjcoastalcomplete.pro', 'jadencolemeadows@gmail.com'];
const FREE = /^(gmail|googlemail|yahoo|aol|outlook|hotmail|icloud|msn|live|comcast|att|verizon|me|mac|proton|protonmail)\./i;
const AUTO_SENDER = /(no-?reply|do-?not-?reply|donotreply|notifications?@|notify@|alerts?@|news(letter)?@|marketing@|mailer-daemon|postmaster|bounce)/i;
const AUTO_DOMAIN = /@([a-z0-9-]+\.)*(google|gmail|googlemail|mercury|twilio|stripe|hubspot|ahrefs|facebookmail|meta|cloudflare|apple|amazon|amazonses|paypal|intuit|linkedin|indeed)\.com$/i;
const MAX_MSGS = 8; // messages read per check per inbox (free plan: at most 50 outside calls and little CPU per request)

let schemaReady = false;
async function ensure(db) {
  if (schemaReady) return;
  await db.batch([...PRO_SCHEMA, ...GMAIL_SCHEMA].map((q) => db.prepare(q)));
  await db.prepare('ALTER TABLE mail_drafts ADD COLUMN msg_id TEXT').run().catch(() => {});
  schemaReady = true;
}
const setKV = (db, k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, v);
const getKV = async (db, k) => { const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(k).first(); return r ? r.value : null; };
const utc = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

// ---------- Google sign-in ----------
export async function gmailConf(db, h) {
  const id = await getKV(db, 'gmail_client_id'), sec = await getKV(db, 'gmail_client_secret');
  if (!id || !sec) return null;
  try { return { id, secret: await h.unseal(db, h.env, sec) }; } catch { return null; }
}
export async function startUrl(db, h, origin, hint) {
  const conf = await gmailConf(db, h);
  if (!conf) return null;
  const state = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await db.batch([setKV(db, 'gmail_oauth_state', state), setKV(db, 'gmail_oauth_state_at', String(Date.now()))]);
  const p = new URLSearchParams({ client_id: conf.id, redirect_uri: origin + '/crm/gmail/callback', response_type: 'code', scope: SCOPE + ' email', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state });
  if (hint) p.set('login_hint', hint);
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString();
}
export async function finishSignIn(db, h, origin, url) {
  await ensure(db);
  const code = url.searchParams.get('code'), state = url.searchParams.get('state');
  const want = await getKV(db, 'gmail_oauth_state'), at = Number(await getKV(db, 'gmail_oauth_state_at') || 0);
  if (url.searchParams.get('error')) return { ok: false, error: 'Google sign-in was cancelled.' };
  if (!code || !state || state !== want || Date.now() - at > 15 * 60000) return { ok: false, error: 'That sign-in link expired. Tap Connect again.' };
  await db.prepare("DELETE FROM settings WHERE key IN ('gmail_oauth_state','gmail_oauth_state_at')").run();
  const conf = await gmailConf(db, h);
  const tr = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: conf.id, client_secret: conf.secret, redirect_uri: origin + '/crm/gmail/callback', grant_type: 'authorization_code' }) }).then((r) => r.json()).catch(() => ({}));
  if (!tr.access_token) return { ok: false, error: 'Google did not finish the sign-in (' + (tr.error_description || tr.error || 'no answer') + ').' };
  if (!tr.refresh_token) return { ok: false, error: 'Google did not give the CRM a lasting key. Remove the CRM in your Google account permissions, then tap Connect again.' };
  const prof = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: 'Bearer ' + tr.access_token } }).then((r) => r.json()).catch(() => ({}));
  if (!prof.emailAddress) return { ok: false, error: 'Signed in, but Gmail did not answer. Is the Gmail API turned on in Google Cloud?' };
  const email = prof.emailAddress.toLowerCase();
  await db.prepare('INSERT INTO gmail_accounts (email, refresh, history_id) VALUES (?, ?, NULL) ON CONFLICT(email) DO UPDATE SET refresh = excluded.refresh, history_id = NULL, last_error = NULL')
    .bind(email, await h.seal(db, h.env, tr.refresh_token)).run();
  tokens.set(email, { t: tr.access_token, exp: Date.now() + (tr.expires_in || 3000) * 1000 - 60000 });
  return { ok: true, email };
}

const tokens = new Map();
async function accessToken(db, h, acct) {
  const hit = tokens.get(acct.email);
  if (hit && hit.exp > Date.now()) return hit.t;
  const conf = await gmailConf(db, h);
  if (!conf) throw new Error('Gmail sign-in keys are missing in Settings.');
  const refresh = await h.unseal(db, h.env, acct.refresh);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: conf.id, client_secret: conf.secret, refresh_token: refresh, grant_type: 'refresh_token' }) }).then((x) => x.json()).catch(() => ({}));
  if (!r.access_token) throw new Error(r.error === 'invalid_grant' ? 'Google sign-in ran out. Tap Reconnect.' : 'Google did not give a key (' + (r.error || 'no answer') + ').');
  tokens.set(acct.email, { t: r.access_token, exp: Date.now() + (r.expires_in || 3000) * 1000 - 60000 });
  return r.access_token;
}
async function gget(tok, path) {
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me' + path, { headers: { Authorization: 'Bearer ' + tok }, signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return { notFound: true };
  if (!r.ok) throw new Error('Gmail said ' + r.status);
  return r.json();
}

// ---------- reading a message ----------
const b64url = (s) => { try { const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/')); return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))); } catch { return ''; } };
function partText(p, type) {
  if (!p) return '';
  if (p.mimeType === type && p.body && p.body.data) return b64url(p.body.data);
  for (const c of p.parts || []) { const t = partText(c, type); if (t) return t; }
  return '';
}
const htmlText = (s) => s.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n');
function cutQuoted(t) {
  const lines = String(t || '').replace(/\r/g, '').split('\n'), out = [];
  for (const l of lines) {
    if (/^On .{6,200}wrote:\s*$/.test(l) || /^-{2,}\s*Original Message/i.test(l) || /^From: .+/.test(l) && out.length > 2 || /^-{5,} Forwarded message/.test(l)) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').trim().slice(0, 3000);
}
const addrs = (v) => (String(v || '').match(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map((a) => a.toLowerCase());
const nameOf = (v) => { const m = /^\s*"?([^"<]+?)"?\s*</.exec(String(v || '')); return m ? m[1].trim() : ''; };
export function readMessage(m) {
  const hd = {}; for (const x of (m.payload && m.payload.headers) || []) hd[x.name.toLowerCase()] = x.value;
  let text = partText(m.payload, 'text/plain');
  if (!text) { const html = partText(m.payload, 'text/html'); text = html ? htmlText(html) : (m.snippet || ''); }
  return { id: m.id, thread: m.threadId, labels: m.labelIds || [], at: Number(m.internalDate) || Date.now(), from: addrs(hd.from)[0] || '', fromName: nameOf(hd.from), to: addrs(hd.to), cc: addrs(hd.cc), subject: (hd.subject || '').trim(), auto: (hd['auto-submitted'] && hd['auto-submitted'] !== 'no') || !!hd['list-unsubscribe'] || /bulk|list|junk/i.test(hd.precedence || ''), text: cutQuoted(text), raw: text };
}

// ---------- filing ----------
function matcher(contacts) {
  const byEmail = new Map(), byDomain = new Map();
  for (const c of contacts) {
    if (!c.email) continue;
    const e = c.email.toLowerCase(); byEmail.set(e, c);
    const d = e.split('@')[1]; if (d && !FREE.test(d)) byDomain.set(d, byDomain.has(d) ? null : c);
  }
  return (a) => byEmail.get(a) || (byDomain.get(a.split('@')[1]) || null);
}
const isBounce = (msg) => /mailer-daemon|postmaster/i.test(msg.from) || /delivery status notification|undeliverable|mail delivery failed|returned to sender|delivery has failed/i.test(msg.subject);
const isAutoReply = (msg) => /^(automatic reply|auto:|autoreply|auto-reply|out of (the )?office)/i.test(msg.subject) || /we appreciate you contacting us|this is an automated|out of the office|we have received your (message|email)|ticket (number|#)/i.test(msg.raw.slice(0, 600));
const optOut = (t) => /\b(unsubscribe|remove me|not interested|stop emailing|do not contact|take me off)\b/i.test(t.slice(0, 800));

export async function fileMessages(db, h, acct, msgs) {
  if (!msgs.length) return { filed: 0, unfiled: 0, replies: [] };
  const own = new Set([...OWN, acct.email, ...(await db.prepare('SELECT email FROM gmail_accounts').all()).results.map((r) => r.email)]);
  const cts = (await db.prepare("SELECT id, kind, status, name, company, source, project, lower(email) AS email FROM contacts WHERE email IS NOT NULL AND email <> ''").all()).results;
  const match = matcher(cts);
  const business = /@jjcoastalcomplete\.pro$/.test(acct.email);
  const today = h.todayET();
  let filed = 0, unfiled = 0; const replies = [];
  for (const msg of msgs) {
    if (msg.labels.includes('DRAFT') || msg.labels.includes('SPAM') || msg.labels.includes('TRASH') || msg.labels.includes('CHAT')) continue;
    const out = msg.labels.includes('SENT') || own.has(msg.from);
    let others = out ? [...msg.to, ...msg.cc].filter((a) => !own.has(a)) : [msg.from].filter((a) => a && !own.has(a));
    if (!others.length) continue; // only between Jaden's own addresses
    const bounce = !out && isBounce(msg);
    if (bounce) { const orig = addrs(msg.raw).filter((a) => !own.has(a) && !/mailer-daemon|postmaster|google/i.test(a)); if (orig.length) others = [orig[0]]; }
    const created = utc(msg.at);
    const inv = /\bJJ-\d{4}\b/.exec(msg.subject + ' ' + msg.raw.slice(0, 2000));
    let invRow = null;
    if (inv) invRow = await db.prepare('SELECT contact_id, job_id FROM invoices WHERE number = ?').bind(inv[0]).first();
    const targets = [];
    if (invRow) targets.push({ id: invRow.contact_id, job: invRow.job_id, addr: others[0] });
    for (const a of others) { const c = match(a); if (c && !targets.some((t) => t.id === c.id)) targets.push({ id: c.id, job: null, addr: a, c }); }
    const categoryJunk = msg.labels.some((l) => /^CATEGORY_(PROMOTIONS|SOCIAL|FORUMS|UPDATES)$/.test(l));
    const automated = !out && (AUTO_SENDER.test(msg.from) || AUTO_DOMAIN.test(msg.from) || categoryJunk || (msg.auto && !isAutoReply(msg)));
    if (!targets.length) {
      if (!business || automated || bounce) continue;
      if (!out && !(msg.labels.includes('CATEGORY_PERSONAL') || msg.labels.includes('IMPORTANT') || msg.labels.includes('INBOX'))) continue;
      const addr = others[0];
      const hidden = await db.prepare("SELECT 1 FROM mail_unfiled WHERE addr = ? AND status = 'hidden' LIMIT 1").bind(addr).first();
      if (hidden) continue;
      const r = await db.prepare('INSERT OR IGNORE INTO mail_unfiled (ext_id, account, direction, addr, name, subject, body, url, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(`mail:${msg.from}:${Math.floor(msg.at / 1000)}`, acct.email, out ? 'out' : 'in', addr, out ? null : msg.fromName || null, msg.subject, msg.text, `https://mail.google.com/mail/?authuser=${encodeURIComponent(acct.email)}#all/${msg.thread}`, created).run();
      if (r.meta.changes) unfiled++;
      continue;
    }
    if (automated && !targets.some((t) => t.c) && !invRow) continue;
    const kind = out ? 'email_out' : bounce ? 'bounce' : isAutoReply(msg) ? 'auto_reply' : 'email_in';
    for (const t of targets) {
      const body = kind === 'bounce' ? `The email to ${t.addr} bounced: the address was not found or blocked. Call them instead.`
        : kind === 'auto_reply' ? `Auto-reply from ${msg.from}: ${msg.text.slice(0, 300)}`
        : out ? `To: ${[...msg.to, ...msg.cc].join(', ')}\nSubject: ${msg.subject}\n\n${msg.text}` : `From: ${msg.fromName ? msg.fromName + ' ' : ''}<${msg.from}>\nSubject: ${msg.subject}\n\n${msg.text}`;
      const ext = `mail:${msg.from}:${Math.floor(msg.at / 1000)}` + (targets.length > 1 ? ':' + t.id : '');
      const r = await db.prepare('INSERT OR IGNORE INTO notes (contact_id, job_id, body, author, kind, ext_id, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT EXISTS (SELECT 1 FROM notes WHERE contact_id = ?1 AND kind = ?5 AND abs(julianday(created_at) - julianday(?7)) < 0.0014)')
        .bind(t.id, t.job, body.slice(0, 4000), out ? 'Jaden' : (msg.fromName || msg.from), kind, ext, created).run();
      if (!r.meta.changes) continue;
      filed++;
      if (out) {
        // A project draft that just went out: mark it sent.
        await db.prepare("UPDATE mail_drafts SET status = 'sent', updated_at = datetime('now') WHERE contact_id = ? AND status = 'ready' AND (lower(to_addr) = ? OR subject = ?)").bind(t.id, t.addr, msg.subject).run();
      }
      if (kind === 'email_in') {
        if (optOut(msg.text)) await db.prepare("UPDATE contacts SET status = 'lost', updated_at = datetime('now') WHERE id = ? AND kind = 'lead' AND status IN ('outreach','prospect','new')").bind(t.id).run();
        else await db.batch([
          db.prepare("UPDATE contacts SET status = 'contacted', follow_up = ?2, updated_at = datetime('now') WHERE id = ?1 AND kind = 'lead' AND status IN ('outreach','prospect')").bind(t.id, today),
          db.prepare("UPDATE contacts SET follow_up = ?2, updated_at = datetime('now') WHERE id = ?1 AND (follow_up IS NULL OR follow_up > ?2)").bind(t.id, today),
        ]);
        replies.push({ contact_id: t.id, name: (t.c && (t.c.company || t.c.name)) || msg.fromName || msg.from, subject: msg.subject });
      }
    }
  }
  return { filed, unfiled, replies };
}

// ---------- drafts for project leads ----------
async function syncDrafts(db, h, acct, tok) {
  const list = await gget(tok, '/drafts?maxResults=100');
  const ds = list.drafts || [];
  const have = new Map((await db.prepare('SELECT draft_id, msg_id, status FROM mail_drafts WHERE account = ?').bind(acct.email).all()).results.map((r) => [r.draft_id, r]));
  const proj = matcher((await db.prepare("SELECT id, lower(email) AS email FROM contacts WHERE project = 1 AND email IS NOT NULL AND email <> ''").all()).results);
  let n = 0;
  for (const d of ds) {
    const old = have.get(d.id);
    if (old && old.msg_id === (d.message && d.message.id)) continue;
    if (n >= 5) break; // the rest next time
    const full = await gget(tok, `/drafts/${d.id}?format=full`); n++;
    if (!full.message) continue;
    const msg = readMessage(full.message);
    if (/^PARKED/i.test(msg.subject)) continue;
    const to = msg.to[0]; const c = to && proj(to);
    if (!c) continue;
    const url = `https://mail.google.com/mail/?authuser=${encodeURIComponent(acct.email)}#drafts?compose=${full.message.id}`;
    await db.prepare("INSERT INTO mail_drafts (contact_id, draft_id, account, to_addr, subject, body, url, msg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(draft_id) DO UPDATE SET contact_id = excluded.contact_id, to_addr = excluded.to_addr, subject = excluded.subject, body = excluded.body, msg_id = excluded.msg_id, status = CASE WHEN mail_drafts.status = 'gone' THEN 'ready' ELSE mail_drafts.status END, updated_at = datetime('now')")
      .bind(c.id, d.id, acct.email, to, msg.subject, msg.raw.slice(0, 6000), url, full.message.id).run();
  }
  const ids = ds.map((d) => d.id);
  if (!list.nextPageToken) await db.prepare("UPDATE mail_drafts SET status = 'gone', updated_at = datetime('now') WHERE account = ?1 AND status = 'ready' AND draft_id NOT IN (SELECT value FROM json_each(?2))").bind(acct.email, JSON.stringify(ids)).run();
}

// ---------- one check of every connected inbox ----------
export async function syncAll(db, h, opts = {}) {
  await ensure(db);
  const accts = (await db.prepare('SELECT * FROM gmail_accounts').all()).results;
  const res = { accounts: accts.length, filed: 0, unfiled: 0, replies: [], errors: [] };
  for (const acct of accts) {
    try {
      const tok = await accessToken(db, h, acct);
      let hist = acct.history_id;
      if (!hist) {
        // First check after connecting: the last two days.
        const prof = await gget(tok, '/profile');
        const l = await gget(tok, '/messages?maxResults=60&q=' + encodeURIComponent('newer_than:2d -in:chats'));
        if ((l.messages || []).length) await db.batch(l.messages.map((x) => db.prepare('INSERT OR IGNORE INTO gmail_queue (account, msg_id) VALUES (?, ?)').bind(acct.email, x.id)));
        hist = prof.historyId;
      } else {
        let page = '', guard = 0, newest = hist;
        do {
          const r = await gget(tok, `/history?startHistoryId=${hist}&historyTypes=messageAdded&maxResults=200${page ? '&pageToken=' + page : ''}`);
          if (r.notFound) { // too old: look back a day instead
            const l = await gget(tok, '/messages?maxResults=60&q=' + encodeURIComponent('newer_than:1d -in:chats'));
            if ((l.messages || []).length) await db.batch(l.messages.map((x) => db.prepare('INSERT OR IGNORE INTO gmail_queue (account, msg_id) VALUES (?, ?)').bind(acct.email, x.id)));
            newest = (await gget(tok, '/profile')).historyId; break;
          }
          const ids = []; for (const hh of r.history || []) for (const a of hh.messagesAdded || []) if (a.message && !(a.message.labelIds || []).includes('DRAFT')) ids.push(a.message.id);
          if (ids.length) await db.batch(ids.map((x) => db.prepare('INSERT OR IGNORE INTO gmail_queue (account, msg_id) VALUES (?, ?)').bind(acct.email, x)));
          newest = r.historyId || newest; page = r.nextPageToken || '';
        } while (page && ++guard < 3);
        hist = newest;
      }
      await db.prepare("UPDATE gmail_accounts SET history_id = ?, last_sync_at = datetime('now') WHERE email = ?").bind(String(hist), acct.email).run();
      const q = (await db.prepare('SELECT msg_id FROM gmail_queue WHERE account = ? ORDER BY added_at LIMIT ?').bind(acct.email, MAX_MSGS).all()).results;
      const msgs = [];
      for (const x of q) {
        const m = await gget(tok, `/messages/${x.msg_id}?format=full`).catch(() => null);
        if (m && !m.notFound) msgs.push(readMessage(m));
      }
      const fr = await fileMessages(db, h, acct, msgs);
      if (q.length) await db.batch(q.map((x) => db.prepare('DELETE FROM gmail_queue WHERE account = ? AND msg_id = ?').bind(acct.email, x.msg_id)));
      res.filed += fr.filed; res.unfiled += fr.unfiled; res.replies.push(...fr.replies);
      if (opts.drafts || !acct.drafts_at || Date.now() - Date.parse(acct.drafts_at.replace(' ', 'T') + 'Z') > 120000) {
        await syncDrafts(db, h, acct, tok).catch((e) => console.log('drafts', e && e.message));
        await db.prepare("UPDATE gmail_accounts SET drafts_at = datetime('now') WHERE email = ?").bind(acct.email).run();
      }
      await db.prepare("UPDATE gmail_accounts SET last_ok_at = datetime('now'), last_error = NULL WHERE email = ?").bind(acct.email).run();
    } catch (e) {
      const err = String((e && e.message) || e).slice(0, 200);
      res.errors.push(acct.email + ': ' + err);
      await db.prepare('UPDATE gmail_accounts SET last_error = ? WHERE email = ?').bind(err, acct.email).run().catch(() => {});
    }
  }
  if (res.replies.length && h.notify) for (const r of res.replies.slice(0, 3)) await h.notify({ title: 'Email from ' + r.name, body: r.subject || 'New reply', url: '/crm/#/contact/' + r.contact_id }).catch(() => {});
  return res;
}

// Runs a check at most every 20 seconds, however many phones and computers have the CRM open.
export async function maybeSync(db, h) {
  await ensure(db);
  const n = await db.prepare('SELECT COUNT(*) AS n FROM gmail_accounts').first();
  if (!n || !n.n) return null;
  const now = Date.now();
  const lock = await db.prepare("UPDATE settings SET value = ?1 WHERE key = 'gmail_sync_lock' AND CAST(value AS INTEGER) < ?2").bind(String(now), now - 20000).run();
  if (!lock.meta.changes) {
    const ins = await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('gmail_sync_lock', ?)").bind(String(now)).run();
    if (!ins.meta.changes) return { skipped: true };
  }
  return syncAll(db, h);
}

export async function gmailStatus(db) {
  await ensure(db);
  const [a, c, q] = await db.batch([
    db.prepare('SELECT email, last_sync_at, last_ok_at, last_error, created_at FROM gmail_accounts ORDER BY created_at'),
    db.prepare("SELECT (SELECT value FROM settings WHERE key = 'gmail_client_id') AS id, (SELECT COUNT(*) FROM settings WHERE key = 'gmail_client_secret') AS sec"),
    db.prepare('SELECT COUNT(*) AS n FROM gmail_queue'),
  ]);
  const cfg = c.results[0];
  return { keys: !!(cfg.id && cfg.sec), client_id_end: cfg.id ? cfg.id.slice(0, 12) + '...' : '', accounts: a.results, waiting: q.results[0].n };
}
