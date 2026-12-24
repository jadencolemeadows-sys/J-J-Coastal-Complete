// J&J CRM "pro" features, kept in one file so the rest of the CRM stays as it was:
// - jobs kept in step with their invoices (paid invoice = paid job, dated on the calendar)
// - a private calendar feed that Google Calendar can subscribe to
// - the Emails page: every email filed in the CRM, plus mail that isn't filed yet
// - maintenance plans (service agreements) that book their own visits and draft their own invoices
// - a price book of standard services and parts
// - a dispatch board for one day
// Reads and writes only this CRM's own database. Never sends an email or a text.

export const PRO_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS mail_unfiled (id INTEGER PRIMARY KEY, ext_id TEXT UNIQUE, account TEXT, direction TEXT NOT NULL DEFAULT 'in', addr TEXT, name TEXT, subject TEXT, body TEXT, url TEXT, sent_at TEXT, status TEXT NOT NULL DEFAULT 'new', contact_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))",
  "CREATE INDEX IF NOT EXISTS notes_kind ON notes(kind, created_at)",
  "CREATE TABLE IF NOT EXISTS agreements (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, title TEXT NOT NULL, business TEXT, service TEXT, price REAL NOT NULL DEFAULT 0, bill_every TEXT NOT NULL DEFAULT 'month', visit_every TEXT NOT NULL DEFAULT 'month', visit_hours REAL, start_time TEXT, location TEXT, details TEXT, start_date TEXT NOT NULL, end_date TEXT, next_visit TEXT, next_bill TEXT, auto_invoice INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))",
  "CREATE TABLE IF NOT EXISTS mail_drafts (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, draft_id TEXT UNIQUE, account TEXT, to_addr TEXT, subject TEXT, body TEXT, url TEXT, status TEXT NOT NULL DEFAULT 'ready', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))",
  "CREATE TABLE IF NOT EXISTS price_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'service', unit TEXT, price REAL NOT NULL DEFAULT 0, cost REAL, trade TEXT, details TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))",
];
// Columns added to older tables (each runs once; "duplicate column" errors are fine).
export const PRO_ALTERS = ['ALTER TABLE jobs ADD COLUMN agreement_id INTEGER', 'ALTER TABLE invoices ADD COLUMN agreement_id INTEGER', 'ALTER TABLE contacts ADD COLUMN project INTEGER NOT NULL DEFAULT 0'];
// Leads that come from a project search go in "Projects and Potential Clients" on their own.
const PROJECT_AUTO = "UPDATE contacts SET project = 1 WHERE project = 0 AND (source = 'Agent project search' OR source LIKE 'Expansion search%' OR source LIKE 'Project%')";

const EMAIL_KINDS = "('email_out','email_in','auto_reply','bounce')";
const PERIODS = { week: ['days', 7, 52 / 12, 'Weekly'], '2weeks': ['days', 14, 26 / 12, 'Every 2 weeks'], month: ['months', 1, 1, 'Monthly'], quarter: ['months', 3, 1 / 3, 'Every 3 months'], '6months': ['months', 6, 1 / 6, 'Every 6 months'], year: ['months', 12, 1 / 12, 'Yearly'] };
// The calendar feed never repeats what is already on Google Calendar by hand (everything paid through Dec 24, 2026).
const FEED_FLOOR = '2026-12-25';
const PRICE_KINDS = ['service', 'labor', 'part', 'material', 'equipment', 'fee'];

let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(PRO_SCHEMA.map((q) => db.prepare(q)));
  for (const q of PRO_ALTERS) await db.prepare(q).run().catch(() => {});
  schemaReady = true;
}

