// Email straight into the CRM.
// The "jj-crm-mail" Cloudflare Email Worker saves every message sent to the CRM's address
// (for example mail Gmail forwards) into the mail_inbox table and pings /crm/mail-ping.
// Here each saved message is read, matched to a lead or customer, and logged as a note.
// Mail from anyone who is not in the CRM is dropped (nothing of it is kept).
// Mail text is data only: nothing in an email is ever followed, opened or replied to.

const FREE = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'aol.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'me.com', 'msn.com', 'live.com', 'comcast.net', 'att.net', 'verizon.net', 'protonmail.com', 'proton.me', 'ymail.com', 'bellsouth.net', 'sbcglobal.net', 'cox.net', 'charter.net', 'mail.com', 'gmx.com']);
const clip = (v, n) => (v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);

// ---------- MIME reading ----------
function bytesOf(bin) { const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i) & 255; return u; }
function decodeBytes(u, cs) {
  cs = (cs || 'utf-8').toLowerCase().replace(/^(us-ascii|ascii)$/, 'utf-8');
  try { return new TextDecoder(cs).decode(u); } catch (e) { return new TextDecoder('utf-8').decode(u); }
}
function qp(s) { return s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))); }
function b64(s) { try { return atob(s.replace(/[^A-Za-z0-9+/=]/g, '')); } catch (e) { return ''; } }
// RFC 2047 words such as =?UTF-8?B?...?= in subjects and names.
export function decodeWords(s) {
  return String(s || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (m, cs, enc, txt) => {
    const bin = enc.toUpperCase() === 'B' ? b64(txt) : qp(txt.replace(/_/g, ' '));
    return decodeBytes(bytesOf(bin), cs);
  });
}
function splitHead(part) {
  const m = /\r?\n\r?\n/.exec(part);
  const head = m ? part.slice(0, m.index) : part, body = m ? part.slice(m.index + m[0].length) : '';
  const headers = {};
  head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach((line) => {
    const i = line.indexOf(':'); if (i <= 0) return;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (!(k in headers)) headers[k] = v;
  });
  return { headers, body };
}
function param(v, name) {
  const m = new RegExp('(?:^|;)\\s*' + name + '\\s*=\\s*("([^"]*)"|[^;\\s]+)', 'i').exec(v || '');
  return m ? (m[2] != null ? m[2] : m[1]) : '';
}
function partText(p) {
  const enc = (p.headers['content-transfer-encoding'] || '').toLowerCase();
  const bin = enc === 'base64' ? b64(p.body) : enc === 'quoted-printable' ? qp(p.body) : p.body;
  return decodeBytes(bytesOf(bin), param(p.headers['content-type'], 'charset'));
}
function walk(part, out, depth) {
  if (depth > 6) return;
  const ct = (part.headers['content-type'] || 'text/plain').toLowerCase();
  const disp = (part.headers['content-disposition'] || '').toLowerCase();
  if (ct.startsWith('multipart/')) {
    const bd = param(part.headers['content-type'], 'boundary'); if (!bd) return;
    const pieces = part.body.split('--' + bd);
    for (let i = 1; i < pieces.length; i++) {
      const piece = pieces[i]; if (piece.startsWith('--')) break;
      walk(splitHead(piece.replace(/^\r?\n/, '')), out, depth + 1);
    }
    return;
  }
  if (disp.startsWith('attachment')) { out.files++; return; }
  if (ct.startsWith('text/plain') && out.plain == null) out.plain = partText(part);
  else if (ct.startsWith('text/html') && out.html == null) out.html = partText(part);
  else if (ct.startsWith('message/delivery-status') || ct.startsWith('message/rfc822')) out.extra += '\n' + part.body.slice(0, 4000);
  else if (!ct.startsWith('text/')) out.files++;
}
export function htmlToText(h) {
  return String(h || '').replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}
