// J&J agent team: five more Google Cloud agents beside the business agent (agent.js).
// Each one reads what it needs from the CRM, then files drafts back. None of them sends an email or text,
// changes a price, sends an invoice or spends money. Jaden reviews and sends everything himself.
//
//   followup   replies to answer, cold emails with no answer, quotes waiting, texts waiting -> reply drafts
//   bids       open Florida public bids for millwright, welding, conveyor, pump and steel work -> Bids list + due-date tasks
//   estimator  leads that asked for a price -> budget estimate (materials, rentals, labor) + draft quote
//   money      finished jobs not billed -> draft invoices; overdue invoices -> reminder drafts; bank deposits -> invoice matches
//   contracts  Tampa Bay shops, marinas, kitchens, plants and property managers -> prospects + intro drafts for monthly plans
//
// Job routes (Google ID token checked in agent.js first), all under /crm/agent/team/:
//   GET followup | money | estimator | known
//   POST drafts | invoices | estimates | bids | leads | run
// In-app: GET /crm/api/agent/team, POST /crm/api/agent/bid/<id> {status}

export const AGENTS = [
  { key: 'business', name: 'Business agent', what: 'Morning report and Florida welding and millwright projects', when: 'Every day, 6:30 AM' },
  { key: 'followup', name: 'Follow-up agent', what: 'Writes replies to answers, follow-ups on cold emails and quotes, and texts waiting on you', when: 'Weekdays, 8 AM, noon and 4 PM' },
  { key: 'bids', name: 'Bid watcher', what: 'Finds open Florida public bids for millwright, welding, conveyor, pump and steel work, and puts due dates on your task list', when: 'Every day, 7 AM' },
  { key: 'estimator', name: 'Estimator', what: 'Writes a budget estimate and a draft quote for leads that asked for a price', when: 'Weekdays, 9 AM and 2 PM' },
  { key: 'money', name: 'Billing agent', what: 'Drafts invoices for finished jobs, reminder emails for late invoices, and matches deposits to invoices', when: 'Weekdays, 7:30 AM' },
  { key: 'contracts', name: 'Contracts finder', what: 'Finds Tampa Bay shops, marinas, kitchens, plants and property managers for monthly service plans', when: 'Weekdays, 10 AM' },
];
const KEYS = AGENTS.map((a) => a.key);
const LABEL = Object.fromEntries(AGENTS.map((a) => [a.key, a.name]));
const IND = 'J&J Industrial Worx', COAST = 'J&J Coastal';
const bizFor = (s) => (/industrial|millwright|welding|weld|fabricat|conveyor|plant|factory|pump|steel|machin/i.test(s || '') ? IND : COAST);

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const longText = (s, n) => { s = String(s == null ? '' : s).replace(/\r/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim(); return s.length > n ? s.slice(0, n) : s; };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const httpUrl = (s) => { try { const u = new URL(String(s)); return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString().slice(0, 600) : null; } catch { return null; } };
const jobPage = (s) => { const u = httpUrl(s); if (!u) return null; try { return new URL(u).pathname.replace(/\/+$/, '') ? u : null; } catch { return null; } };
const emailOk = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
const cents = (n) => Math.round(n * 100) / 100;
const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
const parseJ = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch { return d; } };
export function todayET() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
export function addDays(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const quoteTotal = (opts) => (Array.isArray(opts) ? opts : []).map((o) => cents((o.items || []).reduce((a, it) => a + Number(it.qty || 1) * Number(it.price || 0), 0)));

// Same shape as the AI quoting tool's tables (crm-quotes), so its screens can open what the estimator writes.
const EST_DEFAULTS = { labor_cost: 45, margin_pct: 25, contingency_pct: 5, tax_rate: 0, show: 'grouped' };

let ready = false;
export async function ensureTeamTables(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS agent_runs (id INTEGER PRIMARY KEY, agent TEXT NOT NULL, summary TEXT, counts TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    db.prepare('CREATE INDEX IF NOT EXISTS agent_runs_agent ON agent_runs (agent, id)'),
    db.prepare("CREATE TABLE IF NOT EXISTS agent_bids (id INTEGER PRIMARY KEY, bkey TEXT UNIQUE NOT NULL, title TEXT NOT NULL, agency TEXT, number TEXT, location TEXT, county TEXT, due_date TEXT, prebid_date TEXT, prebid_mandatory INTEGER NOT NULL DEFAULT 0, scope TEXT, est_low REAL, est_high REAL, score INTEGER, why TEXT, how_to_bid TEXT, docs_url TEXT, source_url TEXT, contact_id INTEGER, status TEXT NOT NULL DEFAULT 'new', found_on TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    db.prepare('CREATE INDEX IF NOT EXISTS agent_bids_due ON agent_bids (status, due_date)'),
    db.prepare("CREATE TABLE IF NOT EXISTS estimates (id INTEGER PRIMARY KEY, title TEXT, contact_id INTEGER, job_id INTEGER, quote_id INTEGER, business TEXT, trade TEXT, location TEXT, description TEXT, status TEXT NOT NULL DEFAULT 'draft', settings TEXT, result TEXT, ai_model TEXT, ai_error TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
  ]);
  ready = true;
}

// ---------- routes the Google Cloud jobs call (already signed in by agent.js) ----------
export async function teamRoute(req, db, env, path, notify) {
  await ensureTeamTables(db);
  const sub = path.slice('/agent/team/'.length);
  const origin = new URL(req.url).origin;
  if (req.method === 'GET') {
    if (sub === 'followup') return json({ ok: true, ...(await followupData(db)) });
    if (sub === 'money') return json({ ok: true, ...(await moneyData(db)) });
    if (sub === 'estimator') return json({ ok: true, ...(await estimatorData(db)) });
    if (sub === 'known') return json({ ok: true, ...(await knownData(db)) });
    return json({ ok: false, error: 'not_found' }, 404);
  }
  if (req.method !== 'POST') return json({ ok: false, error: 'not_found' }, 404);
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== 'object') return json({ ok: false, error: 'bad_body' }, 400);
  if (sub === 'drafts') return json(await saveDrafts(db, b, origin));
  if (sub === 'invoices') return json(await saveInvoices(db, b));
  if (sub === 'estimates') return json(await saveEstimates(db, b));
  if (sub === 'bids') return json(await saveBids(db, b));
  if (sub === 'leads') return json(await saveLeads(db, b));
  if (sub === 'run') return json(await saveRun(db, b, notify));
  return json({ ok: false, error: 'not_found' }, 404);
}

const PENDING_AGENT_DRAFT = "EXISTS (SELECT 1 FROM messages d WHERE d.contact_id = c.id AND d.status = 'draft' AND d.author LIKE 'Agent%')";
const CONTACT_FIELDS = 'c.id AS contact_id, c.name, c.company, c.email, c.phone, c.status, c.kind, c.service, c.business, c.source, substr(c.details,1,900) AS details';

async function history(db, ids) {
  const out = {};
  for (const id of ids) {
    const n = await db.prepare("SELECT kind, substr(body,1,1400) AS body, author, created_at FROM notes WHERE contact_id = ? AND kind IN ('email_out','email_in','email_draft','text_out','call_out','agent_find','agent_bid','agent_estimate') ORDER BY id DESC LIMIT 6").bind(id).all();
    const m = await db.prepare("SELECT channel, direction, substr(body,1,600) AS body, created_at FROM messages WHERE contact_id = ? AND status IS NOT 'draft' ORDER BY id DESC LIMIT 6").bind(id).all();
    out[id] = { notes: n.results.reverse(), messages: m.results.reverse() };
  }
  return out;
}

export async function followupData(db) {
  const today = todayET();
  const [replies, quiet, quotes, texts, pending] = await db.batch([
    // Someone wrote back and nothing has gone out since (no email sent, no email opened to send, no agent draft waiting).
    db.prepare(`SELECT ${CONTACT_FIELDS}, r.last_in FROM contacts c JOIN (SELECT contact_id, MAX(created_at) AS last_in FROM notes WHERE kind = 'email_in' AND created_at >= datetime('now','-10 days') GROUP BY contact_id) r ON r.contact_id = c.id
      WHERE c.status IS NOT 'lost' AND NOT ${PENDING_AGENT_DRAFT}
      AND NOT EXISTS (SELECT 1 FROM notes o WHERE o.contact_id = c.id AND o.kind IN ('email_out','email_draft') AND o.created_at > r.last_in)
      ORDER BY r.last_in DESC LIMIT 15`),
    // Cold emails with no answer: last one went out 4 to 14 days ago, at most 2 sent, no reply, bounce or auto-reply since.
    db.prepare(`SELECT ${CONTACT_FIELDS}, s.last_out, s.sent FROM contacts c JOIN (SELECT contact_id, MAX(created_at) AS last_out, COUNT(*) AS sent FROM notes WHERE kind = 'email_out' GROUP BY contact_id) s ON s.contact_id = c.id
      WHERE c.kind = 'lead' AND c.status IN ('outreach','prospect','contacted','i1','i2','c1','c2') AND c.email IS NOT NULL AND s.sent <= 2
      AND s.last_out BETWEEN datetime('now','-14 days') AND datetime('now','-4 days')
      AND NOT EXISTS (SELECT 1 FROM notes x WHERE x.contact_id = c.id AND x.kind IN ('email_in','bounce','auto_reply','email_draft') AND x.created_at >= s.last_out)
      AND NOT ${PENDING_AGENT_DRAFT} ORDER BY s.last_out LIMIT 20`),
    // Quotes sent 3+ days ago, still open, with nothing in or out for 4 days.
    db.prepare(`SELECT ${CONTACT_FIELDS}, q.id AS quote_id, q.number, q.options, q.sent_at, q.valid_until FROM quotes q JOIN contacts c ON c.id = q.contact_id
      WHERE q.status = 'sent' AND q.sent_at <= datetime('now','-3 days') AND (q.valid_until IS NULL OR q.valid_until >= ?1)
      AND NOT EXISTS (SELECT 1 FROM notes x WHERE x.contact_id = c.id AND x.kind IN ('email_out','email_in','email_draft','text_out','call_out') AND x.created_at >= datetime('now','-4 days'))
      AND NOT ${PENDING_AGENT_DRAFT} ORDER BY q.sent_at LIMIT 10`).bind(today),
    // Texts in the last 3 days that are the newest message in the conversation (nobody answered yet).
    db.prepare(`SELECT ${CONTACT_FIELDS}, c.sms_opt_in, m.body AS text_in, m.created_at AS text_at FROM messages m JOIN contacts c ON c.id = m.contact_id
      WHERE m.channel = 'sms' AND m.direction = 'in' AND m.created_at >= datetime('now','-3 days')
      AND m.id = (SELECT MAX(id) FROM messages z WHERE z.contact_id = m.contact_id AND z.status IS NOT 'draft')
      AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.contact_id = c.id AND d.status = 'draft') ORDER BY m.id DESC LIMIT 10`),
    db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'draft' AND author LIKE 'Agent%'"),
  ]);
  const ids = [...new Set([...replies.results, ...quiet.results, ...quotes.results, ...texts.results].map((r) => r.contact_id))];
  const hist = await history(db, ids);
  const withH = (rows) => rows.map((r) => ({ ...r, history: hist[r.contact_id] }));
  return {
    today,
    replies: withH(replies.results),
    quiet: withH(quiet.results),
    quotes: withH(quotes.results.map((q) => { const o = parseJ(q.options, []); delete q.options; return { ...q, option_totals: quoteTotal(o), option_names: o.map((x) => x.name || '') }; })),
    texts: withH(texts.results),
    pending_agent_drafts: pending.results[0].n,
  };
}

export async function moneyData(db) {
  const today = todayET();
  const [unbilled, overdue, payments, open] = await db.batch([
    db.prepare(`SELECT j.id AS job_id, j.title, substr(j.details,1,600) AS details, j.amount, j.business, j.updated_at, c.id AS contact_id, c.name, c.company, c.email FROM jobs j JOIN contacts c ON c.id = j.contact_id
      WHERE j.status = 'done' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id AND i.status NOT IN ('void','cancelled')) ORDER BY j.updated_at LIMIT 30`),
    db.prepare(`SELECT i.id AS invoice_id, i.number, i.total, i.due_date, i.sent_at, i.reminded_at, COALESCE(i.remind_count,0) AS remind_count, i.business, c.id AS contact_id, c.name, c.company, c.email, c.phone,
      CAST(julianday(?1) - julianday(i.due_date) AS INTEGER) AS days_late FROM invoices i JOIN contacts c ON c.id = i.contact_id
      WHERE i.status = 'sent' AND i.due_date < ?1 AND (i.reminded_at IS NULL OR i.reminded_at <= datetime('now','-5 days'))
      AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.contact_id = c.id AND d.status = 'draft' AND d.author LIKE 'Agent%') ORDER BY i.due_date LIMIT 20`).bind(today),
    db.prepare("SELECT id, source, amount, sender, paid_on, substr(memo,1,160) AS memo FROM payments WHERE status = 'unconfirmed' AND invoice_id IS NULL ORDER BY id DESC LIMIT 20"),
    db.prepare("SELECT i.id, i.number, i.total, c.name, c.company FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status = 'sent' LIMIT 200"),
  ]);
  let plans = { n: 0, mrr: 0 };
  try { plans = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CASE bill_every WHEN 'quarter' THEN price/3.0 WHEN 'year' THEN price/12.0 ELSE price END),0) AS mrr FROM agreements WHERE status = 'active'").first() || plans; } catch { /* no plans table yet */ }
  // A deposit matches an invoice when the amount is the same to the cent; the name only helps pick between several.
  const matches = payments.results.map((p) => {
    const hits = open.results.filter((i) => Math.abs(Number(i.total) - Number(p.amount)) < 0.005);
    const named = hits.filter((i) => p.sender && [i.name, i.company].some((n) => n && String(p.sender).toLowerCase().includes(String(n).toLowerCase().split(' ')[0])));
    return { payment: p, invoices: (named.length ? named : hits).slice(0, 3) };
  }).filter((x) => x.invoices.length);
  return { today, unbilled: unbilled.results, overdue: overdue.results, payment_matches: matches, plans };
}

