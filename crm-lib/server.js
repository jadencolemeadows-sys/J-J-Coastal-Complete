// J&J Coastal Complete: private CRM (leads, customers, jobs and quotes, follow-ups, notes).
// Runs as a Cloudflare Pages Function on /crm/*. Data lives in the D1 database bound as DB.
// Nothing under /crm/ is public: every page and API call needs a signed-in session,
// except the sign-in page, the first-time setup page and the tiny files they load.
import { APP_JS, APP_CSS, LOGIN_JS } from './ui.js';
import { todayET } from './leads.js';
import { ensureAutomations, queueText, queueDayBefore } from './texts.js';
import { IMPORT_BLOB } from './import-intro.js';
import { ask } from './brain.js';

const COOKIE = 'jjcrm';
const SESSION_DAYS = 30;
const PBKDF2_ITER = 100000;

const SEC_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cache-Control': 'no-store, private',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-src https://www.google.com https://maps.google.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const withSec = (headers = {}) => ({ ...SEC_HEADERS, ...headers });
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: withSec({ 'Content-Type': 'application/json', ...extra }) });
const text = (body, type, status = 200) => new Response(body, { status, headers: withSec({ 'Content-Type': type }) });
const redirect = (to) => new Response(null, { status: 302, headers: withSec({ Location: to }) });

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function pbkdf2(password, saltBytes) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: PBKDF2_ITER }, key, 256));
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64(salt), hash: await pbkdf2(password, salt) };
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function getCookie(req, name) {
  const c = req.headers.get('Cookie') || '';
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return '';
}
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/crm; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function currentUser(req, db) {
  const token = getCookie(req, COOKIE);
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await db.prepare("SELECT u.id, u.username, u.name, CASE WHEN u.id = (SELECT MIN(id) FROM users) THEN 'owner' ELSE u.role END AS role, s.token_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > datetime('now')")
    .bind(await sha256(token)).first();
  return row || null;
}
async function newSession(db, userId) {
  const token = randHex(32);
  await db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'))`).bind(await sha256(token), userId).run();
  await db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  return token;
}

