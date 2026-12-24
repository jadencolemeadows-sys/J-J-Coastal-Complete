// J&J business agent: the Google Cloud job that writes the morning report and searches Florida
// for welding and millwright projects talks to the CRM through these routes.
//
// The job proves who it is with a Google-signed ID token for its own service account, so no
// password or key is kept anywhere. The CRM only answers when that service account's email is
// saved in settings under 'agent_sa_email'; with nothing saved, the routes act as if they do not exist.
//
// Routes (all under /crm):
//   GET  /agent/snapshot   numbers and lists the morning report is written from
//   POST /agent/report     saves a report and sends a phone alert
//   POST /agent/finds      saves projects found today and adds each new one as an Industrial prospect
// In-app (signed-in owner or office): GET /crm/api/agent, POST /crm/api/agent/find/<id> {status}

import { teamRoute, teamApi } from './team.js';

const AUD = 'jj-crm-agent';
const BIZ = 'J&J Industrial Worx';
const SOURCE = 'Agent project search';
const OPEN_PIPE = "('new','contacted','quoted','c1','c2','c3','i1','i2','i3')";
const OFF_PIPE = "('won','lost','outreach','prospect')";

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const longText = (s, n) => { s = String(s == null ? '' : s).replace(/\r/g, '').trim(); return s.length > n ? s.slice(0, n) : s; };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const httpUrl = (s) => { try { const u = new URL(String(s)); return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString().slice(0, 600) : null; } catch { return null; } };
// A source has to be a page about the job: a bare home page (no path) does not count.
export const jobPage = (s) => { const u = httpUrl(s); if (!u) return null; try { const p = new URL(u).pathname.replace(/\/+$/, ''); return p ? u : null; } catch { return null; } };

function todayET() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }

export async function ensureAgentTables(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS agent_reports (id INTEGER PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'morning', title TEXT, body TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS agent_finds (id INTEGER PRIMARY KEY, fkey TEXT UNIQUE NOT NULL, title TEXT NOT NULL, client TEXT, location TEXT, county TEXT, est_low REAL, est_high REAL, scope TEXT, why TEXT, timing TEXT, deadline TEXT, kind TEXT, source_url TEXT, source_name TEXT, phone TEXT, email TEXT, website TEXT, score INTEGER, draft_subject TEXT, draft_body TEXT, contact_id INTEGER, status TEXT NOT NULL DEFAULT 'new', found_on TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    db.prepare('CREATE INDEX IF NOT EXISTS agent_finds_status ON agent_finds (status, found_on)'),
  ]);
}

// ---------- Google ID token check (RS256, Google's published keys) ----------
let keyCache = { at: 0, keys: null };
async function googleKeys() {
  if (keyCache.keys && Date.now() - keyCache.at < 3600e3) return keyCache.keys;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!r.ok) throw new Error('no google keys');
  keyCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  return keyCache.keys;
}
const b64urlBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

export async function verifyGoogleToken(token, allowedEmail, keysFn = googleKeys, nowSec = () => Math.floor(Date.now() / 1000)) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let head, claims;
  try { head = b64urlJson(parts[0]); claims = b64urlJson(parts[1]); } catch { return null; }
  if (head.alg !== 'RS256' || !head.kid) return null;
  const jwk = (await keysFn()).find((k) => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = nowSec();
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)) return null;
  if (claims.aud !== AUD) return null;
  if (!(claims.exp > now - 60) || (claims.iat && claims.iat > now + 300)) return null;
  if (!allowedEmail || String(claims.email || '').toLowerCase() !== String(allowedEmail).toLowerCase() || claims.email_verified === false) return null;
  return claims;
}