export async function estimatorData(db) {
  const st = await estSettings(db);
  const cands = await db.prepare(`SELECT ${CONTACT_FIELDS}, c.address,
      (SELECT title || ' | ' || COALESCE(scope,'') FROM agent_finds f WHERE f.contact_id = c.id AND f.status = 'working' ORDER BY f.id DESC LIMIT 1) AS find_working,
      (SELECT title || ' | ' || COALESCE(scope,'') FROM agent_bids b WHERE b.contact_id = c.id AND b.status = 'bidding' ORDER BY b.id DESC LIMIT 1) AS bid_working
    FROM contacts c WHERE c.kind IN ('lead','customer') AND c.status IS NOT 'lost'
    AND NOT EXISTS (SELECT 1 FROM quotes q WHERE q.contact_id = c.id AND q.status IN ('draft','sent','approved'))
    AND NOT EXISTS (SELECT 1 FROM estimates e WHERE e.contact_id = c.id)
    AND ((c.status IN ('new','contacted','i1','i2','i3','c1','c2','c3') AND (length(COALESCE(c.details,'')) >= 60
          OR EXISTS (SELECT 1 FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_in' AND n.created_at >= datetime('now','-21 days'))))
      OR EXISTS (SELECT 1 FROM agent_finds f WHERE f.contact_id = c.id AND f.status = 'working')
      OR EXISTS (SELECT 1 FROM agent_bids b WHERE b.contact_id = c.id AND b.status = 'bidding'))
    ORDER BY c.urgent DESC, c.updated_at DESC LIMIT 12`).all().catch(() => ({ results: [] }));
  const hist = await history(db, cands.results.map((r) => r.contact_id));
  let prices = [];
  try { prices = (await db.prepare('SELECT name, kind, unit, price, cost, trade FROM price_items WHERE active = 1 ORDER BY name LIMIT 200').all()).results; } catch { /* no price book yet */ }
  return { today: todayET(), settings: st, prices, candidates: cands.results.map((r) => ({ ...r, history: hist[r.contact_id] })) };
}

