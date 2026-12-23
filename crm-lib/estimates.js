// AI quotes (estimates), price book and job budgets for the J&J CRM.
// Upload photos, prints (PDF) and a job description; AI writes a takeoff:
// materials, equipment rentals and labor hours. Prices start as AI estimates,
// then come from Jaden's own price book once he saves a real price.
// Supplier links are plain search links on each supplier's site (no scraping, no paid APIs).
// Owner and office only. Tables are created on first use.

const VISION = '@cf/meta/llama-4-scout-17b-16e-instruct';
const TEXT = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const LLAVA = '@cf/llava-hf/llava-1.5-7b-hf';
const MAX_IMG = 1300000; // data URL length
const MAX_FILES = 8;

const DEFAULTS = { labor_cost: 45, margin_pct: 35, contingency_pct: 5, tax_rate: 0, show: 'grouped' };
const SUPPLIERS = ['Home Depot', "Lowe's", 'Harbor Freight', 'Linde', 'Sunbelt', 'Home Depot rental', 'Other'];

let ready = false;
async function ensure(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS estimates (id INTEGER PRIMARY KEY, title TEXT, contact_id INTEGER, job_id INTEGER, quote_id INTEGER, business TEXT, trade TEXT, location TEXT, description TEXT, status TEXT NOT NULL DEFAULT 'draft', settings TEXT, result TEXT, ai_model TEXT, ai_error TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    db.prepare('CREATE INDEX IF NOT EXISTS estimates_job ON estimates(job_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS estimates_quote ON estimates(quote_id)'),
    db.prepare("CREATE TABLE IF NOT EXISTS estimate_files (id INTEGER PRIMARY KEY, estimate_id INTEGER NOT NULL, name TEXT, mime TEXT NOT NULL, data TEXT, ai_text TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    db.prepare('CREATE INDEX IF NOT EXISTS estfiles_est ON estimate_files(estimate_id)'),
    db.prepare("CREATE TABLE IF NOT EXISTS price_book (id INTEGER PRIMARY KEY, name TEXT NOT NULL, key TEXT UNIQUE NOT NULL, unit TEXT, cost REAL NOT NULL, supplier TEXT, kind TEXT NOT NULL DEFAULT 'material', updated_at TEXT NOT NULL DEFAULT (datetime('now')))")
  ]);
  ready = true;
}