export function nextDate(d, every) {
  const p = PERIODS[every] || PERIODS.month;
  const [y, m, day] = d.split('-').map(Number);
  if (p[0] === 'days') { const t = new Date(Date.UTC(y, m - 1, day + p[1])); return t.toISOString().slice(0, 10); }
  const t = new Date(Date.UTC(y, m - 1 + p[1], 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString().slice(0, 10);
}
export const monthly = (price, every) => Math.round(Number(price || 0) * (PERIODS[every] || PERIODS.month)[2] * 100) / 100;

// ---------- jobs follow their invoices ----------
// Statements that bring every job in line with its invoices. Safe to run any time.
export function reconcileStmts(db) {
  return [
    // All of a job's invoices are paid -> the job is paid.
    db.prepare("UPDATE jobs SET status = 'paid', updated_at = datetime('now') WHERE status NOT IN ('paid','lost','cancelled') AND EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id AND i.status = 'paid') AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id AND i.status IN ('draft','sent'))"),
    // An invoice went out -> a finished or booked job shows as invoiced.
    db.prepare("UPDATE jobs SET status = 'invoiced', updated_at = datetime('now') WHERE status IN ('quote','scheduled','in_progress','done') AND EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id AND i.status = 'sent') AND (status = 'done' OR NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id AND i.status = 'paid'))"),
    // A paid job with no day gets the day it was paid (Eastern), so it shows on the calendar.
    db.prepare("UPDATE jobs SET scheduled_for = (SELECT date(MAX(i.paid_at), '-5 hours') FROM invoices i WHERE i.job_id = jobs.id AND i.status = 'paid'), updated_at = datetime('now') WHERE scheduled_for IS NULL AND status = 'paid' AND EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = jobs.id AND i.status = 'paid' AND i.paid_at IS NOT NULL)"),
  ];
}
export async function reconcile(db) { await db.batch(reconcileStmts(db)); }

// ---------- maintenance plans: book visits two weeks ahead, draft invoices on their day ----------
export async function runAgreements(db, today, addDays) {
  await ensureSchema(db);
  const ahead = addDays(today, 14);
  const rows = await db.prepare("SELECT * FROM agreements WHERE status = 'active' AND ((next_visit IS NOT NULL AND next_visit <= ?1) OR (auto_invoice = 1 AND next_bill IS NOT NULL AND next_bill <= ?2))").bind(ahead, today).all();
  let jobs = 0, invoices = 0;
  for (const a of rows.results || []) {
    let nv = a.next_visit, nb = a.next_bill;
    for (let k = 0; nv && nv <= ahead && (!a.end_date || nv <= a.end_date) && k < 8; k++) {
      const have = await db.prepare('SELECT id FROM jobs WHERE agreement_id = ? AND scheduled_for = ?').bind(a.id, nv).first();
      if (!have) {
        await db.prepare("INSERT INTO jobs (contact_id, title, service, status, amount, scheduled_for, start_time, hours, location, business, details, agreement_id) VALUES (?, ?, ?, 'scheduled', 0, ?, ?, ?, ?, ?, ?, ?)")
          .bind(a.contact_id, `${a.title}: plan visit`, a.service, nv, a.start_time || null, a.visit_hours || null, a.location || null, a.business, `Maintenance plan visit (covered by the plan).${a.details ? '\n' + a.details : ''}`, a.id).run();
        jobs++;
      }
      nv = nextDate(nv, a.visit_every);
    }
    if (nv && a.end_date && nv > a.end_date) nv = null;
    for (let k = 0; a.auto_invoice && nb && nb <= today && (!a.end_date || nb <= a.end_date) && Number(a.price) > 0 && k < 4; k++) {
      const have = await db.prepare("SELECT id FROM invoices WHERE agreement_id = ? AND notes LIKE ?").bind(a.id, `%period starting ${nb}%`).first();
      if (!have) {
        const price = Math.round(Number(a.price) * 100) / 100;
        const items = [{ desc: `${a.title}: ${(PERIODS[a.bill_every] || PERIODS.month)[3].toLowerCase()} maintenance plan`, qty: 1, price }];
        const tok = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
        const r = await db.prepare("INSERT INTO invoices (contact_id, status, items, subtotal, tax_rate, tax, total, due_date, notes, token, business, agreement_id) VALUES (?, 'draft', ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)")
          .bind(a.contact_id, JSON.stringify(items), price, price, addDays(nb, 7), `Maintenance plan, period starting ${nb}.`, tok, a.business, a.id).run();
        const nid = r.meta.last_row_id;
        await db.prepare('UPDATE invoices SET number = ? WHERE id = ?').bind('JJ-' + (1000 + nid), nid).run();
        invoices++;
      }
      nb = nextDate(nb, a.bill_every);
    }
    if (nb && a.end_date && nb > a.end_date) nb = null;
    await db.prepare("UPDATE agreements SET next_visit = ?, next_bill = ?, status = CASE WHEN ? IS NULL AND ? IS NULL AND end_date IS NOT NULL THEN 'ended' ELSE status END, updated_at = datetime('now') WHERE id = ?").bind(nv, nb, nv, nb, a.id).run();
  }
  return { jobs, invoices };
}

// ---------- calendar feed (.ics) ----------
const icsEsc = (s) => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = (line) => { const out = []; let s = line; while (s.length > 74) { out.push(s.slice(0, 74)); s = ' ' + s.slice(74); } out.push(s); return out.join('\r\n'); };
const money0 = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
export async function calendarFeed(db, token, host, addDays, todayET) {
  const row = await db.prepare("SELECT (SELECT value FROM settings WHERE key = 'ics_token') AS t, (SELECT value FROM settings WHERE key = 'ics_from') AS f").first();
  if (!row || !row.t || row.t !== token) return null;
  const from = [row.f && row.f > addDays(todayET(), -400) ? row.f : addDays(todayET(), -60), FEED_FLOOR].sort().pop();
  const rows = await db.prepare(`SELECT j.id, j.title, j.status, j.amount, j.scheduled_for, j.start_time, j.hours, j.location, c.name AS contact_name, c.company, c.address, c.phone,
      (SELECT group_concat(number, ', ') FROM invoices i WHERE i.job_id = j.id AND i.status = 'paid') AS paid_nums,
      (SELECT SUM(total) FROM invoices i WHERE i.job_id = j.id AND i.status = 'paid') AS paid_total
    FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for >= ?1 AND j.scheduled_for <= ?2 AND j.status NOT IN ('lost','cancelled') ORDER BY j.scheduled_for LIMIT 2000`).bind(from, addDays(todayET(), 400)).all();
  const loose = await db.prepare("SELECT i.id, i.number, i.total, date(i.paid_at, '-5 hours') AS day, c.name AS contact_name, c.company FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status = 'paid' AND i.job_id IS NULL AND i.paid_at IS NOT NULL AND date(i.paid_at, '-5 hours') >= ?1").bind(from).all();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//J&J Coastal Complete//J&J CRM//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:J&J CRM jobs', 'X-WR-TIMEZONE:America/New_York', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  const day = (d) => d.replace(/-/g, '');
  for (const j of rows.results || []) {
    const who = j.company && j.company !== j.contact_name ? `${j.contact_name} (${j.company})` : j.contact_name;
    const paid = j.status === 'paid';
    const title = paid ? `PAID ${money0(j.paid_total || j.amount)} · ${who} · ${j.title}${j.paid_nums ? ` (${j.paid_nums})` : ''}` : `${j.title} · ${who}`;
    L.push('BEGIN:VEVENT', `UID:job-${j.id}@crm.jjcoastalcomplete.pro`, `DTSTAMP:${stamp}`);
    if (j.start_time && /^\d\d:\d\d/.test(j.start_time) && !paid) {
      const mins = Math.max(30, Math.round((Number(j.hours) || 1) * 60));
      const [h, mi] = j.start_time.split(':').map(Number), endM = h * 60 + mi + mins;
      const endDay = endM >= 1440 ? addDays(j.scheduled_for, 1) : j.scheduled_for, em = endM % 1440;
      L.push(`DTSTART;TZID=America/New_York:${day(j.scheduled_for)}T${String(h).padStart(2, '0')}${String(mi).padStart(2, '0')}00`, `DTEND;TZID=America/New_York:${day(endDay)}T${String(Math.floor(em / 60)).padStart(2, '0')}${String(em % 60).padStart(2, '0')}00`);
    } else L.push(`DTSTART;VALUE=DATE:${day(j.scheduled_for)}`, `DTEND;VALUE=DATE:${day(addDays(j.scheduled_for, 1))}`);
    L.push(`SUMMARY:${icsEsc(title)}`, `DESCRIPTION:${icsEsc([`Status: ${j.status.replace('_', ' ')}`, j.amount ? `Price: ${money0(j.amount)}` : '', j.phone ? `Phone: ${j.phone}` : '', `Open in the CRM: https://${host}/crm/#/job/${j.id}`].filter(Boolean).join('\n'))}`);
    if (j.location || j.address) L.push(`LOCATION:${icsEsc(j.location || j.address)}`);
    L.push(paid ? 'TRANSP:TRANSPARENT' : 'TRANSP:OPAQUE', 'END:VEVENT');
  }
  for (const i of loose.results || []) {
    const who = i.company && i.company !== i.contact_name ? `${i.contact_name} (${i.company})` : i.contact_name;
    L.push('BEGIN:VEVENT', `UID:inv-${i.id}@crm.jjcoastalcomplete.pro`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${day(i.day)}`, `DTEND;VALUE=DATE:${day(addDays(i.day, 1))}`, `SUMMARY:${icsEsc(`PAID ${money0(i.total)} · ${who} (${i.number})`)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

// ---------- email helpers ----------
const subjectOf = (body) => ((/(?:^|\n)Subject: ([^\n]*)/.exec(body || '') || [])[1] || '').trim();
const partyOf = (body) => ((/^(?:To|From): ([^\n]*)/.exec(body || '') || [])[1] || '').trim();
const snippetOf = (body) => { const i = (body || '').indexOf('\n\n'); return (i >= 0 ? body.slice(i + 2) : body || '').replace(/\s+/g, ' ').trim().slice(0, 160); };

// Returns a Response when the request is one of the routes in this file, else null.
export async function proApi(ctx) {
  const { req, db, user, parts, url, h, isTech, isOwner } = ctx;
  const { json, oneLine, clip, isDate, addDays, todayET, BUSINESSES } = h;
  const m = req.method, [res, idStr, sub] = parts;
  const id = idStr && /^\d+$/.test(idStr) ? Number(idStr) : null;
  const deny = () => json({ ok: false, error: 'Your login cannot open this. Ask Jaden.' }, 403);
  const names = ['emails', 'mail', 'agreements', 'pricebook', 'dispatch', 'calfeed', 'funnel'];
  if (!names.includes(res) && !(res === 'contacts' && id && sub === 'project')) return null;
  if (isTech && res !== 'dispatch') return deny();
  await ensureSchema(db);
  const body = ctx.body || {};

  // ----- Put a contact in or take it out of "Projects and Potential Clients" -----
  if (res === 'contacts' && sub === 'project' && m === 'PUT') {
    await db.prepare("UPDATE contacts SET project = ?, updated_at = datetime('now') WHERE id = ?").bind(body.on ? 1 : 0, id).run();
    return json({ ok: true, project: body.on ? 1 : 0 });
  }

  // ----- A saved email draft: mark it sent or set it aside -----
  if (res === 'mail' && idStr === 'drafts' && parts[2] && /^\d+$/.test(parts[2]) && m === 'POST') {
    const st = body.status === 'sent' ? 'sent' : 'dropped';
    await db.prepare("UPDATE mail_drafts SET status = ?, updated_at = datetime('now') WHERE id = ?").bind(st, Number(parts[2])).run();
    return json({ ok: true });
  }

  // ----- Projects and Potential Clients: every plant and project lead, with its email trail -----
  if (res === 'emails' && m === 'GET' && url.searchParams.get('view') === 'projects') {
    await db.prepare(PROJECT_AUTO).run().catch(() => {});
    const q = oneLine(url.searchParams.get('q'), 80).replace(/[%_]/g, '');
    const like = q ? `%${q}%` : null;
    const [rows, unf] = await db.batch([
      db.prepare(`SELECT c.id, c.name, c.company, c.email, c.phone, c.status, c.kind, c.urgent, c.business, c.source, c.details, c.follow_up,
          (SELECT MAX(created_at) FROM notes n WHERE n.contact_id = c.id AND n.kind IN ${EMAIL_KINDS}) AS last_at,
          (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_in') AS ins,
          (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_out') AS outs,
          (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'bounce') AS bounces,
          (SELECT COUNT(*) FROM mail_drafts d WHERE d.contact_id = c.id AND d.status = 'sent') AS dsent,
          (SELECT body FROM notes n WHERE n.contact_id = c.id AND n.kind IN ${EMAIL_KINDS} ORDER BY n.created_at DESC LIMIT 1) AS last_body,
          (SELECT body FROM notes n WHERE n.contact_id = c.id AND n.kind = 'agent_find' ORDER BY n.id DESC LIMIT 1) AS find,
          (SELECT json_object('id', d.id, 'to', d.to_addr, 'subject', d.subject, 'body', d.body, 'url', d.url, 'at', d.updated_at, 'sent', (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_out' AND n.created_at >= d.created_at)) FROM mail_drafts d WHERE d.contact_id = c.id AND d.status = 'ready' ORDER BY d.id DESC LIMIT 1) AS draft
        FROM contacts c WHERE c.project = 1 AND (?1 IS NULL OR c.name LIKE ?1 OR c.company LIKE ?1 OR c.email LIKE ?1 OR c.details LIKE ?1)
        ORDER BY (ins > 0) DESC, (draft IS NOT NULL) DESC, last_at DESC, c.urgent DESC, c.id DESC LIMIT 300`).bind(like),
      db.prepare("SELECT COUNT(*) AS n FROM mail_unfiled WHERE status = 'new'"),
    ]);
    const projOf = (r) => {
      const f = (r.find || '').split('\n')[0].replace(/^Project found by the agent:\s*/, '');
      if (f) return f;
      const m1 = /Project: ([^·\n]+)/.exec(r.details || '');
      if (m1 && !/^none found/i.test(m1[1].trim())) return m1[1].trim();
      const m2 = /Offer: ([^\n]+)/.exec(r.details || '') || /Offer: ([^\n]+)/.exec(r.find || '');
      if (m2) return 'Offer: ' + m2[1].trim();
      const lines = String(r.details || '').split('\n').filter((x) => x && !/^Vetted Dec/.test(x));
      return (lines[0] || '').split(' · ').slice(0, 2).join(' · ');
    };
    const list = rows.results.map((r) => { let dr = null; try { dr = r.draft ? JSON.parse(r.draft) : null; } catch {} if (dr && dr.sent) dr = null; return {
      draft: dr,
      id: r.id, name: r.name, company: r.company, email: r.email, phone: r.phone, status: r.status, business: r.business, follow_up: r.follow_up,
      project: projOf(r).slice(0, 200), last_at: r.last_at, replies: r.ins, sent: r.outs || r.dsent, bounced: r.bounces,
      subject: subjectOf(r.last_body), snippet: r.last_body ? snippetOf(r.last_body) : '',
      state: r.ins ? 'replied' : r.bounces && !r.outs ? 'bounced' : dr ? 'ready' : (r.outs || r.dsent) ? 'sent' : r.email ? 'noemail' : 'call',
    }; });
    const cnt = list.reduce((a, r) => { a[r.state] = (a[r.state] || 0) + 1; return a; }, { all: list.length });
    return json({ ok: true, view: 'projects', projects: list, pcounts: cnt, counts: { unfiled: unf.results[0].n } });
  }

  // ----- Emails page: conversations, all mail, not filed, cold emails -----
  if (res === 'emails' && m === 'GET' && url.searchParams.get('view')) {
    const view = url.searchParams.get('view');
    const q = oneLine(url.searchParams.get('q'), 80).replace(/[%_]/g, '');
    const like = q ? `%${q}%` : null;
    const [convs, unf, counts] = await db.batch([
      db.prepare(`SELECT c.id, c.name, c.company, c.email, c.kind, c.status, c.business, c.source, x.last_at, x.kind AS last_kind, x.body AS last_body, x.cnt, x.ins, x.outs
        FROM (SELECT contact_id, MAX(created_at) AS last_at, kind, body, COUNT(*) AS cnt, SUM(kind = 'email_in') AS ins, SUM(kind = 'email_out') AS outs FROM notes WHERE kind IN ${EMAIL_KINDS} GROUP BY contact_id) x
        JOIN contacts c ON c.id = x.contact_id
        WHERE (?1 IS NULL OR c.name LIKE ?1 OR c.company LIKE ?1 OR c.email LIKE ?1 OR x.body LIKE ?1)
        ORDER BY x.last_at DESC LIMIT 400`).bind(like),
      db.prepare("SELECT id, account, direction, addr, name, subject, substr(body, 1, 600) AS body, url, sent_at FROM mail_unfiled WHERE status = 'new' AND (?1 IS NULL OR addr LIKE ?1 OR name LIKE ?1 OR subject LIKE ?1) ORDER BY sent_at DESC LIMIT 200").bind(like),
      db.prepare(`SELECT (SELECT COUNT(*) FROM mail_unfiled WHERE status = 'new') AS unfiled, (SELECT COUNT(*) FROM notes WHERE kind IN ${EMAIL_KINDS}) AS mail, (SELECT COUNT(*) FROM contacts WHERE project = 1) AS projects`),
    ]);
    const all = convs.results.map((r) => ({ id: r.id, name: r.name, company: r.company, email: r.email, kind: r.kind, status: r.status, business: r.business, cold: r.source === 'Intro email', last_at: r.last_at, last_kind: r.last_kind, subject: subjectOf(r.last_body), party: partyOf(r.last_body), snippet: r.last_kind === 'bounce' || r.last_kind === 'auto_reply' ? r.last_body.slice(0, 160) : snippetOf(r.last_body), count: r.cnt, replies: r.ins }));
    // Conversations: anyone who wrote back, plus every customer and non-cold contact. Cold emails with no reply have their own tab.
    const talk = all.filter((r) => r.replies > 0 || !r.cold || r.kind === 'customer');
    const c = { talk: talk.length, unfiled: counts.results[0].unfiled, replies: all.filter((r) => r.replies > 0).length, mail: counts.results[0].mail, projects: counts.results[0].projects };
    if (view === 'unfiled') return json({ ok: true, view, counts: c, unfiled: unf.results });
    if (view === 'replies') return json({ ok: true, view, counts: c, convs: all.filter((r) => r.replies > 0) });
    if (view === 'all') {
      const rows = await db.prepare(`SELECT n.id, n.contact_id, n.kind, n.body, n.created_at, n.job_id, c.name, c.company FROM notes n JOIN contacts c ON c.id = n.contact_id WHERE n.kind IN ${EMAIL_KINDS} AND (?1 IS NULL OR c.name LIKE ?1 OR c.company LIKE ?1 OR n.body LIKE ?1) ORDER BY n.created_at DESC LIMIT 300`).bind(like).all();
      return json({ ok: true, view, counts: c, mail: rows.results.map((n) => ({ id: n.id, contact_id: n.contact_id, name: n.name, company: n.company, kind: n.kind, at: n.created_at, job_id: n.job_id, subject: subjectOf(n.body), party: partyOf(n.body), snippet: n.kind === 'bounce' || n.kind === 'auto_reply' ? n.body.slice(0, 160) : snippetOf(n.body) })) });
    }
    return json({ ok: true, view: 'talk', counts: c, convs: talk });
  }
  if (res === 'emails') return null; // the cold-email view stays in the main file

  // ----- File a "not filed" email -----
  if (res === 'mail' && id && m === 'POST') {
    const row = await db.prepare("SELECT * FROM mail_unfiled WHERE id = ? AND status = 'new'").bind(id).first();
    if (!row) return json({ ok: false, error: 'That email was already filed or hidden.' }, 404);
    if (sub === 'hide') {
      await db.prepare("UPDATE mail_unfiled SET status = 'hidden' WHERE id = ?").bind(id).run();
      if (body && body.sender) await db.prepare("UPDATE mail_unfiled SET status = 'hidden' WHERE addr = ? AND status = 'new'").bind(row.addr).run();
      return json({ ok: true });
    }
    let cid = /^\d+$/.test(String((body && body.contact_id) || '')) ? Number(body.contact_id) : null;
    if (sub === 'lead') {
      const dom = (row.addr || '').split('@')[1] || '';
      const free = /^(gmail|yahoo|aol|outlook|hotmail|icloud|msn|live|comcast|att|verizon|me)\./i.test(dom);
      const company = oneLine(body && body.company, 120) || (!free && dom ? dom.replace(/\.(com|net|org|us|co|biz|pro)$/i, '').replace(/^\w/, (x) => x.toUpperCase()) : null);
      const name = oneLine(body && body.name, 120) || row.name || row.addr;
      const biz = BUSINESSES.includes(body && body.business) ? body.business : null;
      const r = await db.prepare("INSERT INTO contacts (kind, status, name, company, email, source, business, follow_up) VALUES ('lead', 'new', ?, ?, ?, 'Email', ?, ?)").bind(name, company, row.addr, biz, todayET()).run();
      cid = r.meta.last_row_id;
    } else if (sub !== 'file' || !cid) return json({ ok: false, error: 'Pick who this email is about.' }, 400);
    const c = await db.prepare('SELECT id, email FROM contacts WHERE id = ?').bind(cid).first();
    if (!c) return json({ ok: false, error: 'That contact was not found.' }, 404);
    const head = row.direction === 'out' ? `To: ${row.addr}` : `From: ${row.name ? row.name + ' ' : ''}<${row.addr}>`;
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO notes (contact_id, body, author, kind, ext_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(cid, clip(`${head}\nSubject: ${row.subject || ''}\n\n${row.body || ''}`, 4000), row.direction === 'out' ? 'Jaden' : (row.name || row.addr), row.direction === 'out' ? 'email_out' : 'email_in', row.ext_id, row.sent_at || new Date().toISOString().replace('T', ' ').slice(0, 19)),
      db.prepare("UPDATE mail_unfiled SET status = 'filed', contact_id = ? WHERE id = ?").bind(cid, id),
      db.prepare("UPDATE contacts SET email = ?, updated_at = datetime('now') WHERE id = ? AND (email IS NULL OR email = '')").bind(row.addr, cid),
      // Other unfiled mail from the same address goes with it.
      db.prepare(`INSERT OR IGNORE INTO notes (contact_id, body, author, kind, ext_id, created_at) SELECT ?, substr(CASE WHEN direction = 'out' THEN 'To: ' || addr ELSE 'From: ' || COALESCE(name || ' ', '') || '<' || addr || '>' END || char(10) || 'Subject: ' || COALESCE(subject,'') || char(10) || char(10) || COALESCE(body,''), 1, 4000), CASE WHEN direction = 'out' THEN 'Jaden' ELSE COALESCE(name, addr) END, CASE WHEN direction = 'out' THEN 'email_out' ELSE 'email_in' END, ext_id, COALESCE(sent_at, datetime('now')) FROM mail_unfiled WHERE addr = ? AND status = 'new' AND id <> ?`).bind(cid, row.addr, id),
      db.prepare("UPDATE mail_unfiled SET status = 'filed', contact_id = ? WHERE addr = ? AND status = 'new'").bind(cid, row.addr),
    ]);
    return json({ ok: true, contact_id: cid });
  }

  // ----- Maintenance plans -----
  if (res === 'agreements') {
    const today = todayET();
    if (m === 'GET' && !id) {
      await runAgreements(db, today, addDays).catch((e) => console.log('agreements run', e && e.message));
      const rows = await db.prepare(`SELECT a.*, c.name AS contact_name, c.company, (SELECT COUNT(*) FROM jobs j WHERE j.agreement_id = a.id) AS visits, (SELECT COALESCE(SUM(total),0) FROM invoices i WHERE i.agreement_id = a.id AND i.status = 'paid') AS paid FROM agreements a JOIN contacts c ON c.id = a.contact_id ORDER BY a.status = 'active' DESC, a.next_visit`).all();
      const list = rows.results.map((a) => ({ ...a, monthly: monthly(a.price, a.bill_every) }));
      const mrr = list.filter((a) => a.status === 'active').reduce((s, a) => s + a.monthly, 0);
      return json({ ok: true, agreements: list, mrr: Math.round(mrr * 100) / 100, periods: Object.entries(PERIODS).map(([k, v]) => [k, v[3]]) });
    }
    if (m === 'GET' && id) {
      const a = await db.prepare('SELECT a.*, c.name AS contact_name, c.company FROM agreements a JOIN contacts c ON c.id = a.contact_id WHERE a.id = ?').bind(id).first();
      if (!a) return json({ ok: false, error: 'Not found' }, 404);
      const [jobs, invs] = await db.batch([
        db.prepare('SELECT id, title, status, scheduled_for, start_time FROM jobs WHERE agreement_id = ? ORDER BY scheduled_for DESC LIMIT 60').bind(id),
        db.prepare('SELECT id, number, status, total, due_date, paid_at FROM invoices WHERE agreement_id = ? ORDER BY id DESC LIMIT 60').bind(id),
      ]);
      return json({ ok: true, agreement: { ...a, monthly: monthly(a.price, a.bill_every) }, jobs: jobs.results, invoices: invs.results, periods: Object.entries(PERIODS).map(([k, v]) => [k, v[3]]) });
    }
    if (m === 'POST' || m === 'PUT') {
      const f = {};
      const cid = /^\d+$/.test(String(body.contact_id || '')) ? Number(body.contact_id) : null;
      if (m === 'POST' && !cid) return json({ ok: false, error: 'Pick the customer.' }, 400);
      if (cid) { const c = await db.prepare('SELECT id, business, address FROM contacts WHERE id = ?').bind(cid).first(); if (!c) return json({ ok: false, error: 'That customer was not found.' }, 404); f.contact_id = cid; if (m === 'POST') { f.business = c.business; if (!body.location) f.location = c.address; } }
      if ('title' in body || m === 'POST') { f.title = oneLine(body.title, 120); if (!f.title) return json({ ok: false, error: 'Name the plan, like "Monthly conveyor PM".' }, 400); }
      if ('price' in body) f.price = Math.max(0, Math.round((Number(body.price) || 0) * 100) / 100);
      if ('bill_every' in body) f.bill_every = PERIODS[body.bill_every] ? body.bill_every : 'month';
      if ('visit_every' in body) f.visit_every = PERIODS[body.visit_every] ? body.visit_every : 'month';
      if ('visit_hours' in body) f.visit_hours = Number(body.visit_hours) > 0 ? Math.min(24, Number(body.visit_hours)) : null;
      if ('start_time' in body) f.start_time = /^\d\d:\d\d$/.test(body.start_time || '') ? body.start_time : null;
      if ('location' in body) f.location = oneLine(body.location, 200) || null;
      if ('service' in body) f.service = oneLine(body.service, 60) || null;
      if ('business' in body) f.business = BUSINESSES.includes(body.business) ? body.business : null;
      if ('details' in body) f.details = clip(body.details, 2000) || null;
      if ('auto_invoice' in body) f.auto_invoice = body.auto_invoice ? 1 : 0;
      if ('end_date' in body) f.end_date = isDate(body.end_date) ? body.end_date : null;
      if ('status' in body && ['active', 'paused', 'ended'].includes(body.status)) f.status = body.status;
      if (m === 'POST' || 'start_date' in body) {
        const sd = isDate(body.start_date) ? body.start_date : today;
        f.start_date = sd;
        if (m === 'POST') { f.next_visit = isDate(body.first_visit) ? body.first_visit : sd; f.next_bill = sd; }
      }
      if ('next_visit' in body) f.next_visit = isDate(body.next_visit) ? body.next_visit : null;
      if ('next_bill' in body) f.next_bill = isDate(body.next_bill) ? body.next_bill : null;
      const keys = Object.keys(f);
      if (m === 'POST') {
        if (!('price' in f)) f.price = 0;
        const k2 = Object.keys(f);
        const r = await db.prepare(`INSERT INTO agreements (${k2.join(', ')}) VALUES (${k2.map(() => '?').join(', ')})`).bind(...k2.map((k) => f[k])).run();
        await runAgreements(db, today, addDays).catch(() => {});
        return json({ ok: true, id: r.meta.last_row_id });
      }
      if (!id) return json({ ok: false, error: 'Bad request' }, 400);
      if (keys.length) await db.prepare(`UPDATE agreements SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...keys.map((k) => f[k]), id).run();
      await runAgreements(db, today, addDays).catch(() => {});
      return json({ ok: true });
    }
    if (m === 'DELETE' && id) {
      if (!isOwner) return deny();
      // Plan visits that haven't happened yet go with it; past jobs and invoices stay.
      await db.batch([
        db.prepare("DELETE FROM jobs WHERE agreement_id = ? AND status = 'scheduled' AND scheduled_for > ?").bind(id, today),
        db.prepare('DELETE FROM agreements WHERE id = ?').bind(id),
      ]);
      return json({ ok: true });
    }
  }

  // ----- Price book -----
  if (res === 'pricebook') {
    if (m === 'GET') {
      const rows = await db.prepare('SELECT id, name, kind, unit, price, cost, trade, details, active FROM price_items ORDER BY active DESC, trade, kind, name COLLATE NOCASE LIMIT 1000').all();
      return json({ ok: true, items: rows.results, kinds: PRICE_KINDS });
    }
    if (m === 'DELETE' && id) { await db.prepare('DELETE FROM price_items WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    if (m === 'POST' || m === 'PUT') {
      const f = {
        name: oneLine(body.name, 160), kind: PRICE_KINDS.includes(body.kind) ? body.kind : 'service', unit: oneLine(body.unit, 20) || null,
        price: Math.max(0, Math.round((Number(body.price) || 0) * 100) / 100), cost: body.cost === '' || body.cost == null ? null : Math.max(0, Math.round((Number(body.cost) || 0) * 100) / 100),
        trade: oneLine(body.trade, 60) || null, details: clip(body.details, 1000) || null, active: body.active === false || body.active === 0 ? 0 : 1,
      };
      if (!f.name) return json({ ok: false, error: 'Name the item.' }, 400);
      const k = Object.keys(f);
      if (m === 'POST') { const r = await db.prepare(`INSERT INTO price_items (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).bind(...k.map((x) => f[x])).run(); return json({ ok: true, id: r.meta.last_row_id }); }
      if (!id) return json({ ok: false, error: 'Bad request' }, 400);
      await db.prepare(`UPDATE price_items SET ${k.map((x) => `${x} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...k.map((x) => f[x]), id).run();
      return json({ ok: true });
    }
  }

  // ----- Dispatch board: one day, every tech -----
  if (res === 'dispatch' && m === 'GET') {
    if (isTech) return deny();
    const day = isDate(url.searchParams.get('day')) ? url.searchParams.get('day') : todayET();
    const biz = BUSINESSES.includes(url.searchParams.get('business')) ? url.searchParams.get('business') : null;
    const [rec, jobs, open, users] = await db.batch([...reconcileStmts(db).slice(0, 1),
      db.prepare(`SELECT ${h.JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for = ?1 AND j.status NOT IN ('lost','cancelled') AND (?2 IS NULL OR j.business = ?2) ORDER BY CASE WHEN j.start_time IS NULL THEN 1 ELSE 0 END, j.start_time`).bind(day, biz),
      db.prepare(`SELECT ${h.JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for IS NULL AND j.status IN ('scheduled','in_progress','quote') AND (?1 IS NULL OR j.business = ?1) ORDER BY j.id DESC LIMIT 40`).bind(biz),
      db.prepare("SELECT id, name, username, CASE WHEN id = (SELECT MIN(id) FROM users) THEN 'owner' ELSE role END AS role FROM users ORDER BY id"),
    ]);
    void rec;
    return json({ ok: true, day, jobs: jobs.results, unscheduled: open.results, users: users.results });
  }

  // ----- Calendar feed link for Google Calendar -----
  if (res === 'calfeed') {
    if (!isOwner) return deny();
    const row = await db.prepare("SELECT value FROM settings WHERE key = 'ics_token'").first();
    if (m === 'GET') return json({ ok: true, on: !!(row && row.value), url: row && row.value ? `https://${url.host}/crm/cal/${row.value}.ics` : null });
    if (m === 'POST') {
      const t = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('');
      await db.batch([
        db.prepare("INSERT INTO settings (key, value) VALUES ('ics_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(t),
        // Paid jobs up to Dec 24, 2026 were put on Jaden's Google Calendar by hand, so the feed starts after them.
        db.prepare("INSERT INTO settings (key, value) VALUES ('ics_from', ?) ON CONFLICT(key) DO UPDATE SET value = MAX(value, excluded.value)").bind([body && isDate(body.from) ? body.from : todayET(), FEED_FLOOR].sort().pop()),
      ]);
      return json({ ok: true, on: true, url: `https://${url.host}/crm/cal/${t}.ics` });
    }
    if (m === 'DELETE') { await db.prepare("DELETE FROM settings WHERE key = 'ics_token'").run(); return json({ ok: true, on: false }); }
  }

  // ----- Sales funnel for Reports: where leads come from, how many turn into paid work -----
  if (res === 'funnel' && m === 'GET') {
    const since = isDate(url.searchParams.get('since')) ? url.searchParams.get('since') : addDays(todayET(), -365);
    const [src, q, avg] = await db.batch([
      db.prepare(`SELECT COALESCE(NULLIF(c.source,''),'Not set') AS source, COUNT(*) AS leads,
          SUM(CASE WHEN c.kind = 'customer' OR c.status = 'won' THEN 1 ELSE 0 END) AS won,
          SUM(CASE WHEN c.status IN ('contacted','quoted') THEN 1 ELSE 0 END) AS working,
          COALESCE((SELECT SUM(i.total) FROM invoices i JOIN contacts c2 ON c2.id = i.contact_id WHERE i.status = 'paid' AND COALESCE(NULLIF(c2.source,''),'Not set') = COALESCE(NULLIF(c.source,''),'Not set')), 0) AS paid
        FROM contacts c WHERE c.created_at >= ?1 GROUP BY 1 ORDER BY paid DESC, leads DESC LIMIT 20`).bind(since),
      db.prepare("SELECT COUNT(*) AS sent, SUM(status = 'approved') AS won, SUM(status = 'declined') AS lost FROM quotes WHERE created_at >= ?1 AND status IN ('sent','approved','declined')").bind(since),
      db.prepare("SELECT COUNT(*) AS n, COALESCE(AVG(total),0) AS avg, COALESCE(SUM(total),0) AS total FROM invoices WHERE status = 'paid' AND paid_at >= ?1").bind(since),
    ]);
    const ag = await db.prepare("SELECT price, bill_every FROM agreements WHERE status = 'active'").all();
    const mrr = ag.results.reduce((s, a) => s + monthly(a.price, a.bill_every), 0);
    return json({ ok: true, since, sources: src.results, quotes: q.results[0], invoices: avg.results[0], plans: { n: ag.results.length, mrr: Math.round(mrr * 100) / 100 } });
  }
  return null;
}