async function estSettings(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'agent_estimator'").first().catch(() => null);
  const s = { ...EST_DEFAULTS, ...parseJ(row && row.value, {}) };
  const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : d; };
  return { labor_cost: n(s.labor_cost, 0, 500, 45), margin_pct: n(s.margin_pct, 0, 80, 25), contingency_pct: n(s.contingency_pct, 0, 50, 5), tax_rate: 0, show: 'grouped' };
}

export async function knownData(db) {
  const [cos, bids, emails] = await db.batch([
    db.prepare("SELECT DISTINCT lower(COALESCE(company, name)) AS co FROM contacts ORDER BY id DESC LIMIT 4000"),
    db.prepare('SELECT bkey FROM agent_bids ORDER BY id DESC LIMIT 2000'),
    db.prepare("SELECT DISTINCT lower(email) AS e FROM contacts WHERE email IS NOT NULL ORDER BY id DESC LIMIT 4000"),
  ]);
  return { today: todayET(), companies: cos.results.map((r) => r.co).filter(Boolean), bid_keys: bids.results.map((r) => r.bkey), emails: emails.results.map((r) => r.e) };
}

// ---------- saving ----------
async function saveDrafts(db, b, origin) {
  const agent = KEYS.includes(b.agent) ? b.agent : 'followup';
  const list = Array.isArray(b.drafts) ? b.drafts.slice(0, 40) : [];
  let added = 0, skipped = 0;
  const hot = [];
  for (const d of list) {
    const cid = Number(d.contact_id) || 0;
    const c = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(cid).first();
    if (!c || c.status === 'lost') { skipped++; continue; }
    const pend = await db.prepare("SELECT id FROM messages WHERE contact_id = ? AND status = 'draft' AND author LIKE 'Agent%' LIMIT 1").bind(cid).first();
    if (pend) { skipped++; continue; }
    const channel = d.channel === 'sms' ? 'sms' : 'email';
    if (channel === 'email' && !emailOk(c.email)) { skipped++; continue; }
    if (channel === 'sms' && !(c.phone && c.sms_opt_in === 1)) { skipped++; continue; }
    // The AI never writes links: any link it wrote is dropped, and an invoice link is filled in here from the invoice itself.
    let body = longText(d.body, channel === 'sms' ? 600 : 6000).replace(/https?:\/\/[^\s)>\]]+/gi, '').replace(/[ \t]+\n/g, '\n');
    if (!body.trim()) { skipped++; continue; }
    if (/\{\{invoice_link\}\}/.test(body)) {
      const inv = await db.prepare("SELECT token FROM invoices WHERE id = ? AND contact_id = ? AND status = 'sent'").bind(Number(d.invoice_id) || 0, cid).first();
      if (!inv) { skipped++; continue; }
      body = body.replace(/\{\{invoice_link\}\}/g, origin + '/crm/i/' + inv.token);
    }
    const subject = channel === 'email' ? clip(d.subject || 'Following up', 160) : null;
    const reason = clip(d.reason, 300);
    await db.batch([
      db.prepare("INSERT INTO messages (contact_id, channel, direction, status, body, subject, author) VALUES (?, ?, 'out', 'draft', ?, ?, ?)").bind(cid, channel, body, subject, 'Agent: ' + LABEL[agent]),
      db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, 'Agent', 'agent_draft')").bind(cid, LABEL[agent] + ' wrote ' + (channel === 'sms' ? 'a text' : 'an email') + ' for you to check and send' + (reason ? ': ' + reason : '.')),
    ]);
    if (isDate(d.follow_up)) await db.prepare("UPDATE contacts SET follow_up = ?2, updated_at = datetime('now') WHERE id = ?1 AND (follow_up IS NULL OR follow_up > ?2)").bind(cid, d.follow_up).run();
    if (d.hot) { await db.prepare('UPDATE contacts SET urgent = 1 WHERE id = ?').bind(cid).run(); hot.push(c.company || c.name); }
    added++;
  }
  return { ok: true, added, skipped, hot };
}