const clip = (v, n) => (v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const line = (v, n) => clip(v, n).replace(/[\r\n]+/g, ' ');
const cents = (n) => Math.round(n * 100) / 100;
const numIn = (v, lo, hi, dflt) => { const n = parseFloat(String(v ?? '').replace(/[$,%\s]/g, '')); return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt; };
const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9.\/"]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 120);
const parseJ = (s, d) => { try { const v = JSON.parse(s); return v == null ? d : v; } catch { return d; } };
const todayET = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const BIZ = ['J&J Coastal', 'J&J Industrial Worx'];
const bizFor = (t) => (/industrial|millwright|welding|fabricat/i.test(t || '') ? 'J&J Industrial Worx' : 'J&J Coastal');

export function settingsOf(raw) {
  const s = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  return {
    labor_cost: numIn(s.labor_cost, 0, 1000, DEFAULTS.labor_cost),
    margin_pct: numIn(s.margin_pct, 0, 90, DEFAULTS.margin_pct),
    contingency_pct: numIn(s.contingency_pct, 0, 50, DEFAULTS.contingency_pct),
    tax_rate: numIn(s.tax_rate, 0, 20, 0),
    show: s.show === 'detail' ? 'detail' : 'grouped'
  };
}

// Cleans one takeoff (from AI or from the edit screen).
export function cleanResult(r) {
  r = r && typeof r === 'object' ? r : {};
  const sup = (v, dflt) => { const s = line(v, 30); const hit = SUPPLIERS.find((x) => x.toLowerCase() === s.toLowerCase()); return hit || (/lowe/i.test(s) ? "Lowe's" : /harbor/i.test(s) ? 'Harbor Freight' : /linde|praxair|airgas/i.test(s) ? 'Linde' : /sunbelt|united rental/i.test(s) ? 'Sunbelt' : /home ?depot/i.test(s) ? (/rent/i.test(s) ? 'Home Depot rental' : 'Home Depot') : dflt); };
  const src = (v) => (['ai', 'book', 'you'].includes(v) ? v : 'ai');
  const materials = (Array.isArray(r.materials) ? r.materials : []).slice(0, 80).map((m) => ({
    desc: line(m && (m.desc || m.name || m.item), 160), qty: cents(numIn(m && m.qty, 0, 100000, 1)), unit: line(m && m.unit, 16) || 'ea',
    cost: cents(numIn(m && (m.cost ?? m.unit_cost ?? m.price), 0, 1000000, 0)), supplier: sup(m && m.supplier, 'Home Depot'), search: line((m && m.search) || (m && (m.desc || m.name)), 80), src: src(m && m.src)
  })).filter((m) => m.desc);
  const rentals = (Array.isArray(r.rentals) ? r.rentals : []).slice(0, 30).map((m) => ({
    desc: line(m && (m.desc || m.name || m.item), 160), qty: cents(numIn(m && m.qty, 0, 1000, 1)), days: cents(numIn(m && m.days, 0, 365, 1)),
    rate: cents(numIn(m && (m.rate ?? m.day_rate ?? m.cost), 0, 100000, 0)), supplier: sup(m && m.supplier, 'Sunbelt'), search: line((m && m.search) || (m && (m.desc || m.name)), 80), src: src(m && m.src)
  })).filter((m) => m.desc);
  const labor = (Array.isArray(r.labor) ? r.labor : []).slice(0, 40).map((m) => ({
    desc: line(m && (m.desc || m.task), 160), hours: cents(numIn(m && m.hours, 0, 10000, 0)), crew: Math.round(numIn(m && m.crew, 1, 50, 1))
  })).filter((m) => m.desc);
  const list = (a, n) => (Array.isArray(a) ? a : []).slice(0, n).map((x) => line(x, 240)).filter(Boolean);
  return { summary: clip(r.summary || r.scope, 2000), assumptions: list(r.assumptions, 12), questions: list(r.questions, 8), materials, rentals, labor, trade: line(r.trade, 60) };
}

export function totals(res, st) {
  const mat = cents(res.materials.reduce((a, m) => a + m.qty * m.cost, 0));
  const rent = cents(res.rentals.reduce((a, m) => a + m.qty * m.days * m.rate, 0));
  const hours = cents(res.labor.reduce((a, m) => a + m.hours * m.crew, 0));
  const lab = cents(hours * st.labor_cost);
  const base = mat + rent + lab;
  const cont = cents(base * st.contingency_pct / 100);
  const cost = cents(base + cont);
  const k = st.margin_pct < 100 ? 1 / (1 - st.margin_pct / 100) : 1;
  const bid = Math.ceil(cost * k / 5) * 5; // round up to the next $5
  return { materials: mat, rentals: rent, hours, labor: lab, contingency: cont, cost, bid, profit: cents(bid - cost), k };
}

// Fills prices from the price book where the item matches a saved price.
async function applyBook(db, res) {
  const rows = (await db.prepare('SELECT name, key, unit, cost, supplier, kind FROM price_book ORDER BY updated_at DESC LIMIT 2000').all()).results;
  if (!rows.length) return res;
  const find = (desc, kind) => {
    const k = keyOf(desc);
    const bk = (b) => b.key.replace(/ #rental$/, '');
    let hit = rows.find((b) => b.kind === kind && bk(b) === k);
    if (!hit) {
      const toks = new Set(k.split(' '));
      hit = rows.find((b) => { if (b.kind !== kind) return false; const bt = bk(b).split(' '); return bt.length >= 2 && bt.every((t) => toks.has(t)); });
    }
    return hit;
  };
  for (const m of res.materials) { if (m.src === 'you') continue; const b = find(m.desc, 'material'); if (b) { m.cost = b.cost; if (b.supplier) m.supplier = b.supplier; if (b.unit) m.unit = b.unit; m.src = 'book'; } }
  for (const m of res.rentals) { if (m.src === 'you') continue; const b = find(m.desc, 'rental'); if (b) { m.rate = b.cost; if (b.supplier) m.supplier = b.supplier; m.src = 'book'; } }
  return res;
}

function systemPrompt(st, biz) {
  return `You are the estimator for ${biz === 'J&J Industrial Worx' ? 'J&J Industrial Worx, the industrial side of J&J Coastal Complete (millwright, welding, conveyors, pumps, food processing plant maintenance and builds)' : 'J&J Coastal Complete (handyman, home repair, mobile mechanic, marine, light construction)'} in the Tampa Bay area of Florida. Prices are 2026 retail in Florida.
Read the job description, the photos and any drawing or print text, then write a takeoff: every material with a realistic quantity (include fasteners, consumables, waste allowance), every piece of equipment to rent with days, and the labor broken into tasks with hours and crew size. Take measurements and quantities from the prints when they are readable; say in assumptions when you guessed a size.
Pick the supplier for each item:
- Home Depot or Lowe's: lumber, drywall, plumbing, electrical, fasteners, paint, concrete, hardware, building materials.
- Harbor Freight: cheap hand tools, abrasives, grinding and cutting discs, tarps, shop consumables.
- Linde: welding gases (argon, mixed gas, oxygen, acetylene), welding wire, rods, tungsten, tips, welding safety gear.
- Sunbelt: heavy or industrial rentals (scissor and boom lifts, forklifts, welders, generators, air compressors, mini excavators, dehumidifiers).
- Home Depot rental: small tool rentals (tile saws, floor sanders, small trailers, carpet cleaners).
"search" is a short product search a buyer would type on that supplier's site, like "2x4x8 pressure treated" or "E7018 1/8 welding rod 10 lb".
Costs are J&J's cost per unit before markup. Rental "rate" is the cost per day for one unit. Do not include labor in materials. Do not add profit; the CRM adds margin.
Reply with ONLY JSON:
{"trade":"...","summary":"2 to 5 plain sentences describing the work for the customer","assumptions":["..."],"questions":["things to check on site before the price is final"],"materials":[{"desc":"...","qty":1,"unit":"ea|ft|sqft|lb|gal|box|bag|sheet|roll|tank","cost":0,"supplier":"Home Depot","search":"..."}],"rentals":[{"desc":"...","qty":1,"days":1,"rate":0,"supplier":"Sunbelt","search":"..."}],"labor":[{"desc":"...","hours":0,"crew":1}]}`;
}

function parseOut(out) {
  let t = out && (out.response ?? (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content));
  if (t && typeof t === 'object') return t;
  t = String(t || '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('no json');
  return JSON.parse(t.slice(a, b + 1));
}

async function runAI(env, est, files) {
  const st = settingsOf(parseJ(est.settings, {}));
  const imgs = files.filter((f) => /^image\//.test(f.mime) && f.data);
  const docs = files.filter((f) => f.ai_text && !/^image\//.test(f.mime));
  let text = `Job: ${est.title || 'Untitled'}\nTrade: ${est.trade || 'not given'}\nLocation: ${est.location || 'Tampa Bay, FL'}\n\nDescription from Jaden:\n${est.description || '(none)'}\n`;
  for (const d of docs) text += `\n--- Text from the print or document "${d.name || 'file'}" ---\n${clip(d.ai_text, 12000)}\n`;
  if (imgs.length) text += `\n${imgs.length} photo${imgs.length > 1 ? 's are' : ' is'} attached (job site photos or prints).`;
  const sys = systemPrompt(st, est.business);
  // 1) vision model reads the photos and writes the takeoff in one pass.
  try {
    const content = [{ type: 'text', text }].concat(imgs.slice(0, 4).map((f) => ({ type: 'image_url', image_url: { url: f.data } })));
    const out = await env.AI.run(VISION, { messages: [{ role: 'system', content: sys }, { role: 'user', content }], max_tokens: 3500, temperature: 0.2, response_format: { type: 'json_object' } });
    return { result: cleanResult(parseOut(out)), model: VISION };
  } catch (e) { /* try the other image input shape below */ }
  if (imgs.length) {
    try {
      const out = await env.AI.run(VISION, { messages: [{ role: 'system', content: sys }, { role: 'user', content: text + '\n(The first photo is attached.)' }], image: imgs[0].data, max_tokens: 3500, temperature: 0.2 });
      return { result: cleanResult(parseOut(out)), model: VISION };
    } catch (e) { /* fall back below */ }
  }
  // 2) describe each photo, then a text model writes the takeoff.
  let desc = '';
  for (const f of imgs.slice(0, 4)) {
    try {
      const bytes = Uint8Array.from(atob(f.data.split(',')[1] || ''), (c) => c.charCodeAt(0));
      const v = await env.AI.run(LLAVA, { image: [...bytes], prompt: 'Describe this job-site photo or drawing for a contractor estimating the work: what it shows, sizes or dimensions you can read, materials, condition, damage. Be specific and short.', max_tokens: 350 });
      desc += `\nPhoto "${f.name || 'photo'}": ${clip(v && (v.description || v.response), 1200)}`;
    } catch {}
  }
  const out = await env.AI.run(TEXT, { messages: [{ role: 'system', content: sys }, { role: 'user', content: text + (desc ? '\nWhat the photos show:' + desc : '') }], max_tokens: 3000, temperature: 0.2, response_format: { type: 'json_object' } });
  return { result: cleanResult(parseOut(out)), model: TEXT };
}

const EST_COLS = 'e.id, e.title, e.contact_id, e.job_id, e.quote_id, e.business, e.trade, e.location, e.description, e.status, e.settings, e.result, e.ai_model, e.ai_error, e.created_at, e.updated_at, c.name AS contact_name, c.company AS contact_company, q.number AS quote_number, q.status AS quote_status, q.job_id AS quote_job_id';
function estOut(e) {
  const st = settingsOf(parseJ(e.settings, {}));
  const res = cleanResult(parseJ(e.result, {}));
  return { ...e, settings: st, result: res, totals: totals(res, st), job_id: e.job_id || e.quote_job_id || null };
}

// Quote lines from an estimate: grouped (labor / materials / equipment) or one line per item.
export function quoteItems(est) {
  const st = est.settings, res = est.result, t = est.totals;
  const k = t.k * (1 + st.contingency_pct / 100);
  const items = [];
  if (st.show === 'detail') {
    if (t.hours) items.push({ desc: 'Labor: ' + res.labor.map((l) => l.desc).join('; ').slice(0, 260), qty: t.hours, price: cents(st.labor_cost * k) });
    for (const m of res.materials) items.push({ desc: m.desc + (m.unit && m.unit !== 'ea' ? ` (${m.unit})` : ''), qty: m.qty, price: cents(m.cost * k) });
    for (const r of res.rentals) items.push({ desc: 'Equipment rental: ' + r.desc + ` (${r.days} day${r.days === 1 ? '' : 's'})`, qty: r.qty, price: cents(r.days * r.rate * k) });
  } else {
    if (t.hours) items.push({ desc: 'Labor: ' + res.labor.map((l) => l.desc).join('; ').slice(0, 260), qty: 1, price: cents(t.labor * k) });
    if (t.materials) items.push({ desc: 'Materials and supplies' + (res.materials.length ? ': ' + res.materials.slice(0, 8).map((m) => m.desc).join(', ').slice(0, 240) : ''), qty: 1, price: cents(t.materials * k) });
    if (t.rentals) items.push({ desc: 'Equipment rental: ' + res.rentals.map((r) => r.desc).join(', ').slice(0, 260), qty: 1, price: cents(t.rentals * k) });
  }
  // Put the rounding to the bid on the first line so the quote total matches the bid.
  const sum = cents(items.reduce((a, it) => a + it.qty * it.price, 0));
  const diff = cents(t.bid - sum);
  if (items.length && Math.abs(diff) >= 0.01) {
    const first = items[0];
    if (first.qty === 1) first.price = cents(first.price + diff); else items.push({ desc: 'Job setup and cleanup', qty: 1, price: diff });
  }
  return items.filter((it) => it.price !== 0 || it.qty);
}

export async function estimatesApi(req, db, user, parts, env, h) {
  const { json } = h;
  const m = req.method;
  const [res, idStr, sub, sub2] = parts;
  const role = h.roles.includes(user.role) ? user.role : 'tech';
  if (role === 'tech') return json({ ok: false, error: 'Your login cannot open this. Ask Jaden.' }, 403);
  await ensure(db);
  const id = idStr && /^\d+$/.test(idStr) ? Number(idStr) : null;
  const ctype = req.headers.get('Content-Type') || '';
  const body = (m === 'POST' || m === 'PUT') && /json/.test(ctype) ? await req.json().catch(() => ({})) : {};

  // ----- price book -----
  if (res === 'pricebook') {
    if (m === 'GET') {
      const rows = await db.prepare('SELECT id, name, unit, cost, supplier, kind, updated_at FROM price_book ORDER BY kind, name LIMIT 2000').all();
      return json({ ok: true, items: rows.results });
    }
    if (m === 'POST') {
      const name = line(body.name, 160), cost = numIn(body.cost, 0, 1000000, null);
      if (!name || cost == null) return json({ ok: false, error: 'Give the item a name and a price.' }, 400);
      const kind = body.kind === 'rental' ? 'rental' : 'material';
      const sup = SUPPLIERS.includes(body.supplier) ? body.supplier : null;
      await db.prepare("INSERT INTO price_book (name, key, unit, cost, supplier, kind) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET name = excluded.name, unit = excluded.unit, cost = excluded.cost, supplier = excluded.supplier, kind = excluded.kind, updated_at = datetime('now')")
        .bind(name, keyOf(name) + (kind === 'rental' ? ' #rental' : ''), line(body.unit, 16) || null, cents(cost), sup, kind).run();
      return json({ ok: true });
    }
    if (m === 'DELETE' && id) { await db.prepare('DELETE FROM price_book WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    return json({ ok: false, error: 'Not found.' }, 404);
  }

  // ----- job budget: estimate vs what was spent -----
  if (idStr === 'budget' && sub && /^\d+$/.test(sub) && m === 'GET') {
    const jid = Number(sub);
    const e = await db.prepare(`SELECT ${EST_COLS} FROM estimates e LEFT JOIN contacts c ON c.id = e.contact_id LEFT JOIN quotes q ON q.id = e.quote_id WHERE e.job_id = ?1 OR e.quote_id IN (SELECT id FROM quotes WHERE job_id = ?1) ORDER BY (q.status = 'approved') DESC, e.id DESC LIMIT 1`).bind(jid).first();
    const [costs, time, job] = await db.batch([
      db.prepare('SELECT kind, SUM(amount) AS amt FROM job_costs WHERE job_id = ? GROUP BY kind').bind(jid),
      db.prepare('SELECT COALESCE(SUM(COALESCE(minutes, CAST((julianday(\'now\') - julianday(started_at)) * 1440 AS INTEGER))),0) AS minutes FROM time_entries WHERE job_id = ?').bind(jid),
      db.prepare('SELECT id, amount FROM jobs WHERE id = ?').bind(jid)
    ]);
    if (!job.results[0]) return json({ ok: false, error: 'That job was not found.' }, 404);
    const by = {}; for (const r of costs.results) by[r.kind] = r.amt || 0;
    const actual = { materials: cents((by.materials || 0) + (by.parts || 0)), rentals: cents(by.equipment || 0), helper: cents(by.labor || 0), other: cents(by.other || 0), hours: cents((time.results[0].minutes || 0) / 60) };
    return json({ ok: true, estimate: e ? (() => { const o = estOut(e); return { id: o.id, title: o.title, settings: o.settings, totals: o.totals }; })() : null, actual, price: job.results[0].amount });
  }

  // ----- photos and prints on an estimate -----
  if (idStr === 'file' && sub && /^\d+$/.test(sub) && m === 'GET') {
    const f = await db.prepare('SELECT mime, data FROM estimate_files WHERE id = ?').bind(Number(sub)).first();
    if (!f || !f.data || !/^data:image\/(jpeg|png|webp);base64,/.test(f.data)) return json({ ok: false, error: 'Not found.' }, 404);
    const mime = f.data.slice(5, f.data.indexOf(';'));
    const bin = Uint8Array.from(atob(f.data.split(',')[1]), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" } });
  }

  const load = async (eid) => db.prepare(`SELECT ${EST_COLS} FROM estimates e LEFT JOIN contacts c ON c.id = e.contact_id LEFT JOIN quotes q ON q.id = e.quote_id WHERE e.id = ?`).bind(eid).first();

  if (!id) {
    if (m === 'GET') {
      const rows = await db.prepare(`SELECT ${EST_COLS} FROM estimates e LEFT JOIN contacts c ON c.id = e.contact_id LEFT JOIN quotes q ON q.id = e.quote_id ORDER BY e.id DESC LIMIT 200`).all();
      return json({ ok: true, estimates: rows.results.map(estOut).map((o) => ({ id: o.id, title: o.title, contact_name: o.contact_name, contact_company: o.contact_company, business: o.business, trade: o.trade, status: o.status, bid: o.totals.bid, cost: o.totals.cost, quote_id: o.quote_id, quote_number: o.quote_number, quote_status: o.quote_status, job_id: o.job_id, created_at: o.created_at })) });
    }
    if (m === 'POST') {
      const cid = body.contact_id && /^\d+$/.test(String(body.contact_id)) ? Number(body.contact_id) : null;
      if (cid && !(await db.prepare('SELECT id FROM contacts WHERE id = ?').bind(cid).first())) return json({ ok: false, error: 'That client was not found.' }, 400);
      const jid = body.job_id && /^\d+$/.test(String(body.job_id)) ? Number(body.job_id) : null;
      const title = line(body.title, 160) || 'New estimate';
      const trade = line(body.trade, 60) || null;
      const biz = BIZ.includes(body.business) ? body.business : bizFor(trade);
      const st = settingsOf({ ...DEFAULTS, margin_pct: biz === 'J&J Industrial Worx' ? 35 : DEFAULTS.margin_pct, ...(body.settings || {}) });
      const r = await db.prepare('INSERT INTO estimates (title, contact_id, job_id, business, trade, location, description, settings, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(title, cid, jid, biz, trade, line(body.location, 200) || null, clip(body.description, 6000) || null, JSON.stringify(st), user.id).run();
      return json({ ok: true, id: r.meta.last_row_id });
    }
    return json({ ok: false, error: 'Not found.' }, 404);
  }

  const e = await load(id);
  if (!e) return json({ ok: false, error: 'That estimate was not found.' }, 404);

  if (!sub && m === 'GET') {
    const files = await db.prepare('SELECT id, name, mime, CASE WHEN data IS NULL THEN 0 ELSE 1 END AS has_img, substr(ai_text,1,400) AS text_peek FROM estimate_files WHERE estimate_id = ? ORDER BY id').bind(id).all();
    return json({ ok: true, estimate: estOut(e), files: files.results });
  }

  if (!sub && m === 'PUT') {
    const f = {};
    if ('title' in body) f.title = line(body.title, 160) || 'Estimate';
    if ('description' in body) f.description = clip(body.description, 6000) || null;
    if ('location' in body) f.location = line(body.location, 200) || null;
    if ('trade' in body) f.trade = line(body.trade, 60) || null;
    if ('business' in body && BIZ.includes(body.business)) f.business = body.business;
    if ('contact_id' in body) {
      const cid = body.contact_id && /^\d+$/.test(String(body.contact_id)) ? Number(body.contact_id) : null;
      if (cid && !(await db.prepare('SELECT id FROM contacts WHERE id = ?').bind(cid).first())) return json({ ok: false, error: 'That client was not found.' }, 400);
      f.contact_id = cid;
    }
    if ('settings' in body) f.settings = JSON.stringify(settingsOf(body.settings));
    if ('result' in body) f.result = JSON.stringify(cleanResult(body.result));
    const keys = Object.keys(f);
    if (keys.length) await db.prepare(`UPDATE estimates SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...keys.map((k) => f[k]), id).run();
    return json({ ok: true, estimate: estOut(await load(id)) });
  }

  if (!sub && m === 'DELETE') {
    await db.batch([db.prepare('DELETE FROM estimate_files WHERE estimate_id = ?').bind(id), db.prepare('DELETE FROM estimates WHERE id = ?').bind(id)]);
    return json({ ok: true });
  }

  if (sub === 'files' && m === 'POST') {
    const n = (await db.prepare('SELECT COUNT(*) AS n FROM estimate_files WHERE estimate_id = ?').bind(id).first()).n;
    if (n >= MAX_FILES) return json({ ok: false, error: `Up to ${MAX_FILES} photos or prints per estimate.` }, 400);
    const name = line(req.headers.get('X-File-Name') || body.name, 120) || null;
    if (/application\/pdf/.test(ctype)) {
      // A print or spec as PDF: read its text with Workers AI, keep only the text.
      const buf = await req.arrayBuffer();
      if (buf.byteLength > 10 * 1024 * 1024) return json({ ok: false, error: 'That PDF is over 10 MB. Send a smaller file or photos of the pages.' }, 400);
      let txt = '';
      try {
        const out = await env.AI.toMarkdown([{ name: name || 'print.pdf', blob: new Blob([buf], { type: 'application/pdf' }) }]);
        const o = Array.isArray(out) ? out[0] : out;
        txt = clip(o && (o.data || o.markdown), 20000);
      } catch {}
      if (!txt || txt.replace(/[#\s|\-]/g, '').length < 20) return json({ ok: false, error: 'I could not read any text in that PDF (it may be a scan). Take photos of the pages and add them instead.' }, 400);
      const r = await db.prepare('INSERT INTO estimate_files (estimate_id, name, mime, data, ai_text) VALUES (?, ?, ?, NULL, ?)').bind(id, name, 'application/pdf', txt).run();
      return json({ ok: true, id: r.meta.last_row_id });
    }
    const data = String(body.data || '');
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data)) return json({ ok: false, error: 'That file is not a photo I can use.' }, 400);
    if (data.length > MAX_IMG) return json({ ok: false, error: 'That photo is too large.' }, 400);
    const r = await db.prepare('INSERT INTO estimate_files (estimate_id, name, mime, data) VALUES (?, ?, ?, ?)').bind(id, name, data.slice(5, data.indexOf(';')), data).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  if (sub === 'files' && sub2 && /^\d+$/.test(sub2) && m === 'DELETE') {
    await db.prepare('DELETE FROM estimate_files WHERE id = ? AND estimate_id = ?').bind(Number(sub2), id).run();
    return json({ ok: true });
  }

  if (sub === 'run' && m === 'POST') {
    if (!env.AI) return json({ ok: false, error: 'The AI is not switched on yet.' }, 503);
    if (!e.description && !(await db.prepare('SELECT id FROM estimate_files WHERE estimate_id = ? LIMIT 1').bind(id).first())) return json({ ok: false, error: 'Add a description, photos or a print first.' }, 400);
    const files = (await db.prepare('SELECT id, name, mime, data, ai_text FROM estimate_files WHERE estimate_id = ? ORDER BY id').bind(id).all()).results;
    let out;
    try { out = await runAI(env, e, files); }
    catch (err) {
      await db.prepare("UPDATE estimates SET ai_error = ?, updated_at = datetime('now') WHERE id = ?").bind('AI did not answer: ' + clip(err && err.message, 200), id).run();
      return json({ ok: false, error: 'The AI could not write this estimate just now. Try again in a minute.' }, 424);
    }
    const resObj = await applyBook(db, out.result);
    if (!resObj.materials.length && !resObj.labor.length) return json({ ok: false, error: 'The AI did not find enough to price. Add more detail to the description and try again.' }, 424);
    await db.prepare("UPDATE estimates SET result = ?, ai_model = ?, ai_error = NULL, trade = COALESCE(trade, ?), status = 'priced', updated_at = datetime('now') WHERE id = ?")
      .bind(JSON.stringify(resObj), out.model, resObj.trade || null, id).run();
    return json({ ok: true, estimate: estOut(await load(id)) });
  }

  if (sub === 'quote' && m === 'POST') {
    const o = estOut(e);
    if (!o.contact_id) return json({ ok: false, error: 'Pick the client for this estimate first.' }, 400);
    if (o.quote_id && ['draft', 'sent', 'approved'].includes(o.quote_status)) return json({ ok: true, id: o.quote_id, existing: true });
    const items = quoteItems(o);
    if (!items.length) return json({ ok: false, error: 'This estimate has nothing priced yet.' }, 400);
    const notes = [o.result.summary, o.result.assumptions.length ? 'Based on: ' + o.result.assumptions.join('; ') : ''].filter(Boolean).join('\n\n').slice(0, 1500);
    const options = [{ name: line(o.title, 60), items }];
    const r = await db.prepare("INSERT INTO quotes (contact_id, job_id, status, options, tax_rate, deposit_pct, notes, valid_until, token, business, created_by) VALUES (?, ?, 'draft', ?, ?, 0, ?, ?, ?, ?, ?)")
      .bind(o.contact_id, o.job_id || null, JSON.stringify(options), o.settings.tax_rate || 0, notes || null, addDays(todayET(), 30), randHex(16), o.business || null, user.id).run();
    const qid = r.meta.last_row_id;
    await db.batch([
      db.prepare('UPDATE quotes SET number = ? WHERE id = ?').bind('Q-' + (1000 + qid), qid),
      db.prepare("UPDATE estimates SET quote_id = ?, status = 'quoted', updated_at = datetime('now') WHERE id = ?").bind(qid, id),
      db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(o.contact_id, o.job_id || null, `Quote Q-${1000 + qid} drafted from AI estimate "${o.title}" (bid $${o.totals.bid}, cost $${o.totals.cost}).`, user.name || user.username)
    ]);
    return json({ ok: true, id: qid });
  }

  return json({ ok: false, error: 'Not found.' }, 404);
}