const clip = (v, n) => (v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const oneLine = (v, n) => clip(v, n).replace(/[\r\n]+/g, ' ');
const orNull = (v) => (v === '' || v == null ? null : v);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const dateOrNull = (v) => (isDate(v) ? v : null);

const LEAD_STATUSES = ['new', 'contacted', 'quoted', 'won', 'lost', 'outreach', 'prospect'];
const BUSINESSES = ['J&J Coastal', 'J&J Industrial Worx'];
export function bizFor(service) { return /industrial|millwright|welding|fabricat/i.test(service || '') ? 'J&J Industrial Worx' : 'J&J Coastal'; }
const bizParam = (url) => (BUSINESSES.includes(url.searchParams.get('business')) ? url.searchParams.get('business') : null);
const OFF_PIPE = "('won','lost','outreach','prospect')";
const ROLES = ['owner', 'office', 'tech'];
const TECH_OK = ['me', 'logout', 'password', 'dashboard', 'jobs', 'contacts', 'invoices', 'trades'];
const INV_STATUSES = ['draft', 'sent', 'paid', 'void'];
const PAY_METHODS = ['Cash', 'Check', 'Card', 'Zelle', 'ACH / bank', 'Other'];
const JOB_STATUSES = ['quote', 'scheduled', 'in_progress', 'done', 'invoiced', 'paid', 'lost'];

// ---------- page shells ----------
const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap">';
const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="#ffffff"><title>${title}</title>${FONTS}<link rel="stylesheet" href="/crm/app.css"><link rel="manifest" href="/crm/manifest.webmanifest"><link rel="icon" href="/assets/crm/favicon-32.png"><link rel="apple-touch-icon" href="/assets/crm/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black"><meta name="apple-mobile-web-app-title" content="J&amp;J CRM"></head>`;

const LOGIN_HTML = (mode) => `${head(mode === 'setup' ? 'Set up your CRM' : 'Sign in | J&J CRM')}<body class="auth"><main class="authbox">
<div class="brand"><span>J&amp;J</span> CRM</div>
${mode === 'setup' ? `<h1>Set up your sign-in</h1><p class="muted">Enter the setup code you were given, then pick your username and password.</p>
<form id="authform" data-mode="setup" autocomplete="on">
<label>Setup code<input name="code" required autocomplete="one-time-code" autocapitalize="characters" spellcheck="false"></label>
<label>Your name<input name="name" required maxlength="60" autocomplete="name"></label>
<label>Username<input name="username" required maxlength="40" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
<label>Password (10 characters or more)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
<button type="submit" class="btn solid wide">Create my sign-in</button></form>`
  : `<h1>Sign in</h1>
<form id="authform" data-mode="login" autocomplete="on">
<label>Username<input name="username" required maxlength="40" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
<label>Password<input name="password" type="password" required autocomplete="current-password"></label>
<button type="submit" class="btn solid wide">Sign in</button></form>
<p class="muted small"><a href="/crm/setup">First time? Use your setup code</a></p>`}
<p id="authmsg" class="msg" hidden></p></main><script src="/crm/login.js"></script></body></html>`;

const NAV = '<a href="#/" data-tab="home">Home</a><a href="#/pipeline" data-tab="pipeline">Pipeline</a><a href="#/calls" data-tab="calls">Call list</a><a href="#/calendar" data-tab="calendar">Calendar</a><a href="#/leads" data-tab="leads">Leads</a><a href="#/customers" data-tab="customers">Customers</a><a href="#/jobs" data-tab="jobs">Jobs</a><a href="#/invoices" data-tab="invoices">Invoices</a><a href="#/emails" data-tab="emails">Emails</a><a href="#/brain" data-tab="brain">Jarvis</a><a href="#/settings" data-tab="settings">Settings</a><a href="#/new" class="side-add">+ Add</a>';
const APP_HTML = `${head('J&J CRM')}<body><div id="app">
<header class="top"><button class="menubtn" id="menubtn" aria-label="Open menu" aria-expanded="false"><span></span><span></span><span></span></button><a href="#/" class="brand"><span>J&amp;J</span> CRM</a><a href="#/new" class="btn add">+ Add</a></header>
<aside class="side" id="side"><a href="#/" class="brand"><span>J&amp;J</span> CRM</a><select id="bizswitch" class="bizswitch" aria-label="Business"><option value="">All businesses</option><option>J&amp;J Coastal</option><option>J&amp;J Industrial Worx</option></select><nav class="sidenav">${NAV}</nav></aside>
<div class="scrim" id="scrim"></div>
<main id="view"><p class="muted pad">Loading...</p></main><button class="brainfab" id="brainfab" aria-label="Ask Jarvis">Ask Jarvis</button></div>
<script src="/crm/app.js"></script></body></html>`;

const MANIFEST = JSON.stringify({
  name: 'J&J CRM', short_name: 'J&J CRM', description: 'Private CRM for J&J Coastal Complete: leads, customers, jobs and follow-ups.', id: '/crm/', start_url: '/crm/', scope: '/crm/', display: 'standalone', orientation: 'any',
  background_color: '#ffffff', theme_color: '#5B6066',
  icons: [
    { src: '/assets/crm/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/assets/crm/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/assets/crm/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});

// ---------- sign-in and setup ----------
async function tooManyAttempts(db, ip) {
  const r = await db.prepare("SELECT (SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND at > datetime('now','-15 minutes')) AS mine, (SELECT COUNT(*) FROM login_attempts WHERE at > datetime('now','-15 minutes')) AS everyone").bind(ip).first();
  return r.mine >= 8 || r.everyone >= 60;
}
async function noteFailure(db, ip) {
  await db.prepare('INSERT INTO login_attempts (ip) VALUES (?)').bind(ip).run();
  await db.prepare("DELETE FROM login_attempts WHERE at < datetime('now','-1 day')").run();
}

async function handleLogin(req, db) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  if (await tooManyAttempts(db, ip)) return json({ ok: false, error: 'Too many tries. Wait 15 minutes, then try again.' }, 429);
  const d = await req.json().catch(() => ({}));
  const username = oneLine(d.username, 40), password = String(d.password || '').slice(0, 200);
  const u = username && await db.prepare('SELECT id, pass_hash, salt FROM users WHERE username = ?').bind(username).first();
  const check = await pbkdf2(password || 'x', u ? unb64(u.salt) : new Uint8Array(16));
  if (!u || !safeEqual(check, u.pass_hash)) {
    await noteFailure(db, ip);
    return json({ ok: false, error: 'That username and password do not match.' }, 401);
  }
  const token = await newSession(db, u.id);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}

async function handleSetup(req, db) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  if (await tooManyAttempts(db, ip)) return json({ ok: false, error: 'Too many tries. Wait 15 minutes, then try again.' }, 429);
  const d = await req.json().catch(() => ({}));
  const code = oneLine(d.code, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const name = oneLine(d.name, 60), username = oneLine(d.username, 40), password = String(d.password || '');
  const row = code && await db.prepare("SELECT code_hash FROM setup_codes WHERE code_hash = ? AND expires_at > datetime('now')").bind(await sha256(code)).first();
  if (!row) { await noteFailure(db, ip); return json({ ok: false, error: 'That setup code is not valid or has expired.' }, 401); }
  if (!name || !/^[A-Za-z0-9._@-]{3,40}$/.test(username)) return json({ ok: false, error: 'Pick a username of 3 to 40 letters or numbers.' }, 400);
  if (password.length < 10 || password.length > 200) return json({ ok: false, error: 'Use a password of 10 characters or more.' }, 400);
  if (await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first()) return json({ ok: false, error: 'That username is taken. Pick another.' }, 400);
  const { salt, hash } = await hashPassword(password);
  const r = await db.prepare("INSERT INTO users (username, name, pass_hash, salt, role) VALUES (?, ?, ?, ?, 'owner')").bind(username, name, hash, salt).run();
  await db.prepare('DELETE FROM setup_codes WHERE code_hash = ?').bind(row.code_hash).run();
  const token = await newSession(db, r.meta.last_row_id);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}

// ---------- data API (signed in only) ----------
const CONTACT_COLS = 'id, kind, status, won_at, name, company, phone, email, address, service, business, source, urgent, follow_up, details, created_at, updated_at';
const JOB_COLS = 'j.id, j.contact_id, j.title, j.service, j.status, j.amount, j.scheduled_for, j.start_time, j.hours, j.location, j.business, j.follow_up, j.details, j.assigned_to, (SELECT name FROM users WHERE id = j.assigned_to) AS assigned_name, j.created_at, j.updated_at, c.name AS contact_name, c.company AS contact_company, c.phone AS contact_phone, c.email AS contact_email, c.address AS contact_address';

function contactFields(d, partial) {
  const out = {};
  const set = (k, v) => { if (!partial || k in d) out[k] = v; };
  set('name', oneLine(d.name, 120));
  set('company', orNull(oneLine(d.company, 120)));
  set('phone', orNull(oneLine(d.phone, 40)));
  set('email', orNull(oneLine(d.email, 160)));
  set('address', orNull(oneLine(d.address, 240)));
  set('service', orNull(oneLine(d.service, 60)));
  set('source', orNull(oneLine(d.source, 60)));
  if (!partial || 'business' in d || 'service' in d) out.business = BUSINESSES.includes(d.business) ? d.business : bizFor(d.service);
  set('details', orNull(clip(d.details, 2000)));
  set('follow_up', dateOrNull(d.follow_up));
  set('urgent', d.urgent ? 1 : 0);
  if (!partial || 'kind' in d) out.kind = d.kind === 'customer' ? 'customer' : 'lead';
  if (!partial || 'status' in d) out.status = LEAD_STATUSES.includes(d.status) ? d.status : 'new';
  return out;
}
function jobFields(d, partial) {
  const out = {};
  const set = (k, v) => { if (!partial || k in d) out[k] = v; };
  set('title', oneLine(d.title, 160));
  set('service', orNull(oneLine(d.service, 60)));
  if (!partial || 'status' in d) out.status = JOB_STATUSES.includes(d.status) ? d.status : 'quote';
  if (!partial || 'amount' in d) { const n = parseFloat(String(d.amount ?? '').replace(/[$,\s]/g, '')); out.amount = Number.isFinite(n) ? Math.round(n * 100) / 100 : null; }
  set('scheduled_for', dateOrNull(d.scheduled_for));
  set('start_time', /^([01]\d|2[0-3]):[0-5]\d$/.test(d.start_time) ? d.start_time : null);
  if (!partial || 'hours' in d) { const h = parseFloat(String(d.hours ?? '')); out.hours = Number.isFinite(h) && h > 0 && h < 1000 ? Math.round(h * 100) / 100 : null; }
  set('location', orNull(oneLine(d.location, 240)));
  if (!partial || 'business' in d || 'service' in d) out.business = BUSINESSES.includes(d.business) ? d.business : bizFor(d.service);
  set('follow_up', dateOrNull(d.follow_up));
  set('details', orNull(clip(d.details, 4000)));
  return out;
}
async function update(db, table, id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  await db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).bind(...keys.map((k) => fields[k]), id).run();
}
async function insert(db, table, fields) {
  const keys = Object.keys(fields);
  const r = await db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).bind(...keys.map((k) => fields[k])).run();
  return r.meta.last_row_id;
}
const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function api(req, db, user, parts, url, env) {
  const m = req.method;
  const [res, idStr, sub] = parts;
  const id = idStr && /^\d+$/.test(idStr) ? Number(idStr) : null;
  const body = m === 'POST' || m === 'PUT' ? await req.json().catch(() => ({})) : null;

  const role = ROLES.includes(user.role) ? user.role : 'tech';
  const isTech = role === 'tech', isOwner = role === 'owner';
  const deny = () => json({ ok: false, error: 'Your login cannot open this. Ask Jaden.' }, 403);
  if (isTech && !TECH_OK.includes(res)) return deny();
  const techJob = async (jid) => !!(await db.prepare('SELECT id FROM jobs WHERE id = ? AND assigned_to = ?').bind(jid, user.id).first());
  const techContact = async (cid) => !!(await db.prepare('SELECT id FROM jobs WHERE contact_id = ? AND assigned_to = ?').bind(cid, user.id).first());

  if (res === 'me' && m === 'GET') return json({ ok: true, user: { id: user.id, username: user.username, name: user.name, role } });

  if (res === 'logout' && m === 'POST') {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.token_hash).run();
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (res === 'dashboard' && m === 'GET' && isTech) {
    const rows = await db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.assigned_to = ? AND j.status NOT IN ('paid','lost') ORDER BY CASE WHEN j.scheduled_for IS NULL THEN 1 ELSE 0 END, j.scheduled_for, j.start_time`).bind(user.id).all();
    return json({ ok: true, tech: true, jobs: rows.results });
  }
  if (res === 'dashboard' && m === 'GET') {
    const today = isDate(url.searchParams.get('today')) ? url.searchParams.get('today') : todayET();
    await queueDayBefore(db, today).catch(() => {});
    const biz = bizParam(url);
    const [fc, fj, nl, up, money, counts] = await db.batch([
      db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE (?2 IS NULL OR business = ?2) AND follow_up IS NOT NULL AND follow_up <= ?1 AND NOT (kind = 'lead' AND status IN ${OFF_PIPE}) ORDER BY follow_up, urgent DESC LIMIT 100`).bind(today, biz),
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE (?2 IS NULL OR j.business = ?2) AND j.follow_up IS NOT NULL AND j.follow_up <= ?1 AND j.status NOT IN ('paid','lost') ORDER BY j.follow_up LIMIT 100`).bind(today, biz),
      db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE (?1 IS NULL OR business = ?1) AND kind = 'lead' AND status = 'new' ORDER BY urgent DESC, id DESC LIMIT 50`).bind(biz),
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE (?2 IS NULL OR j.business = ?2) AND j.scheduled_for >= ?1 AND j.status IN ('scheduled','in_progress','quote') ORDER BY j.scheduled_for, j.start_time LIMIT 50`).bind(today, biz),
      db.prepare("SELECT COALESCE(SUM(CASE WHEN status = 'quote' THEN amount END),0) AS quoted, COUNT(CASE WHEN status = 'quote' THEN 1 END) AS quotes, COALESCE(SUM(CASE WHEN status IN ('done','invoiced') THEN amount END),0) AS owed, COUNT(CASE WHEN status IN ('done','invoiced') THEN 1 END) AS owed_jobs, COALESCE(SUM(CASE WHEN status = 'paid' AND substr(updated_at,1,7) = substr(?1,1,7) THEN amount END),0) AS paid_month FROM jobs WHERE (?2 IS NULL OR business = ?2)").bind(today, biz),
      db.prepare(`SELECT COUNT(CASE WHEN kind='lead' AND status NOT IN ${OFF_PIPE} THEN 1 END) AS open_leads, COUNT(CASE WHEN status='outreach' THEN 1 END) AS outreach, COUNT(CASE WHEN kind='customer' THEN 1 END) AS customers FROM contacts WHERE (?1 IS NULL OR business = ?1)`).bind(biz),
    ]);
    const texts = await db.prepare("SELECT t.id, t.contact_id, t.job_id, t.phone, t.body, t.due_date, t.automation_key, a.name AS automation, c.name AS contact_name FROM text_queue t JOIN contacts c ON c.id = t.contact_id LEFT JOIN automations a ON a.key = t.automation_key WHERE t.status = 'pending' AND t.due_date <= ? ORDER BY t.id LIMIT 50").bind(today).all();
    return json({ ok: true, today, texts: texts.results, follow_contacts: fc.results, follow_jobs: fj.results, new_leads: nl.results, upcoming: up.results, money: money.results[0], counts: counts.results[0] });
  }

  if (res === 'settings') {
    if (isTech) return deny();
    if (m === 'GET') {
      const r = await db.prepare("SELECT value FROM settings WHERE key = 'pay_instructions'").first();
      return json({ ok: true, pay_instructions: r ? r.value : '' });
    }
    if (m === 'PUT') {
      await db.prepare("INSERT INTO settings (key, value) VALUES ('pay_instructions', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(clip(body.pay_instructions, 1000)).run();
      return json({ ok: true });
    }
  }

  if (res === 'invoices') {
    const today = todayET();
    if (!id && m === 'GET') {
      const st = url.searchParams.get('status') || 'open';
      const where = [], args = [];
      if (st === 'open') where.push("i.status IN ('draft','sent')");
      else if (st === 'overdue') { where.push("i.status = 'sent' AND i.due_date < ?"); args.push(today); }
      else if (INV_STATUSES.includes(st)) { where.push('i.status = ?'); args.push(st); }
      const biz = bizParam(url);
      if (biz) { where.push('i.business = ?'); args.push(biz); }
      if (isTech) { where.push('(i.created_by = ? OR i.job_id IN (SELECT id FROM jobs WHERE assigned_to = ?))'); args.push(user.id, user.id); }
      const rows = await db.prepare(`SELECT ${INV_COLS} FROM invoices i JOIN contacts c ON c.id = i.contact_id LEFT JOIN jobs j ON j.id = i.job_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.id DESC LIMIT 300`).bind(...args).all();
      let sum = null;
      if (!isTech) sum = await db.prepare("SELECT COALESCE(SUM(CASE WHEN status = 'sent' THEN total END),0) AS owed, COUNT(CASE WHEN status = 'sent' THEN 1 END) AS owed_n, COALESCE(SUM(CASE WHEN status = 'sent' AND due_date < ?1 THEN total END),0) AS overdue, COUNT(CASE WHEN status = 'sent' AND due_date < ?1 THEN 1 END) AS overdue_n, COALESCE(SUM(CASE WHEN status = 'paid' AND substr(paid_at,1,7) = substr(?1,1,7) THEN total END),0) AS paid_month, COUNT(CASE WHEN status = 'draft' THEN 1 END) AS drafts FROM invoices WHERE (?2 IS NULL OR business = ?2)").bind(today, biz).first();
      return json({ ok: true, invoices: rows.results, summary: sum });
    }
    if (!id && m === 'POST') {
      const jid = /^\d+$/.test(String(body.job_id || '')) ? Number(body.job_id) : null;
      let cid = /^\d+$/.test(String(body.contact_id || '')) ? Number(body.contact_id) : null, job = null;
      if (jid) {
        job = await db.prepare('SELECT id, contact_id, title, details, amount, business FROM jobs WHERE id = ?').bind(jid).first();
        if (!job) return json({ ok: false, error: 'That job was not found.' }, 404);
        if (isTech && !(await techJob(jid))) return deny();
        cid = job.contact_id;
      } else if (isTech) return deny();
      const c = cid && await db.prepare('SELECT id, business FROM contacts WHERE id = ?').bind(cid).first();
      if (!c) return json({ ok: false, error: 'Pick who the invoice is for.' }, 400);
      let items = invItems(body.items);
      if (!items.length && job) items = [{ desc: oneLine(job.title + (job.details ? ': ' + job.details : ''), 300), qty: 1, price: Number(job.amount) || 0 }];
      if (!items.length) items = [{ desc: 'Service', qty: 1, price: 0 }];
      const rate = taxRate(body.tax_rate);
      const t = invTotals(items, rate);
      const days = Number.isFinite(+body.due_days) && +body.due_days >= 0 && +body.due_days <= 120 ? Math.round(+body.due_days) : 7;
      const due = isDate(body.due_date) ? body.due_date : addDays(today, days);
      const r = await db.prepare('INSERT INTO invoices (contact_id, job_id, status, items, subtotal, tax_rate, tax, total, due_date, notes, token, business, created_by) VALUES (?, ?, \'draft\', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(cid, jid, JSON.stringify(items), t.subtotal, rate, t.tax, t.total, due, orNull(clip(body.notes, 1000)), randHex(16), (job && job.business) || c.business || null, user.id).run();
      const nid = r.meta.last_row_id;
      await db.prepare('UPDATE invoices SET number = ? WHERE id = ?').bind('JJ-' + (1000 + nid), nid).run();
      return json({ ok: true, id: nid });
    }
    if (id) {
      const inv = await db.prepare(`SELECT ${INV_COLS} FROM invoices i JOIN contacts c ON c.id = i.contact_id LEFT JOIN jobs j ON j.id = i.job_id WHERE i.id = ?`).bind(id).first();
      if (!inv) return json({ ok: false, error: 'Not found' }, 404);
      if (isTech) {
        const mine = inv.created_by === user.id || (inv.job_id && (await techJob(inv.job_id)));
        if (!mine) return deny();
        if (m !== 'GET' && !(m === 'PUT' && inv.status === 'draft' && inv.created_by === user.id)) return deny();
      }
      if (!sub && m === 'GET') {
        const p = await db.prepare("SELECT value FROM settings WHERE key = 'pay_instructions'").first();
        return json({ ok: true, invoice: inv, pay_instructions: p ? p.value : '', pay_methods: PAY_METHODS });
      }
      if (!sub && m === 'PUT') {
        if (inv.status === 'paid' || inv.status === 'void') return json({ ok: false, error: 'This invoice is closed. Void it and make a new one to change it.' }, 400);
        const f = {};
        if (inv.status === 'draft' && 'items' in body) {
          const items = invItems(body.items);
          if (!items.length) return json({ ok: false, error: 'Add at least one line.' }, 400);
          const rate = 'tax_rate' in body ? taxRate(body.tax_rate) : inv.tax_rate;
          Object.assign(f, { items: JSON.stringify(items), tax_rate: rate }, invTotals(items, rate));
        }
        if ('due_date' in body) f.due_date = dateOrNull(body.due_date);
        if ('notes' in body) f.notes = orNull(clip(body.notes, 1000));
        if ('pay_link' in body) {
          const pl = oneLine(body.pay_link, 500);
          if (pl && !/^https:\/\/[^\s<>"']+$/.test(pl)) return json({ ok: false, error: 'The pay link has to start with https://' }, 400);
          f.pay_link = orNull(pl);
        }
        await update(db, 'invoices', id, f);
        return json({ ok: true });
      }
      if (sub === 'send' && m === 'POST') {
        if (inv.status === 'paid' || inv.status === 'void') return json({ ok: false, error: 'This invoice is closed.' }, 400);
        const via = body.via === 'text' ? 'text' : body.via === 'link' ? 'link' : 'email';
        if (via === 'email' && !inv.contact_email) return json({ ok: false, error: 'This customer has no email. Add one, or send it by text.' }, 400);
        if (via === 'text' && !inv.contact_phone) return json({ ok: false, error: 'This customer has no phone number. Add one, or send it by email.' }, 400);
        if (!(inv.total > 0)) return json({ ok: false, error: 'The total is $0. Add a price first.' }, 400);
        const stmts = [
          db.prepare("UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, datetime('now')), updated_at = datetime('now') WHERE id = ?").bind(id),
          db.prepare('INSERT INTO notes (contact_id, job_id, body, author, kind) VALUES (?, ?, ?, ?, ?)').bind(inv.contact_id, inv.job_id, `Invoice ${inv.number} sent by ${via === 'link' ? 'link' : via} (${money2(inv.total)}, due ${inv.due_date || 'on receipt'}).`, user.name || user.username, via === 'text' ? 'text_out' : via === 'email' ? 'email_draft' : null),
        ];
        if (inv.job_id) {
          stmts.push(db.prepare("UPDATE jobs SET status = 'invoiced', updated_at = datetime('now') WHERE id = ? AND status IN ('quote','scheduled','in_progress','done')").bind(inv.job_id));
          stmts.push(db.prepare("UPDATE contacts SET kind = 'customer', status = 'won', won_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND kind = 'lead'").bind(inv.contact_id));
        }
        await db.batch(stmts);
        return json({ ok: true });
      }
      if (sub === 'paid' && m === 'POST') {
        if (inv.status === 'void') return json({ ok: false, error: 'This invoice was voided.' }, 400);
        const meth = PAY_METHODS.includes(body.method) ? body.method : 'Other';
        await db.batch([
          db.prepare("UPDATE invoices SET status = 'paid', paid_at = datetime('now'), paid_method = ?, sent_at = COALESCE(sent_at, datetime('now')), updated_at = datetime('now') WHERE id = ?").bind(meth, id),
          db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(inv.contact_id, inv.job_id, `Invoice ${inv.number} paid by ${meth} (${money2(inv.total)}).`, user.name || user.username),
        ]);
        if (inv.job_id) await db.prepare("UPDATE jobs SET status = 'paid', updated_at = datetime('now') WHERE id = ? AND NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = ? AND status IN ('draft','sent'))").bind(inv.job_id, inv.job_id).run();
        return json({ ok: true });
      }
      if (sub === 'void' && m === 'POST') {
        if (inv.status === 'paid') return json({ ok: false, error: 'This invoice is already paid.' }, 400);
        await db.prepare("UPDATE invoices SET status = 'void', updated_at = datetime('now') WHERE id = ?").bind(id).run();
        return json({ ok: true });
      }
      if (!sub && m === 'DELETE') {
        if (inv.status !== 'draft') return json({ ok: false, error: 'Only drafts can be deleted. Void a sent invoice instead.' }, 400);
        await db.prepare('DELETE FROM invoices WHERE id = ?').bind(id).run();
        return json({ ok: true });
      }
    }
  }

  if (res === 'pipeline' && m === 'GET') {
    const biz = bizParam(url);
    const rows = await db.prepare(`SELECT ${CONTACT_COLS},
        (SELECT MAX(created_at) FROM notes n WHERE n.contact_id = contacts.id) AS last_touch,
        (SELECT SUM(amount) FROM jobs j WHERE j.contact_id = contacts.id AND j.status = 'quote') AS quoted_amount
      FROM contacts WHERE (?1 IS NULL OR business = ?1) AND ((status IN ('new','contacted','quoted') AND kind = 'lead') OR (status = 'won' AND won_at >= datetime('now','-30 days')) OR (status = 'lost' AND kind = 'lead' AND updated_at >= datetime('now','-30 days')))
      ORDER BY urgent DESC, CASE WHEN follow_up IS NULL THEN 1 ELSE 0 END, follow_up, updated_at DESC LIMIT 600`).bind(biz).all();
    return json({ ok: true, contacts: rows.results });
  }

  if (res === 'calls' && m === 'GET') {
    const biz = bizParam(url);
    const today = isDate(url.searchParams.get('today')) ? url.searchParams.get('today') : todayET();
    const list = ['today', 'pipeline', 'prospects', 'customers'].includes(url.searchParams.get('list')) ? url.searchParams.get('list') : 'today';
    const cond = {
      today: `((follow_up IS NOT NULL AND follow_up <= ?2 AND status NOT IN ('outreach','lost')) OR (kind = 'lead' AND status = 'new' AND follow_up IS NULL))`,
      pipeline: `kind = 'lead' AND status IN ('new','contacted','quoted')`,
      prospects: `status = 'prospect'`,
      customers: `kind = 'customer'`,
    }[list];
    const rows = await db.prepare(`SELECT ${CONTACT_COLS},
        (SELECT MAX(created_at) FROM notes n WHERE n.contact_id = contacts.id AND n.kind = 'call_out') AS last_call
      FROM contacts WHERE (?1 IS NULL OR business = ?1) AND phone IS NOT NULL AND phone <> '' AND ${cond} AND (?2 IS NOT NULL)
      ORDER BY urgent DESC, CASE WHEN last_call IS NULL THEN 0 ELSE 1 END, last_call, CASE WHEN follow_up IS NULL THEN 1 ELSE 0 END, follow_up, id LIMIT 300`).bind(biz, today).all();
    return json({ ok: true, list, contacts: rows.results });
  }

  if (res === 'calendar' && m === 'GET') {
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!isDate(from) || !isDate(to)) return json({ ok: false, error: 'Bad request' }, 400);
    const biz = bizParam(url);
    const [jobs, fus] = await db.batch([
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for BETWEEN ?1 AND ?2 AND j.status <> 'lost' AND (?3 IS NULL OR j.business = ?3) ORDER BY j.scheduled_for, j.start_time`).bind(from, to, biz),
      db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE follow_up BETWEEN ?1 AND ?2 AND status NOT IN ('outreach','lost') AND (?3 IS NULL OR business = ?3) ORDER BY follow_up`).bind(from, to, biz),
    ]);
    return json({ ok: true, jobs: jobs.results, follow_ups: fus.results });
  }

  if (res === 'contacts' && idStr === 'import' && m === 'POST') {
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 2000) : [];
    if (!rows.length) return json({ ok: false, error: 'No rows to add.' }, 400);
    const status = body.status === 'prospect' ? 'prospect' : 'new';
    const source = oneLine(body.source, 60) || 'Upload';
    const forcedBiz = BUSINESSES.includes(body.business) ? body.business : null;
    const existing = await db.prepare('SELECT phone, email FROM contacts').all();
    const phones = new Set(), emails = new Set();
    const p10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
    for (const r of existing.results) { if (p10(r.phone).length === 10) phones.add(p10(r.phone)); if (r.email) emails.add(String(r.email).toLowerCase()); }
    let added = 0, dupes = 0, blank = 0;
    const stmts = [];
    for (const r of rows) {
      if (!r || typeof r !== 'object') { blank++; continue; }
      const f = contactFields({ ...r, kind: 'lead', status, source, business: forcedBiz || r.business, follow_up: null, urgent: 0 }, false);
      if (!f.name) f.name = f.company || f.email || f.phone || '';
      if (!f.name) { blank++; continue; }
      const ph = p10(f.phone), em = (f.email || '').toLowerCase();
      if ((ph.length === 10 && phones.has(ph)) || (em && emails.has(em))) { dupes++; continue; }
      if (ph.length === 10) phones.add(ph); if (em) emails.add(em);
      const keys = Object.keys(f);
      stmts.push(db.prepare(`INSERT INTO contacts (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).bind(...keys.map((k) => f[k])));
      added++;
    }
    for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
    return json({ ok: true, added, dupes, blank });
  }

  if (res === 'emails' && m === 'GET') {
    const f = url.searchParams.get('filter') || 'all';
    const q = oneLine(url.searchParams.get('q'), 80);
    const rows = await db.prepare(`SELECT c.id, c.name, c.email, c.phone, c.status, c.kind, c.details, c.follow_up,
      (SELECT MAX(created_at) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_out') AS sent_at,
      (SELECT substr(body, instr(body, 'Subject: ') + 9, instr(substr(body, instr(body, 'Subject: ') + 9), char(10)) - 1) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_out' ORDER BY n.id LIMIT 1) AS subject,
      (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'email_in') AS replies,
      (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'auto_reply') AS autos,
      (SELECT COUNT(*) FROM notes n WHERE n.contact_id = c.id AND n.kind = 'bounce') AS bounces,
      (SELECT MAX(created_at) FROM notes n WHERE n.contact_id = c.id AND n.kind IN ('email_in','auto_reply','bounce')) AS last_in
      FROM contacts c WHERE c.source = 'Intro email' ${q ? 'AND (c.name LIKE ?1 OR c.email LIKE ?1 OR c.details LIKE ?1)' : ''} ORDER BY COALESCE(last_in, sent_at) DESC, c.name`).bind(...(q ? [`%${q.replace(/[%_]/g, '')}%`] : [])).all();
    let list = rows.results.map((r) => ({ ...r, state: r.replies ? 'replied' : r.bounces ? 'bounced' : r.autos ? 'auto' : r.sent_at ? 'sent' : 'not_sent' }));
    const counts = list.reduce((a, r) => { a[r.state] = (a[r.state] || 0) + 1; return a; }, { all: list.length });
    if (f !== 'all') list = list.filter((r) => r.state === f);
    return json({ ok: true, emails: list, counts });
  }

  if (res === 'trades' && m === 'GET') {
    const rows = await db.prepare("SELECT service FROM contacts WHERE service IS NOT NULL UNION SELECT service FROM jobs WHERE service IS NOT NULL").all();
    return json({ ok: true, trades: rows.results.map((r) => r.service) });
  }

  if (res === 'clients' && m === 'GET') {
    const rows = await db.prepare("SELECT id, name, company, address FROM contacts ORDER BY kind = 'customer' DESC, name COLLATE NOCASE LIMIT 2000").all();
    return json({ ok: true, clients: rows.results });
  }

  if (res === 'contacts' && isTech) {
    if (!id || !(await techContact(id))) return deny();
    if (!sub && m === 'GET') {
      const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(id).first();
      const [jobs, notes] = await db.batch([
        db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.contact_id = ? AND j.assigned_to = ? ORDER BY j.id DESC`).bind(id, user.id),
        db.prepare('SELECT n.id, n.job_id, n.kind, n.body, n.author, n.created_at, j.title AS job_title FROM notes n LEFT JOIN jobs j ON j.id = n.job_id WHERE n.contact_id = ? AND n.job_id IN (SELECT id FROM jobs WHERE assigned_to = ?) ORDER BY n.id DESC LIMIT 100').bind(id, user.id),
      ]);
      return json({ ok: true, contact: c, jobs: jobs.results, notes: notes.results, limited: true });
    }
    if (sub !== 'notes' || m !== 'POST') return deny();
  }
  if (res === 'contacts') {
    if (!id && m === 'GET') {
      const kind = url.searchParams.get('kind') === 'customer' ? 'customer' : url.searchParams.get('kind') === 'lead' ? 'lead' : null;
      const status = LEAD_STATUSES.includes(url.searchParams.get('status')) ? url.searchParams.get('status') : null;
      const q = oneLine(url.searchParams.get('q'), 80);
      const where = [], args = [];
      if (kind) { where.push('kind = ?'); args.push(kind); }
      const svc = oneLine(url.searchParams.get('service'), 60);
      if (svc) { where.push('service = ?'); args.push(svc); }
      const biz = bizParam(url);
      if (biz) { where.push('business = ?'); args.push(biz); }
      if (status) { where.push('status = ?'); args.push(status); }
      else if (kind === 'lead' && url.searchParams.get('status') !== 'all') where.push(`status NOT IN ${OFF_PIPE}`);
      if (q) {
        const like = `%${q.replace(/[%_]/g, '')}%`, dq = q.replace(/\D/g, '');
        where.push("(name LIKE ? OR company LIKE ? OR phone LIKE ? OR email LIKE ? OR address LIKE ? OR details LIKE ?" + (dq.length >= 3 ? " OR replace(replace(replace(replace(replace(phone,'(',''),')',''),'-',''),' ',''),'.','') LIKE ?" : '') + ')');
        args.push(like, like, like, like, like, like);
        if (dq.length >= 3) args.push(`%${dq}%`);
      }
      const rows = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY urgent DESC, CASE WHEN follow_up IS NULL THEN 1 ELSE 0 END, follow_up, id DESC LIMIT 500`).bind(...args).all();
      return json({ ok: true, contacts: rows.results });
    }
    if (!id && m === 'POST') {
      const f = contactFields(body, false);
      if (!f.name) return json({ ok: false, error: 'Add a name.' }, 400);
      const newId = await insert(db, 'contacts', f);
      const note = clip(body.note, 4000);
      if (note) await db.prepare('INSERT INTO notes (contact_id, body, author) VALUES (?, ?, ?)').bind(newId, note, user.name || user.username).run();
      return json({ ok: true, id: newId });
    }
    if (id && !sub && m === 'GET') {
      const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(id).first();
      if (!c) return json({ ok: false, error: 'Not found' }, 404);
      const [jobs, notes] = await db.batch([
        db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.contact_id = ? ORDER BY j.id DESC`).bind(id),
        db.prepare('SELECT n.id, n.job_id, n.kind, n.body, n.author, n.created_at, j.title AS job_title FROM notes n LEFT JOIN jobs j ON j.id = n.job_id WHERE n.contact_id = ? ORDER BY n.id DESC LIMIT 300').bind(id),
      ]);
      return json({ ok: true, contact: c, jobs: jobs.results, notes: notes.results });
    }
    if (id && !sub && m === 'PUT') {
      const f = contactFields(body, true);
      if ('name' in f && !f.name) return json({ ok: false, error: 'Add a name.' }, 400);
      if (f.status === 'won' && !('kind' in f)) f.kind = 'customer';
      if (f.status === 'won') {
        const was = await db.prepare('SELECT kind, status FROM contacts WHERE id = ?').bind(id).first();
        if (was && (was.kind === 'lead' || was.status !== 'won')) f.won_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
      }
      await update(db, 'contacts', id, f);
      return json({ ok: true });
    }
    if (id && !sub && m === 'DELETE') {
      await db.batch([
        db.prepare('DELETE FROM notes WHERE contact_id = ?').bind(id),
        db.prepare('DELETE FROM jobs WHERE contact_id = ?').bind(id),
        db.prepare('DELETE FROM contacts WHERE id = ?').bind(id),
      ]);
      return json({ ok: true });
    }
    if (id && sub === 'notes' && m === 'POST') {
      const b = clip(body.body, 4000);
      if (!b) return json({ ok: false, error: 'Write a note first.' }, 400);
      const jobId = /^\d+$/.test(String(body.job_id || '')) ? Number(body.job_id) : null;
      await db.batch([
        db.prepare('INSERT INTO notes (contact_id, job_id, body, author, kind) VALUES (?, ?, ?, ?, ?)').bind(id, jobId, b, user.name || user.username, ['call_out', 'email_draft', 'text_out'].includes(body.kind) ? body.kind : null),
        db.prepare("UPDATE contacts SET updated_at = datetime('now') WHERE id = ?").bind(id),
      ]);
      return json({ ok: true });
    }
  }

  if (res === 'notes' && id && m === 'DELETE') {
    await db.prepare('DELETE FROM notes WHERE id = ?').bind(id).run();
    return json({ ok: true });
  }

  if (res === 'jobs' && isTech) {
    if (m === 'POST' && !id) return deny();
    if (id && !(await techJob(id))) return deny();
    if (m === 'DELETE') return deny();
    if (id && m === 'PUT') {
      if (!['scheduled', 'in_progress', 'done'].includes(body.status)) return json({ ok: false, error: 'You can mark the job started or done. Ask the office for other changes.' }, 400);
      const cur = await db.prepare('SELECT status FROM jobs WHERE id = ?').bind(id).first();
      if (cur && ['invoiced', 'paid', 'lost'].includes(cur.status)) return json({ ok: false, error: 'This job is already billed. Ask the office to change it.' }, 400);
      Object.keys(body).forEach((k) => { if (k !== 'status') delete body[k]; });
    }
  }
  if (res === 'jobs' && (m === 'POST' || m === 'PUT') && body && 'assigned_to' in body) {
    const aid = /^\d+$/.test(String(body.assigned_to || '')) ? Number(body.assigned_to) : null;
    body.__assign = aid && (await db.prepare('SELECT id FROM users WHERE id = ?').bind(aid).first()) ? aid : null;
  }
  if (res === 'jobs') {
    if (!id && m === 'GET') {
      const st = url.searchParams.get('status');
      let where = isTech ? 'WHERE j.assigned_to = ?' : '', args = isTech ? [user.id] : [];
      const andW = (w) => { where = (where ? where + ' AND ' : 'WHERE ') + w; };
      if (JOB_STATUSES.includes(st)) { andW('j.status = ?'); args.push(st); }
      else if (st === 'open') andW("j.status IN ('quote','scheduled','in_progress')");
      else if (st === 'owed') andW("j.status IN ('done','invoiced')");
      else if (st === 'schedule') { const t = isDate(url.searchParams.get('today')) ? url.searchParams.get('today') : todayET(); andW("j.scheduled_for >= ? AND j.status NOT IN ('lost','paid')"); args.push(t); }
      const svc = oneLine(url.searchParams.get('service'), 60);
      if (svc) { where = (where ? where + ' AND' : 'WHERE') + ' j.service = ?'; args.push(svc); }
      const biz = bizParam(url);
      if (biz) { where = (where ? where + ' AND' : 'WHERE') + ' j.business = ?'; args.push(biz); }
      const rows = await db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id ${where} ORDER BY CASE WHEN j.scheduled_for IS NULL THEN 1 ELSE 0 END, j.scheduled_for, j.start_time, j.id DESC LIMIT 500`).bind(...args).all();
      return json({ ok: true, jobs: rows.results });
    }
    if (!id && m === 'POST') {
      const cid = /^\d+$/.test(String(body.contact_id || '')) ? Number(body.contact_id) : null;
      if (!cid || !(await db.prepare('SELECT id FROM contacts WHERE id = ?').bind(cid).first())) return json({ ok: false, error: 'Pick who the job is for.' }, 400);
      const f = jobFields(body, false);
      if (!f.title) return json({ ok: false, error: 'Give the job a short title.' }, 400);
      f.contact_id = cid;
      if ('__assign' in body) f.assigned_to = body.__assign;
      if (!BUSINESSES.includes(body.business) && !body.service) { const cb = await db.prepare('SELECT business FROM contacts WHERE id = ?').bind(cid).first(); if (cb && cb.business) f.business = cb.business; }
      const newId = await insert(db, 'jobs', f);
      if (f.status === 'quote') await db.prepare("UPDATE contacts SET status = 'quoted', updated_at = datetime('now') WHERE id = ? AND kind = 'lead' AND status IN ('new','contacted','outreach','prospect')").bind(cid).run();
      else if (f.status !== 'lost') await db.prepare("UPDATE contacts SET kind = 'customer', status = 'won', won_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND kind = 'lead'").bind(cid).run();
      if (f.status === 'scheduled' && f.scheduled_for) await queueText(db, 'job_scheduled', cid, newId);
      return json({ ok: true, id: newId });
    }
    if (id && m === 'GET') {
      const j = await db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.id = ?`).bind(id).first();
      if (!j) return json({ ok: false, error: 'Not found' }, 404);
      const [notes, invs] = await db.batch([
        db.prepare('SELECT id, body, author, created_at FROM notes WHERE job_id = ? ORDER BY id DESC').bind(id),
        db.prepare('SELECT id, number, status, total, due_date FROM invoices WHERE job_id = ? ORDER BY id DESC').bind(id),
      ]);
      return json({ ok: true, job: j, notes: notes.results, invoices: invs.results });
    }
    if (id && sub === 'text' && m === 'POST') {
      const jb = await db.prepare('SELECT contact_id FROM jobs WHERE id = ?').bind(id).first();
      if (!jb) return json({ ok: false, error: 'Not found' }, 404);
      const key = body.key === 'on_my_way' ? 'on_my_way' : null;
      if (!key) return json({ ok: false, error: 'Bad request' }, 400);
      await db.prepare("DELETE FROM text_queue WHERE automation_key = 'on_my_way' AND job_id = ? AND status = 'pending'").bind(id).run();
      await db.prepare("UPDATE text_queue SET ext = ext || ':' || id WHERE automation_key = 'on_my_way' AND job_id = ?").bind(id).run();
      const ok = await queueText(db, key, jb.contact_id, id);
      if (!ok) return json({ ok: false, error: 'No mobile number on this client, or that text is switched off in Settings.' }, 400);
      const t = await db.prepare("SELECT id, phone, body FROM text_queue WHERE automation_key = 'on_my_way' AND job_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1").bind(id).first();
      return json({ ok: true, text: t });
    }
    if (id && m === 'PUT') {
      const f = jobFields(body, true);
      if ('title' in f && !f.title) return json({ ok: false, error: 'Give the job a short title.' }, 400);
      const before = await db.prepare('SELECT status, scheduled_for, start_time, contact_id FROM jobs WHERE id = ?').bind(id).first();
      if ('__assign' in body) f.assigned_to = body.__assign;
      await update(db, 'jobs', id, f);
      if (before) {
        const after = { ...before, ...f };
        if (after.status === 'scheduled' && after.scheduled_for && (before.status !== 'scheduled' || before.scheduled_for !== after.scheduled_for || before.start_time !== after.start_time)) await queueText(db, 'job_scheduled', before.contact_id, id);
        if (after.status === 'done' && before.status !== 'done') await queueText(db, 'job_done', before.contact_id, id);
      }
      if (['scheduled', 'in_progress', 'done', 'invoiced', 'paid'].includes(f.status)) {
        await db.prepare("UPDATE contacts SET kind = 'customer', status = 'won', won_at = datetime('now'), updated_at = datetime('now') WHERE id = (SELECT contact_id FROM jobs WHERE id = ?) AND kind = 'lead'").bind(id).run();
      }
      return json({ ok: true });
    }
    if (id && m === 'DELETE') {
      await db.batch([db.prepare('UPDATE notes SET job_id = NULL WHERE job_id = ?').bind(id), db.prepare('DELETE FROM jobs WHERE id = ?').bind(id)]);
      return json({ ok: true });
    }
  }

  if (res === 'texts' && id && m === 'POST') {
    const st = body.status === 'sent' ? 'sent' : 'skipped';
    const t = await db.prepare("SELECT contact_id, job_id, body FROM text_queue WHERE id = ? AND status = 'pending'").bind(id).first();
    if (!t) return json({ ok: true });
    await db.prepare("UPDATE text_queue SET status = ?, done_at = datetime('now') WHERE id = ?").bind(st, id).run();
    if (st === 'sent') await db.prepare("INSERT INTO notes (contact_id, job_id, body, author, kind) VALUES (?, ?, ?, ?, 'text_out')").bind(t.contact_id, t.job_id, t.body, user.name || user.username).run();
    return json({ ok: true });
  }

  if (res === 'automations') {
    await ensureAutomations(db);
    if (m === 'GET') {
      const rows = await db.prepare('SELECT key, name, enabled, template FROM automations ORDER BY sort').all();
      return json({ ok: true, automations: rows.results });
    }
    if (m === 'PUT' && idStr) {
      const t = clip(body.template, 600);
      if (!t) return json({ ok: false, error: 'The text cannot be empty.' }, 400);
      await db.prepare('UPDATE automations SET enabled = ?, template = ? WHERE key = ?').bind(body.enabled ? 1 : 0, t, idStr).run();
      return json({ ok: true });
    }
  }

  if (res === 'brain') {
    if (m === 'GET') {
      const rows = await db.prepare('SELECT id, role, content, actions, created_at FROM brain_messages ORDER BY id DESC LIMIT 40').all();
      return json({ ok: true, messages: rows.results.reverse() });
    }
    if (m === 'POST') {
      const qn = clip(body.question, 2000);
      if (!qn) return json({ ok: false, error: 'Ask something first.' }, 400);
      const focus = /^\d+$/.test(String(body.contact_id || '')) ? Number(body.contact_id) : null;
      const apply = isOwner ? (acts) => applyJarvis(db, user, acts) : null;
      try { return json({ ok: true, ...(await ask(env, db, user, qn, focus, apply)) }); }
      catch (e) { console.log('brain error', e && e.message); return json({ ok: false, error: 'The assistant could not answer just now. Try again in a minute.' }, 502); }
    }
    if (m === 'DELETE') { await db.prepare('DELETE FROM brain_messages').run(); return json({ ok: true }); }
  }

  if (res === 'export' && !isOwner) return deny();
  if (res === 'export' && m === 'GET') {
    const rows = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts ORDER BY id`).all();
    const cols = ['id', 'kind', 'status', 'name', 'company', 'phone', 'email', 'address', 'service', 'source', 'follow_up', 'details', 'created_at', 'updated_at'];
    const csv = [cols.join(',')].concat(rows.results.map((r) => cols.map((c) => csvCell(r[c])).join(','))).join('\r\n');
    return new Response(csv, { headers: withSec({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="jj-crm-contacts-${todayET()}.csv"` }) });
  }

  if (res === 'password' && m === 'POST') {
    const u = await db.prepare('SELECT pass_hash, salt FROM users WHERE id = ?').bind(user.id).first();
    if (!safeEqual(await pbkdf2(String(body.current || ''), unb64(u.salt)), u.pass_hash)) return json({ ok: false, error: 'Your current password is not right.' }, 400);
    const pw = String(body.password || '');
    if (pw.length < 10 || pw.length > 200) return json({ ok: false, error: 'Use a new password of 10 characters or more.' }, 400);
    const { salt, hash } = await hashPassword(pw);
    await db.batch([
      db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(hash, salt, user.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, user.token_hash),
    ]);
    return json({ ok: true });
  }

  if (res === 'users') {
    if (m === 'GET') {
      const rows = await db.prepare("SELECT id, username, name, CASE WHEN id = (SELECT MIN(id) FROM users) THEN 'owner' ELSE role END AS role, created_at FROM users ORDER BY id").all();
      return json({ ok: true, users: rows.results, me: user.id, role });
    }
    if (!isOwner) return json({ ok: false, error: 'Only the owner can add or remove people.' }, 403);
    if (id && m === 'PUT') {
      if (!ROLES.includes(body.role)) return json({ ok: false, error: 'Pick a role.' }, 400);
      if (id === user.id) return json({ ok: false, error: 'You cannot change your own role.' }, 400);
      if (id === (await db.prepare('SELECT MIN(id) AS m FROM users').first()).m) return json({ ok: false, error: 'The first account is always the owner.' }, 400);
      await db.batch([db.prepare('UPDATE users SET role = ? WHERE id = ?').bind(body.role, id), db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id)]);
      return json({ ok: true });
    }
    if (m === 'POST') {
      const name = oneLine(body.name, 60), username = oneLine(body.username, 40), pw = String(body.password || '');
      if (!name || !/^[A-Za-z0-9._@-]{3,40}$/.test(username)) return json({ ok: false, error: 'Add a name and a username of 3 to 40 letters or numbers.' }, 400);
      if (pw.length < 10 || pw.length > 200) return json({ ok: false, error: 'Use a password of 10 characters or more.' }, 400);
      if (await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first()) return json({ ok: false, error: 'That username is taken.' }, 400);
      const { salt, hash } = await hashPassword(pw);
      await db.prepare('INSERT INTO users (username, name, pass_hash, salt, role) VALUES (?, ?, ?, ?, ?)').bind(username, name, hash, salt, ROLES.includes(body.role) ? body.role : 'tech').run();
      return json({ ok: true });
    }
    if (id && m === 'DELETE') {
      if (id === user.id) return json({ ok: false, error: 'You cannot remove yourself.' }, 400);
      await db.batch([db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), db.prepare('DELETE FROM users WHERE id = ?').bind(id)]);
      return json({ ok: true });
    }
  }

  return json({ ok: false, error: 'Not found' }, 404);
}