async function saveInvoices(db, b) {
  const ids = (Array.isArray(b.job_ids) ? b.job_ids : []).map(Number).filter((n) => n > 0).slice(0, 30);
  const today = todayET();
  let made = 0, skipped = 0;
  for (const jid of ids) {
    // Only finished jobs with a price and no live invoice. The price is the job's own amount, never the AI's.
    const job = await db.prepare("SELECT j.id, j.contact_id, j.title, j.details, j.amount, j.business FROM jobs j WHERE j.id = ? AND j.status = 'done' AND j.amount > 0 AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id AND i.status NOT IN ('void','cancelled'))").bind(jid).first();
    if (!job) { skipped++; continue; }
    const items = [{ desc: clip(job.title + (job.details ? ': ' + job.details : ''), 300), qty: 1, price: cents(Number(job.amount)) }];
    const r = await db.prepare("INSERT INTO invoices (contact_id, job_id, status, items, subtotal, tax_rate, tax, total, due_date, notes, token, business) VALUES (?, ?, 'draft', ?, ?, 0, 0, ?, ?, ?, ?, ?)")
      .bind(job.contact_id, job.id, JSON.stringify(items), items[0].price, items[0].price, addDays(today, 7), 'Drafted by the billing agent from the job price. Check it, then send it.', randHex(16), job.business).run();
    const iid = r.meta && r.meta.last_row_id;
    await db.prepare('UPDATE invoices SET number = ? WHERE id = ?').bind('JJ-' + (1000 + iid), iid).run();
    await db.prepare("INSERT INTO notes (contact_id, job_id, body, author, kind) VALUES (?, ?, ?, 'Agent', 'agent_draft')").bind(job.contact_id, job.id, 'Billing agent drafted invoice JJ-' + (1000 + iid) + ' for $' + items[0].price.toFixed(2) + '. It has not been sent.').run();
    made++;
  }
  return { ok: true, made, skipped };
}