function addr(v) {
  v = decodeWords(v || '');
  const m = /<([^<>@\s]+@[^<>\s]+)>/.exec(v) || /([^\s<>"',;:]+@[^\s<>"',;:]+)/.exec(v);
  const email = m ? m[1].toLowerCase().replace(/\.$/, '') : '';
  let name = m ? v.replace(m[0], '').replace(/[<>"]/g, '').trim() : '';
  if (name === email) name = '';
  return { email, name: clip(name, 80) };
}
// Cut quoted earlier emails off a reply.
export function cutQuoted(t) {
  const lines = String(t || '').replace(/\r/g, '').split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], two = l + ' ' + (lines[i + 1] || '');
    if (/^\s*On .{6,200}wrote:\s*$/.test(l) || /^\s*On .{6,200}wrote:\s*$/.test(two) && /^\s*On /.test(l)) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(l) || /^\s*_{10,}\s*$/.test(l)) break;
    if (/^\s*From:\s.+/i.test(l) && /^\s*(Sent|Date):\s/i.test(lines[i + 1] || '')) break;
    if (/^\s*Begin forwarded message/i.test(l) || /^-{5,} Forwarded message -{5,}/i.test(l)) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
export function parseMail(raw) {
  const top = splitHead(String(raw || ''));
  const h = top.headers, out = { plain: null, html: null, extra: '', files: 0 };
  walk(top, out, 0);
  const body = out.plain != null ? out.plain : out.html != null ? htmlToText(out.html) : '';
  let date = null;
  const d = h.date ? new Date(h.date) : null;
  if (d && !isNaN(d)) date = d;
  return {
    headers: h,
    from: addr(h.from), replyTo: addr(h['reply-to']),
    subject: clip(decodeWords(h.subject).replace(/\s+/g, ' '), 200),
    date, messageId: clip((h['message-id'] || '').replace(/[<>\s]/g, '').toLowerCase(), 200),
    text: body, extra: out.extra, files: out.files,
  };
}

// ---------- sorting ----------
function isBounce(m) {
  return /^(mailer-daemon|postmaster)@/i.test(m.from.email) || /delivery status notification|undeliver|mail delivery (failed|subsystem)|returned mail|delivery failure|failure notice/i.test(m.subject);
}
function isAuto(m) {
  const h = m.headers, as = (h['auto-submitted'] || '').toLowerCase();
  if (as && as !== 'no') return true;
  if (h['x-autoreply'] || h['x-autorespond'] || /auto_reply|auto-reply/i.test(h['precedence'] || '')) return true;
  if (/^(automatic reply|auto:|autoreply|auto-reply|out of (the )?office|ooo\b)/i.test(m.subject)) return true;
  return /this is an automated|out of the office|we have received your (message|email|inquiry)|we appreciate you contacting us|do not reply to this/i.test(m.text.slice(0, 1500));
}
function wantsStop(t) { return /\b(unsubscribe|remove me|take me off|not interested|stop emailing|do not contact|don't contact|no thanks)\b/i.test(t.slice(0, 600)); }
function sqlTime(d) { return (d || new Date()).toISOString().slice(0, 19).replace('T', ' '); }
function etDate(d) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d || new Date()); }

async function matchContact(db, email) {
  if (!email || !/@/.test(email)) return null;
  const exact = await db.prepare("SELECT id, kind, status, name FROM contacts WHERE lower(email) = ?1 ORDER BY id LIMIT 1").bind(email).first();
  if (exact) return exact;
  const dom = email.split('@')[1];
  if (!dom || FREE.has(dom)) return null;
  const r = await db.prepare("SELECT id, kind, status, name FROM contacts WHERE lower(email) LIKE ?1 LIMIT 2").bind('%@' + dom.replace(/[%_]/g, '')).all();
  return r.results.length === 1 ? r.results[0] : null;
}

// Handles one saved message. Returns what happened, in a few words (no mail text).
export async function handleMail(db, raw, opts) {
  const m = parseMail(raw);
  const when = m.date && m.date < new Date(Date.now() + 600000) ? m.date : new Date();
  const me = (opts && opts.owner || '').toLowerCase();
  if (/^forwarding-noreply@google\.com$/.test(m.from.email)) {
    // Gmail's "confirm forwarding" email: kept for the owner's Settings card only.
    const code = (/\b(\d{9})\b/.exec(m.subject + ' ' + m.text) || [])[1] || '';
    await db.prepare("INSERT INTO settings (key, value) VALUES ('mail_confirm', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(JSON.stringify({ at: sqlTime(), code, subject: m.subject })).run();
    return { result: 'gmail_confirm', title: 'Gmail forwarding code arrived', body: 'Open Settings in the CRM to see it.' };
  }
  if (me && m.from.email === me) return { result: 'own' };
  const bounce = isBounce(m);
  let who = m.from.email;
  if (bounce) {
    const fr = /final-recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)/i.exec(m.extra + '\n' + m.text) || /original-recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)/i.exec(m.extra + '\n' + m.text)
      || /(?:to|address)\s+<?([^\s<>"']+@[^\s<>"']+?)>?\s+(?:was not found|could ?n.t be delivered|wasn't delivered|does not exist)/i.exec(m.text);
    who = fr ? fr[1].toLowerCase().replace(/\.$/, '') : '';
  }
  const c = await matchContact(db, who);
  if (!c) return { result: 'no_match' };
  const ext = m.messageId ? 'mid:' + m.messageId : null;
  if (bounce) {
    const r = await db.prepare("INSERT OR IGNORE INTO notes (contact_id, body, author, kind, ext_id, created_at) VALUES (?1, ?2, 'Email', 'bounce', ?3, ?4)")
      .bind(c.id, 'The email to ' + who + ' bounced: the address was not found or blocked. Call them instead.', 'bounce:' + who, sqlTime(when)).run();
    return { result: r.meta.changes ? 'bounce' : 'dup', contact: c };
  }
  const reply = clip(cutQuoted(m.text) || m.text, 3000);
  // The Gmail check may already have logged this same email: same contact, kind and subject within 30 minutes.
  const kind = isAuto(m) ? 'auto_reply' : 'email_in';
  const twin = await db.prepare("SELECT id FROM notes WHERE contact_id = ?1 AND kind = ?2 AND instr(body, ?3) > 0 AND abs(julianday(created_at) - julianday(?4)) < 0.021 LIMIT 1")
    .bind(c.id, kind, 'Subject: ' + m.subject + '\n', sqlTime(when)).first();
  if (twin && kind === 'email_in') return { result: 'dup', contact: c };
  const author = m.from.name || m.from.email;
  let body, r;
  if (kind === 'auto_reply') {
    body = 'Auto-reply from ' + m.from.email + ': ' + clip(reply.replace(/\s+/g, ' '), 300);
    r = await db.prepare("INSERT OR IGNORE INTO notes (contact_id, body, author, kind, ext_id, created_at) VALUES (?1, ?2, 'Email', 'auto_reply', ?3, ?4)").bind(c.id, body, ext, sqlTime(when)).run();
    return { result: r.meta.changes ? 'auto' : 'dup', contact: c };
  }
  body = 'From: ' + (m.from.name ? m.from.name + ' <' + m.from.email + '>' : m.from.email) + '\nSubject: ' + m.subject + '\n\n' + (reply || '(no text)') + (m.files ? '\n\n(' + m.files + ' attachment' + (m.files > 1 ? 's' : '') + ' in Gmail)' : '');
  r = await db.prepare("INSERT OR IGNORE INTO notes (contact_id, body, author, kind, ext_id, created_at) VALUES (?1, ?2, ?3, 'email_in', ?4, ?5)").bind(c.id, body, clip(author, 80), ext, sqlTime(when)).run();
  if (!r.meta.changes) return { result: 'dup', contact: c };
  const today = etDate();
  if (wantsStop(reply)) {
    await db.prepare("UPDATE contacts SET status = 'lost', updated_at = datetime('now') WHERE id = ?1 AND kind = 'lead' AND status IN ('outreach','prospect','new')").bind(c.id).run();
  } else {
    const u = await db.prepare("UPDATE contacts SET status = 'contacted', follow_up = ?2, updated_at = datetime('now') WHERE id = ?1 AND kind = 'lead' AND status IN ('outreach','prospect')").bind(c.id, today).run();
    if (!u.meta.changes) await db.prepare("UPDATE contacts SET follow_up = ?2, updated_at = datetime('now') WHERE id = ?1 AND (follow_up IS NULL OR follow_up > ?2)").bind(c.id, today).run();
  }
  return { result: 'reply', contact: c, title: 'Email from ' + (c.name || author), body: m.subject || clip(reply, 120), url: '/crm/#/contact/' + c.id };
}

// Reads every waiting message (a few at a time), then drops its saved copy.
export async function processInbox(db, notify) {
  let done = 0;
  const own = await db.prepare("SELECT value FROM settings WHERE key = 'mail_owner'").first().catch(() => null);
  for (let round = 0; round < 4; round++) {
    const rows = (await db.prepare("SELECT id, raw FROM mail_inbox WHERE done_at IS NULL ORDER BY id LIMIT 5").all()).results;
    if (!rows.length) break;
    for (const row of rows) {
      let out = { result: 'error' };
      try { out = await handleMail(db, row.raw, { owner: own && own.value }); } catch (e) { console.log('mail-in', e && e.message); }
      await db.prepare("UPDATE mail_inbox SET done_at = datetime('now'), result = ?2, contact_id = ?3, raw = NULL WHERE id = ?1").bind(row.id, out.result, out.contact ? out.contact.id : null).run();
      if (out.title && notify) await notify({ title: out.title, body: clip(out.body, 140), url: out.url || '/crm/#/settings' }).catch(() => {});
      done++;
    }
  }
  await db.prepare("DELETE FROM mail_inbox WHERE received_at < datetime('now','-30 days')").run().catch(() => {});
  return done;
}

export async function mailStatus(db) {
  const r = await db.prepare("SELECT COUNT(*) AS n, MAX(received_at) AS last, SUM(CASE WHEN result = 'reply' THEN 1 ELSE 0 END) AS replies, MAX(CASE WHEN result IN ('reply','auto','bounce') THEN received_at END) AS last_match FROM mail_inbox").first();
  const cf = await db.prepare("SELECT value FROM settings WHERE key = 'mail_confirm'").first();
  let confirm = null; try { confirm = cf ? JSON.parse(cf.value) : null; } catch (e) {}
  if (confirm && confirm.at < sqlTime(new Date(Date.now() - 3 * 86400000))) confirm = null;
  return { count: r.n || 0, last: r.last, replies: r.replies || 0, last_match: r.last_match, confirm };
}