// ---------- Jarvis changes made for the owner ----------
// Only changes inside the CRM. Texts, emails and invoices are never sent from here.
async function applyJarvis(db, user, acts) {
  for (const a of acts) {
    try {
      const cid = Number(a.contact_id) || null;
      if (a.type === 'set_follow_up' && cid && isDate(a.date)) { await update(db, 'contacts', cid, { follow_up: a.date }); a.done = true; a.link = '#/contact/' + cid; }
      else if (a.type === 'set_status' && cid && LEAD_STATUSES.includes(a.status)) {
        const f = { status: a.status };
        if (a.status === 'won') { f.kind = 'customer'; const was = await db.prepare('SELECT kind FROM contacts WHERE id = ?').bind(cid).first(); if (was && was.kind === 'lead') f.won_at = new Date().toISOString().replace('T', ' ').slice(0, 19); }
        await update(db, 'contacts', cid, f); a.done = true; a.link = '#/contact/' + cid;
      }
      else if (a.type === 'add_note' && cid && clip(a.body, 4000)) { await db.prepare('INSERT INTO notes (contact_id, body, author) VALUES (?, ?, ?)').bind(cid, clip(a.body, 4000), 'Jarvis for ' + (user.name || user.username)).run(); a.done = true; a.link = '#/contact/' + cid; }
      else if (a.type === 'create_job' && cid) {
        const f = jobFields({ ...a, status: a.status === 'scheduled' ? 'scheduled' : 'quote' }, false);
        if (!f.title) continue;
        f.contact_id = cid;
        const jid = await insert(db, 'jobs', f);
        if (f.status === 'quote') await db.prepare("UPDATE contacts SET status = 'quoted', updated_at = datetime('now') WHERE id = ? AND kind = 'lead' AND status IN ('new','contacted','outreach','prospect')").bind(cid).run();
        else await db.prepare("UPDATE contacts SET kind = 'customer', status = 'won', won_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND kind = 'lead'").bind(cid).run();
        if (f.status === 'scheduled' && f.scheduled_for) await queueText(db, 'job_scheduled', cid, jid);
        a.done = true; a.link = '#/job/' + jid;
      }
      else if (a.type === 'create_lead') {
        const f = contactFields({ ...a, name: a.name || a.company, kind: 'lead', status: 'new' }, false);
        if (!f.name) continue;
        const nid = await insert(db, 'contacts', f); a.done = true; a.link = '#/contact/' + nid; a.contact_id = nid;
      }
      else if (a.type === 'create_invoice' && cid) {
        let jid = Number(a.job_id) || null, job = null;
        if (jid) { job = await db.prepare('SELECT id, contact_id, title, details, amount, business FROM jobs WHERE id = ? AND contact_id = ?').bind(jid, cid).first(); if (!job) jid = null; }
        let items = invItems(a.items);
        if (!items.length && job) items = [{ desc: oneLine(job.title + (job.details ? ': ' + job.details : ''), 300), qty: 1, price: Number(job.amount) || 0 }];
        if (!items.length) continue;
        const t = invTotals(items, 0);
        const days = Number.isFinite(+a.due_days) && +a.due_days >= 0 && +a.due_days <= 120 ? Math.round(+a.due_days) : 7;
        const c = await db.prepare('SELECT business FROM contacts WHERE id = ?').bind(cid).first();
        const r = await db.prepare("INSERT INTO invoices (contact_id, job_id, status, items, subtotal, tax_rate, tax, total, due_date, notes, token, business, created_by) VALUES (?, ?, 'draft', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)")
          .bind(cid, jid, JSON.stringify(items), t.subtotal, t.tax, t.total, addDays(todayET(), days), orNull(clip(a.notes, 1000)), randHex(16), (job && job.business) || (c && c.business) || null, user.id).run();
        const nid = r.meta.last_row_id;
        await db.prepare('UPDATE invoices SET number = ? WHERE id = ?').bind('JJ-' + (1000 + nid), nid).run();
        a.done = true; a.link = '#/invoice/' + nid;
      }
    } catch (e) { console.log('jarvis apply', a.type, e && e.message); }
  }
}