function cleanTakeoff(r) {
  const list = (v, n) => (Array.isArray(v) ? v : []).map((x) => clip(x, 300)).filter(Boolean).slice(0, n);
  const nn = (v, lo, hi) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : lo; };
  const materials = (Array.isArray(r.materials) ? r.materials : []).slice(0, 60).map((m) => ({ desc: clip(m.desc, 160), qty: nn(m.qty, 0, 100000), unit: clip(m.unit || 'ea', 12), cost: cents(nn(m.cost, 0, 500000)), supplier: clip(m.supplier || 'Other', 40), search: clip(m.search || m.desc, 80), src: 'ai' })).filter((m) => m.desc && m.qty > 0);
  const rentals = (Array.isArray(r.rentals) ? r.rentals : []).slice(0, 20).map((m) => ({ desc: clip(m.desc, 160), qty: nn(m.qty, 0, 50) || 1, days: nn(m.days, 0, 365) || 1, rate: cents(nn(m.rate, 0, 100000)), supplier: clip(m.supplier || 'Sunbelt', 40), search: clip(m.search || m.desc, 80), src: 'ai' })).filter((m) => m.desc);
  const labor = (Array.isArray(r.labor) ? r.labor : []).slice(0, 40).map((m) => ({ desc: clip(m.desc, 200), hours: nn(m.hours, 0, 20000), crew: nn(m.crew, 0, 40) || 1 })).filter((m) => m.desc && m.hours > 0);
  return { trade: clip(r.trade, 60), summary: longText(r.summary, 2000), assumptions: list(r.assumptions, 12), questions: list(r.questions, 8), materials, rentals, labor };
}
export function estimateTotals(res, st) {
  const mat = cents(res.materials.reduce((a, m) => a + m.qty * m.cost, 0));
  const rent = cents(res.rentals.reduce((a, m) => a + m.qty * m.days * m.rate, 0));
  const hours = cents(res.labor.reduce((a, m) => a + m.hours * m.crew, 0));
  const lab = cents(hours * st.labor_cost);
  const cont = cents((mat + rent + lab) * st.contingency_pct / 100);
  const cost = cents(mat + rent + lab + cont);
  const k = st.margin_pct < 100 ? 1 / (1 - st.margin_pct / 100) : 1;
  const bid = cents(cost * k);
  return { materials: mat, rentals: rent, hours, labor: lab, contingency: cont, cost, bid, profit: cents(bid - cost), k };
}