// ---------- routes the Google Cloud job calls ----------
export async function agentRoute(req, db, env, path, notify, keysFn = googleKeys) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'agent_sa_email'").first().catch(() => null);
  if (!row || !row.value) return new Response('Not found', { status: 404 });
  const auth = req.headers.get('Authorization') || '';
  const claims = auth.startsWith('Bearer ') ? await verifyGoogleToken(auth.slice(7), row.value, keysFn).catch(() => null) : null;
  if (!claims) return json({ ok: false, error: 'not_allowed' }, 401);
  await ensureAgentTables(db);
  if (path.startsWith('/agent/team/')) return teamRoute(req, db, env, path, notify);
  if (path === '/agent/snapshot' && req.method === 'GET') return json({ ok: true, ...(await snapshot(db)) });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'bad_body' }, 400);
  if (path === '/agent/report' && req.method === 'POST') return json(await saveReport(db, env, body, notify));
  if (path === '/agent/finds' && req.method === 'POST') return json(await saveFinds(db, body));
  return json({ ok: false, error: 'not_found' }, 404);
}

export async function snapshot(db) {
  const today = todayET(), month = today.slice(0, 7), weekEnd = addDays(today, 7), monthStart = month + '-01';
  const prevMonth = addDays(monthStart, -1).slice(0, 7);
  const [jobsWeek, jobsOpen, unbilled, invOpen, revenue, costs, exps, quotesOut, newLeads, followUps, replies, texts, pipe, tasks, outreach, finds, knownCo] = await db.batch([
    db.prepare("SELECT j.id, j.title, j.status, j.amount, j.scheduled_for, j.start_time, j.business, c.name AS client, c.company FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for BETWEEN ?1 AND ?2 AND j.status NOT IN ('paid','lost','cancelled') ORDER BY j.scheduled_for, j.start_time LIMIT 40").bind(today, weekEnd),
    db.prepare("SELECT j.id, j.title, j.status, j.amount, j.scheduled_for, j.business, j.follow_up, c.name AS client, c.company FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.status IN ('quote','scheduled','in_progress') ORDER BY j.updated_at DESC LIMIT 40"),
    db.prepare("SELECT j.id, j.title, j.amount, j.business, j.updated_at, c.name AS client, c.company FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.status = 'done' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id AND i.status NOT IN ('void','cancelled')) LIMIT 30"),
    db.prepare("SELECT i.number, i.status, i.total, i.due_date, i.sent_at, i.business, c.name AS client, c.company FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status IN ('draft','sent') ORDER BY i.due_date LIMIT 40"),
    db.prepare("SELECT substr(paid_at,1,7) AS month, business, SUM(subtotal) AS amt, COUNT(*) AS n FROM invoices WHERE status = 'paid' AND substr(paid_at,1,7) IN (?1, ?2) GROUP BY 1, 2 UNION ALL SELECT substr(paid_on,1,7), business, SUM(amount), COUNT(*) FROM payments WHERE status = 'revenue' AND invoice_id IS NULL AND substr(paid_on,1,7) IN (?1, ?2) GROUP BY 1, 2").bind(month, prevMonth),
    db.prepare("SELECT substr(c.created_at,1,7) AS month, j.business, SUM(c.amount) AS amt FROM job_costs c JOIN jobs j ON j.id = c.job_id WHERE substr(c.created_at,1,7) IN (?1, ?2) GROUP BY 1, 2").bind(month, prevMonth),
    db.prepare("SELECT substr(spent_on,1,7) AS month, business, SUM(amount) AS amt FROM expenses WHERE substr(spent_on,1,7) IN (?1, ?2) GROUP BY 1, 2").bind(month, prevMonth),
    db.prepare("SELECT q.number, q.status, q.sent_at, q.valid_until, q.options, q.business, c.name AS client, c.company FROM quotes q JOIN contacts c ON c.id = q.contact_id WHERE q.status IN ('draft','sent') ORDER BY q.updated_at DESC LIMIT 20"),
    db.prepare("SELECT id, name, company, service, source, business, urgent, created_at FROM contacts WHERE kind = 'lead' AND status = 'new' ORDER BY urgent DESC, id DESC LIMIT 25"),
    db.prepare(`SELECT id, name, company, status, follow_up, business FROM contacts WHERE follow_up IS NOT NULL AND follow_up <= ?1 AND NOT (kind = 'lead' AND status IN ${OFF_PIPE}) ORDER BY follow_up LIMIT 30`).bind(today),
    db.prepare("SELECT n.contact_id, n.kind, substr(n.body,1,240) AS body, n.created_at, c.name, c.company, c.status FROM notes n JOIN contacts c ON c.id = n.contact_id WHERE n.kind = 'email_in' AND n.created_at >= datetime('now','-3 days') ORDER BY n.id DESC LIMIT 20"),
    db.prepare("SELECT m.contact_id, substr(m.body,1,200) AS body, m.created_at, m.read_at, c.name FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.direction = 'in' AND m.created_at >= datetime('now','-3 days') ORDER BY m.id DESC LIMIT 20"),
    db.prepare("SELECT business, status, COUNT(*) AS n FROM contacts WHERE kind = 'lead' GROUP BY 1, 2"),
    db.prepare("SELECT t.title, t.due_date, c.name FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.done_at IS NULL ORDER BY CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date LIMIT 25"),
    db.prepare("SELECT COUNT(CASE WHEN kind = 'email_out' THEN 1 END) AS sent_all, COUNT(CASE WHEN kind = 'email_out' AND created_at >= datetime('now','-7 days') THEN 1 END) AS sent_7d, COUNT(CASE WHEN kind = 'email_in' THEN 1 END) AS replies_all, COUNT(CASE WHEN kind = 'email_in' AND created_at >= datetime('now','-7 days') THEN 1 END) AS replies_7d, COUNT(CASE WHEN kind = 'bounce' THEN 1 END) AS bounces FROM notes"),
    db.prepare("SELECT id, title, client, location, est_low, est_high, score, status, deadline, found_on FROM agent_finds WHERE found_on >= ?1 ORDER BY found_on DESC, score DESC LIMIT 30").bind(addDays(today, -14)),
    db.prepare("SELECT DISTINCT lower(COALESCE(company, name)) AS co FROM contacts WHERE business = ?1 OR source = ?2").bind(BIZ, SOURCE),
  ]);
  const findKeys = await db.prepare('SELECT fkey FROM agent_finds ORDER BY id DESC LIMIT 2000').all();
  const yr = await db.prepare("SELECT COALESCE(SUM(amt),0) AS rev FROM (SELECT SUM(subtotal) AS amt FROM invoices WHERE status = 'paid' AND paid_at >= ?1 UNION ALL SELECT SUM(amount) FROM payments WHERE status = 'revenue' AND invoice_id IS NULL AND paid_on >= ?1)").bind(addDays(today, -365)).first();
  const ytd = await db.prepare("SELECT COALESCE(SUM(amt),0) AS rev FROM (SELECT SUM(subtotal) AS amt FROM invoices WHERE status = 'paid' AND paid_at >= ?1 UNION ALL SELECT SUM(amount) FROM payments WHERE status = 'revenue' AND invoice_id IS NULL AND paid_on >= ?1)").bind(today.slice(0, 4) + '-01-01').first();
  const sum = (rows, m) => rows.filter((r) => r.month === m).reduce((a, r) => a + (r.amt || 0), 0);
  const byBiz = (rows, m) => { const o = {}; rows.filter((r) => r.month === m).forEach((r) => { o[r.business || 'Shared'] = (o[r.business || 'Shared'] || 0) + (r.amt || 0); }); return o; };
  const quoteTotal = (q) => { try { const o = JSON.parse(q.options || '[]'); return o.map((x) => (x.items || []).reduce((a, it) => a + (Number(it.qty || 1) * Number(it.price || it.amount || 0)), 0) || Number(x.total || 0)); } catch { return []; } };
  const R = (x) => x.results;
  return {
    today, month,
    money: {
      this_month: { revenue: sum(R(revenue), month), revenue_by_business: byBiz(R(revenue), month), job_costs: sum(R(costs), month), expenses: sum(R(exps), month) },
      last_month: { revenue: sum(R(revenue), prevMonth), job_costs: sum(R(costs), prevMonth), expenses: sum(R(exps), prevMonth) },
      revenue_last_12_months: yr ? yr.rev : 0, revenue_year_to_date: ytd ? ytd.rev : 0, goal: { yearly_revenue: 1000000, monthly_pace_needed: Math.round(1000000 / 12) },
      open_invoices: R(invOpen).map((i) => ({ ...i, overdue: i.status === 'sent' && i.due_date && i.due_date < today })),
      done_not_billed: R(unbilled),
      note: 'Revenue = paid invoices before tax plus bank deposits marked as revenue. Job costs and expenses only count what was logged in the CRM.',
    },
    jobs: { next_7_days: R(jobsWeek), open: R(jobsOpen) },
    quotes_waiting: R(quotesOut).map((q) => ({ number: q.number, status: q.status, sent_at: q.sent_at, valid_until: q.valid_until, business: q.business, client: q.company || q.client, option_totals: quoteTotal(q) })),
    leads: { new: R(newLeads), follow_ups_due: R(followUps), pipeline_counts: R(pipe), email_replies_3d: R(replies), texts_in_3d: R(texts) },
    outreach: R(outreach)[0],
    tasks_open: R(tasks),
    project_finds_14d: R(finds),
    known: { companies: R(knownCo).map((r) => r.co).filter(Boolean).slice(0, 1500), find_keys: findKeys.results.map((r) => r.fkey) },
  };
}