// ---------- invoices ----------
const INV_COLS = 'i.id, i.number, i.contact_id, i.job_id, i.status, i.items, i.subtotal, i.tax_rate, i.tax, i.total, i.due_date, i.notes, i.pay_link, i.token, i.business, i.created_by, i.paid_method, i.created_at, i.updated_at, i.sent_at, i.paid_at, c.name AS contact_name, c.company AS contact_company, c.email AS contact_email, c.phone AS contact_phone, c.address AS contact_address, j.title AS job_title, j.location AS job_location';
const cents = (n) => Math.round(n * 100) / 100;
const money2 = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function invItems(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const it of list.slice(0, 50)) {
    if (!it || typeof it !== 'object') continue;
    const desc = oneLine(it.desc, 300);
    const qty = parseFloat(String(it.qty ?? '1').replace(/[,\s]/g, ''));
    const price = parseFloat(String(it.price ?? '').replace(/[$,\s]/g, ''));
    if (!desc && !Number.isFinite(price)) continue;
    out.push({ desc: desc || 'Item', qty: Number.isFinite(qty) && qty > 0 && qty < 100000 ? cents(qty) : 1, price: Number.isFinite(price) && Math.abs(price) < 10000000 ? cents(price) : 0 });
  }
  return out;
}
const taxRate = (v) => { const n = parseFloat(String(v ?? '0')); return Number.isFinite(n) && n >= 0 && n <= 25 ? Math.round(n * 1000) / 1000 : 0; };
function invTotals(items, rate) {
  const subtotal = cents(items.reduce((a, it) => a + it.qty * it.price, 0));
  const tax = cents(subtotal * rate / 100);
  return { subtotal, tax, total: cents(subtotal + tax) };
}
function addDays(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const hesc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const niceDate = (d) => (isDate(d) ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');

async function invoicePage(db, token) {
  const inv = await db.prepare(`SELECT ${INV_COLS} FROM invoices i JOIN contacts c ON c.id = i.contact_id LEFT JOIN jobs j ON j.id = i.job_id WHERE i.token = ? AND i.status IN ('sent','paid')`).bind(token).first();
  const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${hesc(title)}</title><style>
body{margin:0;background:#f5f6f8;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2328}
.inv{max-width:720px;margin:1.5rem auto;background:#fff;border:1px solid #e3e6ea;border-radius:12px;padding:1.6rem}
.top{display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap}.top h1{margin:0;font-size:1.35rem}.muted{color:#6a737d}.small{font-size:.85rem}
.st{display:inline-block;padding:.2rem .6rem;border-radius:6px;font-weight:600;font-size:.85rem;background:#eef1f3}.st.paid{background:#e2f3e7;color:#1d7a3a}
table{width:100%;border-collapse:collapse;margin:1.2rem 0}th,td{text-align:left;padding:.55rem .3rem;border-bottom:1px solid #eceef1;vertical-align:top}th{font-size:.8rem;color:#6a737d;font-weight:600}
td.n,th.n{text-align:right;white-space:nowrap}.tot td{border:0;padding:.25rem .3rem}.grand td{font-size:1.15rem;font-weight:700;border-top:2px solid #1f2328}
.pay{display:block;text-align:center;background:#0b5f6b;color:#fff;text-decoration:none;font-weight:600;padding:.9rem;border-radius:8px;margin:1rem 0}
.box{background:#f7f8fa;border-radius:8px;padding:.8rem 1rem;white-space:pre-wrap;margin-top:.8rem}
@media print{body{background:#fff}.inv{border:0;margin:0}.pay{display:none}}</style></head><body>`;
  if (!inv) return new Response(head('Invoice') + '<div class="inv"><h1>This invoice is not available</h1><p class="muted">Ask J&amp;J for a new link: call or text 727-283-5676.</p></div></body></html>', { status: 404, headers: withSec({ 'Content-Type': 'text/html; charset=utf-8' }) });
  let items = []; try { items = JSON.parse(inv.items); } catch {}
  const p = await db.prepare("SELECT value FROM settings WHERE key = 'pay_instructions'").first();
  const brand = inv.business === 'J&J Industrial Worx' ? 'J&J Industrial Worx' : 'J&J Coastal Complete';
  const paid = inv.status === 'paid';
  const body = `<div class="inv"><div class="top"><div><h1>${hesc(brand)}</h1><div class="muted small">J&amp;J Coastal Complete LLC · Madeira Beach, FL<br>727-283-5676 · info@jjcoastalcomplete.pro</div></div>
<div style="text-align:right"><div class="st${paid ? ' paid' : ''}">${paid ? 'Paid' : 'Invoice'}</div><div><b>${hesc(inv.number)}</b></div><div class="muted small">Issued ${hesc(niceDate((inv.sent_at || inv.created_at).slice(0, 10)))}</div>${!paid && inv.due_date ? `<div class="small"><b>Due ${hesc(niceDate(inv.due_date))}</b></div>` : ''}</div></div>
<p style="margin-top:1.2rem"><span class="muted small">Bill to</span><br><b>${hesc(inv.contact_company && inv.contact_company !== inv.contact_name ? inv.contact_company : inv.contact_name)}</b>${inv.contact_company && inv.contact_company !== inv.contact_name ? '<br>' + hesc(inv.contact_name) : ''}${inv.job_location || inv.contact_address ? '<br>' + hesc(inv.job_location || inv.contact_address) : ''}</p>
<table><thead><tr><th>Work</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>${items.map((it) => `<tr><td>${hesc(it.desc)}</td><td class="n">${hesc(it.qty)}</td><td class="n">${money2(it.price)}</td><td class="n">${money2(cents(it.qty * it.price))}</td></tr>`).join('')}</tbody>
<tfoot>${inv.tax ? `<tr class="tot"><td colspan="3" class="n">Subtotal</td><td class="n">${money2(inv.subtotal)}</td></tr><tr class="tot"><td colspan="3" class="n">Tax (${hesc(inv.tax_rate)}%)</td><td class="n">${money2(inv.tax)}</td></tr>` : ''}<tr class="grand"><td colspan="3" class="n">${paid ? 'Paid' : 'Total due'}</td><td class="n">${money2(inv.total)}</td></tr></tfoot></table>
${paid ? `<p><b>Paid${inv.paid_at ? ' on ' + hesc(niceDate(inv.paid_at.slice(0, 10))) : ''}. Thank you!</b></p>` : (inv.pay_link ? `<a class="pay" href="${hesc(inv.pay_link)}" rel="noopener noreferrer">Pay ${money2(inv.total)} online</a>` : '')}
${!paid && p && p.value ? `<div class="box"><b>Other ways to pay</b>\n${hesc(p.value)}</div>` : ''}
${inv.notes ? `<div class="box">${hesc(inv.notes)}</div>` : ''}
<p class="muted small" style="margin-top:1.2rem">Questions? Call or text Jaden at 727-283-5676. Thank you for your business.</p></div></body></html>`;
  return new Response(head(`${brand} invoice ${inv.number}`) + body, { headers: withSec({ 'Content-Type': 'text/html; charset=utf-8' }) });
}

// ---------- router ----------
export async function handle(context) {
  const { request: req, env } = context;
  const url = new URL(req.url);
  let path = url.pathname.replace(/\/+$/, '');
  if (!path.startsWith('/crm')) return new Response('Not found', { status: 404 });
  path = path.slice(4); // after /crm
  if (url.pathname === '/crm') return redirect('/crm/');
  const db = env.DB;
  if (!db) return text('The CRM database is not connected yet.', 'text/plain; charset=utf-8', 503);

  // One-time data import, unlocked by a single-use token kept (hashed) in the database.
  if (path === '/run-import' && req.method === 'GET') return runImport(db, url);

  // Public bits: sign-in page, setup page, and their files (no customer data in any of them).
  if (path === '/login' && req.method === 'GET') return text(LOGIN_HTML('login'), 'text/html; charset=utf-8');
  if (path === '/setup' && req.method === 'GET') return text(LOGIN_HTML('setup'), 'text/html; charset=utf-8');
  if (path === '/login.js') return text(LOGIN_JS, 'text/javascript; charset=utf-8');
  if (path === '/app.css') return text(APP_CSS, 'text/css; charset=utf-8');
  if (path === '/manifest.webmanifest') return text(MANIFEST, 'application/manifest+json');
  // Customer invoice page: only reachable with the invoice's long random link, and only once it has been sent.
  const im = /^\/i\/([0-9a-f]{32})$/.exec(path);
  if (im && req.method === 'GET') return invoicePage(db, im[1]);

  const isApi = path.startsWith('/api/');
  if (isApi && req.method !== 'GET' && req.headers.get('X-CRM') !== '1') return json({ ok: false, error: 'Bad request' }, 400);
  if (path === '/api/login' && req.method === 'POST') return handleLogin(req, db);
  if (path === '/api/setup' && req.method === 'POST') return handleSetup(req, db);

  // Everything below needs a signed-in session.
  const user = await currentUser(req, db);
  if (!user) return isApi ? json({ ok: false, error: 'signed_out' }, 401) : redirect('/crm/login');

  if (path === '' || path === '/index.html') return text(APP_HTML, 'text/html; charset=utf-8');
  if (path === '/app.js') return text(APP_JS, 'text/javascript; charset=utf-8');
  if (isApi) {
    try { return await api(req, db, user, path.slice(5).split('/'), url, env); }
    catch (e) { console.log('crm api error', e && e.message); return json({ ok: false, error: 'Something went wrong. Try again.' }, 500); }
  }
  return redirect('/crm/');
}

async function runImport(db, url) {
  const t = url.searchParams.get('t') || '';
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'import_token_hash' AND (SELECT value FROM settings WHERE key = 'import_token_expires') > datetime('now')").first().catch(() => null);
  if (!row || !/^[0-9a-f]{48}$/.test(t) || !safeEqual(await sha256(t), row.value)) return text('Not found', 'text/plain', 404);
  await db.prepare("DELETE FROM settings WHERE key IN ('import_token_hash','import_token_expires')").run();
  const k = await db.prepare("SELECT value FROM settings WHERE key = 'import_key'").first();
  if (!k) return text('No import key', 'text/plain', 400);
  const raw = unb64(IMPORT_BLOB);
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(k.value.match(/../g).map((h) => parseInt(h, 16))), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12));
  const json = await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  const stmts = JSON.parse(json);
  let done = 0;
  for (let i = 0; i < stmts.length; i += 40) {
    await db.batch(stmts.slice(i, i + 40).map((q) => db.prepare(q)));
    done += Math.min(40, stmts.length - i);
  }
  await db.prepare("DELETE FROM settings WHERE key = 'import_key'").run();
  await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('import_intro_done', datetime('now'))").run();
  return text(`Imported ${done} statements.`, 'text/plain; charset=utf-8');
}