async function saveEstimates(db, b) {
  const st = await estSettings(db);
  const list = Array.isArray(b.estimates) ? b.estimates.slice(0, 8) : [];
  let made = 0, skipped = 0;
  const out = [];
  for (const e of list) {
    const cid = Number(e.contact_id) || 0;
    const c = await db.prepare('SELECT id, name, company, business, service, address FROM contacts WHERE id = ?').bind(cid).first();
    const busy = c && await db.prepare("SELECT 1 FROM quotes WHERE contact_id = ?1 AND status IN ('draft','sent','approved') UNION ALL SELECT 1 FROM estimates WHERE contact_id = ?1 LIMIT 1").bind(cid).first();
    const res = cleanTakeoff(e || {});
    if (!c || busy || (!res.labor.length && !res.materials.length)) { skipped++; continue; }
    const t = estimateTotals(res, st);
    if (!(t.bid > 0)) { skipped++; continue; }
    const biz = c.business || bizFor(c.service + ' ' + res.trade);
    const title = clip(e.title || (c.company || c.name) + ' estimate', 160);
    // Grouped quote lines, same as the quoting tool: labor, materials, equipment, each with margin built in.
    const items = [];
    if (t.hours) items.push({ desc: 'Labor: ' + res.labor.map((l) => l.desc).join('; ').slice(0, 260), qty: 1, price: cents((t.labor + t.contingency) * t.k) });
    if (t.materials) items.push({ desc: 'Materials and supplies', qty: 1, price: cents(t.materials * t.k) });
    if (t.rentals) items.push({ desc: 'Equipment rental: ' + res.rentals.map((r) => r.desc).join('; ').slice(0, 220), qty: 1, price: cents(t.rentals * t.k) });
    const notes = 'Budget estimate from the estimator agent. Check every line before it goes out.' + (res.questions.length ? '\nTo check on site: ' + res.questions.join('; ') : '');
    const q = await db.prepare("INSERT INTO quotes (contact_id, status, options, tax_rate, deposit_pct, notes, valid_until, token, business) VALUES (?, 'draft', ?, 0, 0, ?, ?, ?, ?)")
      .bind(cid, JSON.stringify([{ name: '', items }]), clip(notes, 1500), addDays(todayET(), 30), randHex(16), biz).run();
    const qid = q.meta && q.meta.last_row_id;
    await db.prepare('UPDATE quotes SET number = ? WHERE id = ? AND number IS NULL').bind('Q-' + (1000 + qid), qid).run();
    await db.prepare("INSERT INTO estimates (title, contact_id, quote_id, business, trade, location, description, status, settings, result, ai_model) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 'Gemini (Google Cloud estimator agent)')")
      .bind(title, cid, qid, biz, res.trade || null, c.address || null, res.summary || null, JSON.stringify(st), JSON.stringify(res)).run();
    await db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, 'Agent', 'agent_estimate')")
      .bind(cid, `Estimator drafted quote Q-${1000 + qid}: about $${Math.round(t.bid).toLocaleString('en-US')} (cost $${Math.round(t.cost).toLocaleString('en-US')}, ${t.hours} labor hours, ${st.margin_pct}% margin). Not sent.${res.questions.length ? '\nCheck first: ' + res.questions.join('; ') : ''}`).run();
    out.push({ contact_id: cid, quote_id: qid, bid: t.bid });
    made++;
  }
  return { ok: true, made, skipped, quotes: out };
}