async function saveReport(db, env, b, notify) {
  const body = longText(b.body, 20000);
  if (!body) return { ok: false, error: 'empty' };
  const title = clip(b.title || 'Morning report', 120);
  const kind = ['morning', 'weekly', 'note'].includes(b.kind) ? b.kind : 'morning';
  const data = b.data ? longText(JSON.stringify(b.data), 60000) : null;
  const r = await db.prepare('INSERT INTO agent_reports (kind, title, body, data) VALUES (?, ?, ?, ?)').bind(kind, title, body, data).run();
  await db.prepare("DELETE FROM agent_reports WHERE id NOT IN (SELECT id FROM agent_reports ORDER BY id DESC LIMIT 120)").run();
  if (notify && b.alert !== false) await Promise.race([notify({ title, body: clip(b.alert_text || body.replace(/[#*_>`-]/g, ' '), 140), url: '/crm/#/agent' }).catch(() => {}), new Promise((res) => setTimeout(res, 4000))]);
  return { ok: true, id: r.meta && r.meta.last_row_id };
}

export function findKey(f) {
  const base = (String(f.client || '') + '|' + String(f.title || '')).toLowerCase().replace(/[^a-z0-9|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base.slice(0, 200);
}

async function saveFinds(db, b) {
  const list = Array.isArray(b.finds) ? b.finds.slice(0, 40) : [];
  const day = isDate(b.found_on) ? b.found_on : todayET();
  let added = 0, dup = 0, prospects = 0, skipped = 0;
  for (const f of list) {
    const title = clip(f.title, 200), client = clip(f.client, 120);
    if (!title || !jobPage(f.source_url)) { skipped++; continue; }
    const fkey = findKey({ client, title });
    const exists = await db.prepare('SELECT id FROM agent_finds WHERE fkey = ?').bind(fkey).first();
    if (exists) { dup++; continue; }
    const rec = {
      location: clip(f.location, 160), county: clip(f.county, 60), est_low: num(f.est_low), est_high: num(f.est_high),
      scope: clip(f.scope, 600), why: clip(f.why, 400), timing: clip(f.timing, 160), deadline: isDate(f.deadline) ? f.deadline : null,
      kind: clip(f.kind, 40), source_url: httpUrl(f.source_url), source_name: clip(f.source_name, 120),
      phone: clip(f.phone, 40), email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(f.email || '')) ? clip(f.email, 120) : null, website: httpUrl(f.website),
      score: Math.max(0, Math.min(10, Math.round(num(f.score) || 0))), draft_subject: clip(f.draft_subject, 160), draft_body: longText(f.draft_body, 3000),
    };
    // A prospect in the Industrial pipeline, unless the company is already in the CRM.
    let cid = null;
    if (client) {
      const have = await db.prepare('SELECT id FROM contacts WHERE lower(COALESCE(company, name)) = lower(?) ORDER BY id LIMIT 1').bind(client).first();
      if (have) cid = have.id;
      else {
        const details = clip([title, rec.scope, rec.est_high ? 'Est. $' + Math.round(rec.est_low || 0).toLocaleString('en-US') + ' to $' + Math.round(rec.est_high).toLocaleString('en-US') : '', rec.timing, rec.source_url].filter(Boolean).join(' · '), 1800);
        const r = await db.prepare("INSERT INTO contacts (kind, status, name, company, phone, email, address, service, source, business, details) VALUES ('lead', 'prospect', ?, ?, ?, ?, ?, 'Industrial / Millwright', ?, ?, ?)")
          .bind(client, client, rec.phone || null, rec.email, rec.location || null, SOURCE, BIZ, details).run();
        cid = r.meta && r.meta.last_row_id; prospects++;
      }
      if (cid) {
        const note = ['Project found by the agent: ' + title, rec.scope && 'Scope: ' + rec.scope, rec.why && 'Why it fits: ' + rec.why, rec.timing && 'Timing: ' + rec.timing, rec.deadline && 'Bid or response due: ' + rec.deadline, rec.source_url && 'Source: ' + rec.source_url].filter(Boolean).join('\n');
        await db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, 'Agent', 'agent_find')").bind(cid, note).run();
      }
    }
    await db.prepare(`INSERT INTO agent_finds (fkey, title, client, location, county, est_low, est_high, scope, why, timing, deadline, kind, source_url, source_name, phone, email, website, score, draft_subject, draft_body, contact_id, found_on)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)`)
      .bind(fkey, title, client || null, rec.location || null, rec.county || null, rec.est_low, rec.est_high, rec.scope || null, rec.why || null, rec.timing || null, rec.deadline, rec.kind || null, rec.source_url, rec.source_name || null, rec.phone || null, rec.email, rec.website, rec.score, rec.draft_subject || null, rec.draft_body || null, cid, day).run();
    added++;
  }
  return { ok: true, added, dup, prospects, skipped };
}

// ---------- in-app page data (signed-in owner or office only) ----------
export async function agentApi(db, parts, m, body, role) {
  if (role === 'tech') return json({ ok: false, error: 'Your login cannot open this. Ask Jaden.' }, 403);
  await ensureAgentTables(db);
  const [, sub, idStr] = parts;
  if (!sub && m === 'GET') {
    const [reports, finds, sa] = await db.batch([
      db.prepare('SELECT id, kind, title, body, created_at FROM agent_reports ORDER BY id DESC LIMIT 14'),
      db.prepare("SELECT * FROM agent_finds WHERE status != 'dismissed' ORDER BY found_on DESC, score DESC, id DESC LIMIT 60"),
      db.prepare("SELECT value FROM settings WHERE key = 'agent_sa_email'"),
    ]);
    return json({ ok: true, connected: !!(sa.results[0] && sa.results[0].value), reports: reports.results, finds: finds.results });
  }
  if (sub === 'find' && /^\d+$/.test(idStr || '') && m === 'POST') {
    const st = ['new', 'working', 'bid', 'dismissed'].includes(body && body.status) ? body.status : null;
    if (!st) return json({ ok: false, error: 'Pick a status.' }, 400);
    await db.prepare('UPDATE agent_finds SET status = ? WHERE id = ?').bind(st, Number(idStr)).run();
    return json({ ok: true });
  }
  const team = await teamApi(db, parts, m, body);
  if (team) return team;
  return json({ ok: false, error: 'Not found' }, 404);
}