async function saveBids(db, b) {
  const list = Array.isArray(b.bids) ? b.bids.slice(0, 30) : [];
  const today = todayET();
  let added = 0, dup = 0, skipped = 0, tasks = 0;
  for (const x of list) {
    const title = clip(x.title, 200), agency = clip(x.agency, 140), number = clip(x.number, 60);
    const src = jobPage(x.source_url), due = isDate(x.due_date) ? x.due_date : null;
    if (!title || !agency || !src || !due || due < today) { skipped++; continue; }
    const bkey = keyOf(agency + '|' + (number || title));
    if (await db.prepare('SELECT id FROM agent_bids WHERE bkey = ?').bind(bkey).first()) { dup++; continue; }
    const prebid = isDate(x.prebid_date) && x.prebid_date >= today ? x.prebid_date : null;
    let cid = null;
    const have = await db.prepare('SELECT id FROM contacts WHERE lower(COALESCE(company, name)) = lower(?) ORDER BY id LIMIT 1').bind(agency).first();
    if (have) cid = have.id;
    else {
      const r = await db.prepare("INSERT INTO contacts (kind, status, name, company, phone, email, address, service, source, business, details) VALUES ('lead', 'prospect', ?, ?, ?, ?, ?, 'Industrial / Millwright', 'Agent bid watch', ?, ?)")
        .bind(agency, agency, clip(x.phone, 40) || null, emailOk(x.email) ? clip(x.email, 120) : null, clip(x.location, 160) || null, IND, clip('Public bids. ' + title + ' ' + src, 900)).run();
      cid = r.meta && r.meta.last_row_id;
    }
    await db.prepare(`INSERT INTO agent_bids (bkey, title, agency, number, location, county, due_date, prebid_date, prebid_mandatory, scope, est_low, est_high, score, why, how_to_bid, docs_url, source_url, contact_id, found_on)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`)
      .bind(bkey, title, agency, number || null, clip(x.location, 160) || null, clip(x.county, 60) || null, due, prebid, x.prebid_mandatory ? 1 : 0, clip(x.scope, 700) || null, num(x.est_low), num(x.est_high),
        Math.max(0, Math.min(10, Math.round(num(x.score) || 0))), clip(x.why, 400) || null, clip(x.how_to_bid, 500) || null, httpUrl(x.docs_url), src, cid, today).run();
    const label = title + ' (' + agency + (number ? ' #' + number : '') + ')';
    await db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, 'Agent', 'agent_bid')").bind(cid, ['Open bid found: ' + label, 'Due: ' + due, prebid && ('Pre-bid meeting: ' + prebid + (x.prebid_mandatory ? ' (required)' : '')), x.scope && 'Scope: ' + clip(x.scope, 700), x.how_to_bid && 'How to bid: ' + clip(x.how_to_bid, 500), 'Source: ' + src].filter(Boolean).join('\n')).run();
    const want = [['Bid due ' + due + ': ' + label, due > addDays(today, 3) ? addDays(due, -3) : due]];
    if (prebid) want.push([(x.prebid_mandatory ? 'Required pre-bid meeting: ' : 'Pre-bid meeting: ') + label, prebid]);
    for (const [t, d] of want) {
      const tt = clip(t, 200);
      if (await db.prepare('SELECT id FROM tasks WHERE title = ? AND done_at IS NULL').bind(tt).first()) continue;
      await db.prepare('INSERT INTO tasks (title, due_date, contact_id) VALUES (?, ?, ?)').bind(tt, d, cid).run();
      tasks++;
    }
    added++;
  }
  return { ok: true, added, dup, skipped, tasks };
}

async function saveLeads(db, b) {
  const agent = KEYS.includes(b.agent) ? b.agent : 'contracts';
  const list = Array.isArray(b.leads) ? b.leads.slice(0, 30) : [];
  let added = 0, dup = 0, drafts = 0, skipped = 0;
  for (const l of list) {
    const co = clip(l.company, 120), src = httpUrl(l.source_url);
    if (!co || !src) { skipped++; continue; }
    const email = emailOk(l.email) ? clip(l.email, 120).toLowerCase() : null;
    const have = await db.prepare('SELECT id FROM contacts WHERE lower(COALESCE(company, name)) = lower(?1) OR (?2 IS NOT NULL AND lower(email) = ?2) LIMIT 1').bind(co, email).first();
    if (have) { dup++; continue; }
    const service = clip(l.service || 'Shop & Business plan', 80);
    const biz = bizFor(service + ' ' + (l.kind || ''));
    const details = clip([l.kind && 'Type: ' + l.kind, l.why && 'Why: ' + l.why, num(l.est_monthly) ? 'Possible plan: about $' + Math.round(num(l.est_monthly)) + '/month' : '', httpUrl(l.website), src].filter(Boolean).join(' · '), 1800);
    const r = await db.prepare("INSERT INTO contacts (kind, status, name, company, phone, email, address, service, source, business, details) VALUES ('lead', 'prospect', ?, ?, ?, ?, ?, ?, 'Agent contract finder', ?, ?)")
      .bind(clip(l.name, 80) || co, co, clip(l.phone, 40) || null, email, clip(l.address, 200) || null, service, biz, details).run();
    const cid = r.meta && r.meta.last_row_id;
    await db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, 'Agent', 'agent_find')").bind(cid, 'Found by the contracts finder: ' + clip(l.why, 400) + '\nSource: ' + src).run();
    if (email && l.draft_body) {
      await db.prepare("INSERT INTO messages (contact_id, channel, direction, status, body, subject, author) VALUES (?, 'email', 'out', 'draft', ?, ?, ?)").bind(cid, longText(l.draft_body, 5000), clip(l.draft_subject || 'Service plan for ' + co, 160), 'Agent: ' + LABEL[agent]).run();
      drafts++;
    }
    added++;
  }
  return { ok: true, added, dup, drafts, skipped };
}

async function saveRun(db, b, notify) {
  const agent = KEYS.includes(b.agent) ? b.agent : null;
  if (!agent) return { ok: false, error: 'agent' };
  await db.prepare('INSERT INTO agent_runs (agent, summary, counts) VALUES (?, ?, ?)').bind(agent, longText(b.summary, 4000) || null, b.counts ? longText(JSON.stringify(b.counts), 2000) : null).run();
  await db.prepare("DELETE FROM agent_runs WHERE agent = ? AND id NOT IN (SELECT id FROM agent_runs WHERE agent = ? ORDER BY id DESC LIMIT 60)").bind(agent, agent).run();
  if (notify && b.alert_text) await Promise.race([notify({ title: clip(b.alert_title || LABEL[agent], 80), body: clip(b.alert_text, 140), url: '/crm/#/agent/team' }).catch(() => {}), new Promise((res) => setTimeout(res, 4000))]);
  return { ok: true };
}

// ---------- in-app (owner or office) ----------
export async function teamApi(db, parts, m, body) {
  await ensureTeamTables(db);
  const [, sub, idStr] = parts;
  if (sub === 'team' && m === 'GET') {
    const [runs, drafts, bids, sa] = await db.batch([
      db.prepare('SELECT r.agent, r.summary, r.counts, r.created_at FROM agent_runs r WHERE r.id IN (SELECT MAX(id) FROM agent_runs GROUP BY agent)'),
      db.prepare("SELECT m.id, m.contact_id, m.channel, m.subject, substr(m.body,1,220) AS body, m.author, m.created_at, c.name, c.company FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.status = 'draft' AND m.author LIKE 'Agent%' ORDER BY m.id DESC LIMIT 80"),
      db.prepare("SELECT * FROM agent_bids WHERE status != 'passed' AND (due_date >= ?1 OR status = 'submitted') ORDER BY due_date LIMIT 80").bind(todayET()),
      db.prepare("SELECT value FROM settings WHERE key = 'agent_sa_email'"),
    ]);
    const biz = await db.prepare('SELECT created_at, title FROM agent_reports ORDER BY id DESC LIMIT 1').first().catch(() => null);
    const last = Object.fromEntries(runs.results.map((r) => [r.agent, r]));
    if (biz) last.business = { agent: 'business', summary: biz.title, created_at: biz.created_at };
    return json({ ok: true, connected: !!(sa.results[0] && sa.results[0].value), agents: AGENTS.map((a) => ({ ...a, last: last[a.key] || null })), drafts: drafts.results, bids: bids.results });
  }
  if (sub === 'bid' && /^\d+$/.test(idStr || '') && m === 'POST') {
    const st = ['new', 'bidding', 'submitted', 'passed'].includes(body && body.status) ? body.status : null;
    if (!st) return json({ ok: false, error: 'Pick a status.' }, 400);
    await db.prepare('UPDATE agent_bids SET status = ? WHERE id = ?').bind(st, Number(idStr)).run();
    return json({ ok: true });
  }
  return null;
}
