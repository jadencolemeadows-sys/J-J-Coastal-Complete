// J&J Coastal Complete: private CRM (leads, customers, jobs and quotes, follow-ups, notes).
// Runs as a Cloudflare Pages Function on /crm/*. Data lives in the D1 database bound as DB.
// Nothing under /crm/ is public: every page and API call needs a signed-in session,
// except the sign-in page, the first-time setup page and the tiny files they load.
import { APP_JS, APP_CSS, LOGIN_JS, APP_VER } from './ui.js';
import { todayET, saveLead, leadFromForm } from './leads.js';
import { ensureAutomations, queueText, queueDayBefore } from './texts.js';
import { IMPORT_BLOB } from './import-intro.js';
import { ask } from './brain.js';
import { KNOWLEDGE } from './knowledge.js';
import { processInbox, mailStatus } from './mailin.js';
import { proApi, reconcile, reconcileStmts, runAgreements, calendarFeed } from './pro.js';
import { maybeSync, syncAll, startUrl, finishSignIn, gmailStatus } from './gmail.js';
import { agentRoute, agentApi } from './agent.js';

const COOKIE = 'jjcrm';
const SESSION_DAYS = 30;
const PBKDF2_ITER = 100000;

const SEC_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cache-Control': 'no-store, private',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://overpass-api.de https://overpass.kumi.systems https://overpass.private.coffee; frame-src https://www.google.com https://maps.google.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const withSec = (headers = {}) => ({ ...SEC_HEADERS, ...headers });
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: withSec({ 'Content-Type': 'application/json', ...extra }) });
const text = (body, type, status = 200) => new Response(body, { status, headers: withSec({ 'Content-Type': type }) });
// App files: when the page asks for this exact version (?v=), the phone keeps it for a year and never downloads it again until it changes.
const asset = (body, type, url) => new Response(body, { headers: withSec({ 'Content-Type': type, 'Cache-Control': url.searchParams.get('v') === APP_VER ? 'private, max-age=31536000, immutable' : 'no-cache, private' }) });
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

const MAIL_ADDR = 'crm@in.jjcoastalcomplete.pro';
// The instant email feed and the Gmail check can both log one reply: show it once.
function dedupeEmails(list) {
  const seen = [];
  return list.filter((n) => {
    if (n.kind !== 'email_in' && n.kind !== 'auto_reply') return true;
    const sub = (/\nSubject: ([^\n]*)/.exec('\n' + n.body) || [])[1] || n.body.slice(0, 60);
    const t = Date.parse(n.created_at.replace(' ', 'T') + 'Z');
    if (seen.some((x) => x.kind === n.kind && x.sub === sub && Math.abs(x.t - t) < 1800000)) return false;
    seen.push({ kind: n.kind, sub, t }); return true;
  });
}
const clip = (v, n) => (v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const oneLine = (v, n) => clip(v, n).replace(/[\r\n]+/g, ' ');
const orNull = (v) => (v === '' || v == null ? null : v);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const dateOrNull = (v) => (isDate(v) ? v : null);

const LEAD_STATUSES = ['new', 'contacted', 'quoted', 'won', 'lost', 'outreach', 'prospect', 'c1', 'c2', 'c3', 'i1', 'i2', 'i3'];
const OPEN_PIPE = "('new','contacted','quoted','c1','c2','c3','i1','i2','i3')";
const BUSINESSES = ['J&J Coastal', 'J&J Industrial Worx'];
export function bizFor(service) { return /industrial|millwright|welding|fabricat/i.test(service || '') ? 'J&J Industrial Worx' : 'J&J Coastal'; }
const bizParam = (url) => (BUSINESSES.includes(url.searchParams.get('business')) ? url.searchParams.get('business') : null);
const OFF_PIPE = "('won','lost','outreach','prospect')";
const ROLES = ['owner', 'office', 'tech'];
const TECH_OK = ['me', 'ping', 'logout', 'password', 'dashboard', 'jobs', 'contacts', 'invoices', 'trades', 'timesheets', 'tasks', 'location', 'pipelines', 'photo', 'transcribe', 'leadphoto'];
const COST_KINDS = ['parts', 'materials', 'labor', 'equipment', 'other'];
const EXP_CATS = ['fuel', 'vehicle', 'tools', 'insurance', 'phone', 'software', 'marketing', 'rent', 'fees', 'other'];
const INV_STATUSES = ['draft', 'sent', 'paid', 'void', 'cancelled'];
const PAY_METHODS = ['Cash', 'Check', 'Card', 'Zelle', 'ACH / bank', 'Other'];
const JOB_STATUSES = ['quote', 'scheduled', 'in_progress', 'done', 'invoiced', 'paid', 'lost', 'cancelled'];

// ---------- page shells ----------
const FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap">';
const head = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="#ffffff"><title>${title}</title>${FONTS}<link rel="stylesheet" href="/crm/app.css?v=${APP_VER}"><link rel="manifest" href="/crm/manifest.webmanifest"><link rel="icon" href="/assets/crm/favicon-32.png"><link rel="apple-touch-icon" href="/assets/crm/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="apple-mobile-web-app-title" content="J&amp;J CRM"></head>`;

const LOGIN_HTML = (mode) => `${head(mode === 'setup' ? 'Set up your CRM' : mode === 'reset' ? 'Reset your password' : 'Sign in | J&J CRM')}<body class="auth"><main class="authbox">
<div class="brand"><span>J&amp;J</span> CRM</div>
${mode === 'reset' ? `<h1>Reset your password</h1><p class="muted">Enter the reset code you were given and your username, then pick a new password.</p>
<p class="muted small">Owner? Type your username below (capitals don't matter), then tap <button type="button" class="linkbtn" id="sendcode">Text me a code</button> and it goes to your cell.</p><p id="sendmsg" class="muted small" hidden></p>
<form id="authform" data-mode="reset" autocomplete="on">
<label>Reset code<input name="code" required autocomplete="one-time-code" autocapitalize="characters" spellcheck="false"></label>
<label>Username<input name="username" required maxlength="40" autocomplete="username" autocapitalize="none" spellcheck="false"></label>
<label>New password (10 characters or more)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
<button type="submit" class="btn solid wide">Save and sign in</button></form>
<p class="muted small"><a href="/crm/login">Back to sign in</a></p>` : mode === 'setup' ? `<h1>Set up your sign-in</h1><p class="muted">Enter the setup code you were given, then pick your username and password.</p>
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
<p class="muted small"><a href="/crm/reset">Forgot your password? Use a reset code</a></p>
<p class="muted small"><a href="/crm/setup">First time? Use your setup code</a></p>`}
<p id="authmsg" class="msg" hidden></p></main><script src="/crm/login.js?v=${APP_VER}"></script></body></html>`;

const NAV = '<a href="#/" data-tab="home">Home</a><a href="#/agent" data-tab="agent">Agent</a><a href="#/pipeline" data-tab="pipeline">Pipeline</a><a href="#/calendar" data-tab="calendar">Calendar</a><a href="#/leads" data-tab="contacts">Contacts</a><a href="#/jobs" data-tab="jobs">Jobs</a><a href="#/money" data-tab="money">Money</a><a href="#/texts" data-tab="messages">Messages</a><a href="#/addleads" data-tab="marketing">Marketing</a><a href="#/tracker" data-tab="team">Job tracker</a><a href="#/brain" data-tab="brain">Jarvis</a><a href="#/settings" data-tab="settings">Settings</a><a href="#/new" class="side-add">+ Add</a><a href="#/addleads" class="side-leads">Add leads / Scrape data</a>';
const attr = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The app page carries who is signed in and the pipeline names, so the first screen needs no extra round trips.
const APP_HTML = (boot) => `${head('J&J CRM')}<body data-boot="${attr(JSON.stringify(boot || {}))}"><div id="app">
<header class="top"><button class="menubtn" id="menubtn" aria-label="Open menu" aria-expanded="false"><span></span><span></span><span></span></button><a href="#/" class="brand"><span>J&amp;J</span> CRM</a><a href="#/new" class="btn add">+ Add</a></header>
<aside class="side" id="side"><a href="#/" class="brand"><span>J&amp;J</span> CRM</a><select id="bizswitch" class="bizswitch" aria-label="Business"><option value="">All businesses</option><option>J&amp;J Coastal</option><option>J&amp;J Industrial Worx</option></select><nav class="sidenav">${NAV}</nav></aside>
<div class="scrim" id="scrim"></div>
<nav class="subtabs" id="subtabs" hidden></nav><main id="view"><p class="muted pad">Loading...</p></main><button class="brainfab" id="brainfab" aria-label="Ask Jarvis">Ask Jarvis</button></div>
<script src="/crm/app.js?v=${APP_VER}"></script></body></html>`;

const MANIFEST = JSON.stringify({
  name: 'J&J CRM', short_name: 'J&J CRM', description: 'Private CRM for J&J Coastal Complete: leads, customers, jobs and follow-ups.', id: '/crm/', start_url: '/crm/', scope: '/crm/', display: 'standalone', orientation: 'any',
  background_color: '#ffffff', theme_color: '#ffffff',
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
  const u = username && await db.prepare('SELECT id, pass_hash, salt FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();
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
  if (await db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(username).first()) return json({ ok: false, error: 'That username is taken. Pick another.' }, 400);
  const { salt, hash } = await hashPassword(password);
  const r = await db.prepare("INSERT INTO users (username, name, pass_hash, salt, role) VALUES (?, ?, ?, ?, 'owner')").bind(username, name, hash, salt).run();
  await db.prepare('DELETE FROM setup_codes WHERE code_hash = ?').bind(row.code_hash).run();
  const token = await newSession(db, r.meta.last_row_id);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}

// One-time reset codes: made by the owner for a team member in Settings, or for the owner by Claude on request.
// Only a hash of the code is kept. A reset signs the person out everywhere.
async function handleReset(req, db) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  if (await tooManyAttempts(db, ip)) return json({ ok: false, error: 'Too many tries. Wait 15 minutes, then try again.' }, 429);
  const d = await req.json().catch(() => ({}));
  const code = oneLine(d.code, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const username = oneLine(d.username, 40), password = String(d.password || '');
  const row = code && await db.prepare("SELECT r.code_hash, r.user_id FROM reset_codes r JOIN users u ON u.id = r.user_id WHERE r.code_hash = ? AND r.expires_at > datetime('now') AND u.username = ? COLLATE NOCASE").bind(await sha256(code), username).first();
  if (!row) { await noteFailure(db, ip); return json({ ok: false, error: 'That reset code and username do not match, or the code has expired.' }, 401); }
  if (password.length < 10 || password.length > 200) return json({ ok: false, error: 'Use a password of 10 characters or more.' }, 400);
  const { salt, hash } = await hashPassword(password);
  await db.batch([
    db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(hash, salt, row.user_id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id),
    db.prepare('DELETE FROM reset_codes WHERE user_id = ?').bind(row.user_id),
  ]);
  const token = await newSession(db, row.user_id);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}
// Owner forgot the password: text a reset code to the owner's cell (the number calls forward to in Settings > Texting).
// The answer is the same whatever the username, so nobody can learn who the owner is from it.
async function handleResetText(req, db, env) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  if (await tooManyAttempts(db, ip)) return json({ ok: false, error: 'Too many tries. Wait 15 minutes, then try again.' }, 429);
  const d = await req.json().catch(() => ({}));
  const username = oneLine(d.username, 40);
  const done = json({ ok: true, message: 'If that is the owner\'s username, a reset code is on its way to the owner\'s cell by text. It works for 15 minutes.' });
  await noteFailure(db, ip); // counts toward the sign-in limit, so this cannot be used to flood texts
  const u = username && await db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id = (SELECT MIN(id) FROM users)').bind(username).first();
  if (!u) return done;
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM reset_codes WHERE user_id = ? AND expires_at > datetime('now', '+10 minutes')").bind(u.id).first();
  if (recent && recent.n) return done; // one code at a time
  const conf = await twilioConf(db, env);
  if (!conf || !conf.forward) return json({ ok: false, error: 'Texting is not set up, so a code cannot be sent. Sign in on a computer where you are still signed in, or ask for help.' }, 400);
  const code = newResetCode();
  await db.batch([
    db.prepare('DELETE FROM reset_codes WHERE user_id = ?').bind(u.id),
    db.prepare("INSERT INTO reset_codes (code_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+15 minutes'))").bind(await sha256(code.replace(/-/g, '')), u.id),
  ]);
  try { await twilio(conf, '/Messages.json', { To: conf.forward, From: conf.from, Body: 'Your J&J CRM reset code is ' + code + '. It works for 15 minutes. If you did not ask for it, ignore this text.' }); }
  catch { return json({ ok: false, error: 'The text did not go out. Try again in a minute.' }, 424); }
  return done;
}
function newResetCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = crypto.getRandomValues(new Uint8Array(12));
  const c = [...b].map((x) => A[x % A.length]).join('');
  return c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8);
}

// ---------- data API (signed in only) ----------
const CONTACT_COLS = 'id, kind, status, won_at, sms_opt_in, sms_opt_at, sms_opt_source, name, company, phone, email, address, service, business, source, urgent, follow_up, details, created_at, updated_at, project';
const JOB_COLS = 'j.id, j.contact_id, j.title, j.service, j.status, j.amount, j.scheduled_for, j.start_time, j.hours, j.location, j.business, j.follow_up, j.details, j.checklist, j.assigned_to, (SELECT name FROM users WHERE id = j.assigned_to) AS assigned_name, j.enroute_at, j.enroute_by, (SELECT COALESCE(name, username) FROM users WHERE id = j.enroute_by) AS enroute_name, j.arrived_at, j.eta_min, j.eta_mi, j.eta_src, j.eta_calc_at, j.geo_lat, j.geo_lng, j.created_at, j.updated_at, c.name AS contact_name, c.company AS contact_company, c.phone AS contact_phone, c.email AS contact_email, c.address AS contact_address';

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
  if ('checklist' in d) out.checklist = Array.isArray(d.checklist) ? JSON.stringify(d.checklist.slice(0, 40).map((x) => ({ t: oneLine(x && x.t, 120), d: !!(x && x.d) })).filter((x) => x.t)) : null;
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

async function api(req, db, user, parts, url, env, context) {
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

  // Live updates: an open CRM checks in every 25 seconds. This also checks Gmail (at most every 20 seconds overall).
  if (res === 'ping' && m === 'GET') {
    let sync = null;
    if (!isTech) {
      const run = maybeSync(db, gmailHelpers(env, context)).catch((e) => ({ errors: [String(e && e.message)] }));
      if (context && context.waitUntil) context.waitUntil(run); // a slow check finishes after the answer goes back
      sync = await Promise.race([run, new Promise((ok) => setTimeout(() => ok({ slow: true }), 9000))]);
    }
    const v = await db.prepare(`SELECT (SELECT MAX(id) FROM notes) || '.' || COALESCE((SELECT MAX(id) FROM messages),0) || '.' || COALESCE((SELECT MAX(updated_at) FROM contacts),'') || '.' || COALESCE((SELECT MAX(updated_at) FROM jobs),'') || '.' || COALESCE((SELECT MAX(updated_at) FROM invoices),'') || '.' || COALESCE((SELECT MAX(id) FROM mail_unfiled),0) || '.' || COALESCE((SELECT MAX(updated_at) FROM mail_drafts),'') || '.' || COALESCE((SELECT MAX(id) FROM text_queue),0) || '.' || COALESCE((SELECT MAX(id) FROM tasks),0) AS v`).first().catch(() => ({ v: String(Date.now()) }));
    return json({ ok: true, v: v.v, filed: sync && sync.filed ? sync.filed : 0, errors: sync && sync.errors && sync.errors.length ? sync.errors : undefined });
  }
  if (res === 'gmail') {
    if (isTech) return deny();
    const gh = gmailHelpers(env, context);
    if (m === 'GET' && !idStr) return json({ ok: true, ...(await gmailStatus(db)), redirect: url.origin + '/crm/gmail/callback' });
    if (!isOwner) return deny();
    if (m === 'PUT' && idStr === 'keys') {
      const cid = oneLine(body.client_id, 200), sec = oneLine(body.client_secret, 200);
      if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(cid)) return json({ ok: false, error: 'The Client ID ends in .apps.googleusercontent.com. Copy it from Google Cloud, Credentials.' }, 400);
      if (sec.length < 10) return json({ ok: false, error: 'Paste the Client secret too.' }, 400);
      await db.batch([['gmail_client_id', cid], ['gmail_client_secret', await seal(db, env, sec)]].map(([k, v]) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, v)));
      return json({ ok: true });
    }
    if (m === 'GET' && idStr === 'start') {
      const u = await startUrl(db, gh, url.origin, oneLine(url.searchParams.get('hint'), 120));
      return u ? json({ ok: true, url: u }) : json({ ok: false, error: 'Save the Google Client ID and secret first.' }, 400);
    }
    if (m === 'POST' && idStr === 'sync') return json({ ok: true, ...(await syncAll(db, gh, { drafts: true })) });
    if (m === 'DELETE' && idStr) {
      const em = decodeURIComponent(idStr).toLowerCase();
      await db.batch([db.prepare('DELETE FROM gmail_accounts WHERE email = ?').bind(em), db.prepare('DELETE FROM gmail_queue WHERE account = ?').bind(em)]);
      return json({ ok: true });
    }
  }

  const pro = await proApi({ req, db, user, parts, url, body, isTech, isOwner, h: { json, oneLine, clip, isDate, addDays, todayET, BUSINESSES, JOB_COLS } });
  if (pro) return pro;

  if (res === 'me' && m === 'GET') return json({ ok: true, user: { id: user.id, username: user.username, name: user.name, role } });
  if (res === 'agent') return agentApi(db, parts, m, body, role);

  if (res === 'logout' && m === 'POST') {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.token_hash).run();
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (res === 'dashboard' && m === 'GET' && isTech) {
    const rows = await db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.assigned_to = ? AND j.status NOT IN ('paid','lost','cancelled') ORDER BY CASE WHEN j.scheduled_for IS NULL THEN 1 ELSE 0 END, j.scheduled_for, j.start_time`).bind(user.id).all();
    return json({ ok: true, tech: true, jobs: rows.results });
  }
  if (res === 'dashboard' && m === 'GET') {
    if (context && context.waitUntil) context.waitUntil(metaSync(db, env, false).catch(() => {}));
    const today = isDate(url.searchParams.get('today')) ? url.searchParams.get('today') : todayET();
    if (context && context.waitUntil) context.waitUntil(Promise.all([queueDayBefore(db, today).catch(() => {}), reconcile(db).catch(() => {}), runAgreements(db, today, addDays).catch(() => {})])); else await queueDayBefore(db, today).catch(() => {});
    const biz = bizParam(url);
    // Every list on the home screen in one trip to the database.
    const [fc, fj, nl, up, money, counts, texts, rv, odr, dnr, tk] = await db.batch([
      db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE (?2 IS NULL OR business = ?2) AND follow_up IS NOT NULL AND follow_up <= ?1 AND NOT (kind = 'lead' AND status IN ${OFF_PIPE}) ORDER BY follow_up, urgent DESC LIMIT 100`).bind(today, biz),
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE (?2 IS NULL OR j.business = ?2) AND j.follow_up IS NOT NULL AND j.follow_up <= ?1 AND j.status NOT IN ('paid','lost','cancelled') ORDER BY j.follow_up LIMIT 100`).bind(today, biz),
      db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE (?1 IS NULL OR business = ?1) AND kind = 'lead' AND status = 'new' ORDER BY urgent DESC, id DESC LIMIT 50`).bind(biz),
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE (?2 IS NULL OR j.business = ?2) AND j.scheduled_for >= ?1 AND j.status IN ('scheduled','in_progress','quote') ORDER BY j.scheduled_for, j.start_time LIMIT 50`).bind(today, biz),
      db.prepare("SELECT COALESCE(SUM(CASE WHEN status = 'quote' THEN amount END),0) AS quoted, COUNT(CASE WHEN status = 'quote' THEN 1 END) AS quotes, COALESCE(SUM(CASE WHEN status IN ('done','invoiced') THEN amount END),0) AS owed, COUNT(CASE WHEN status IN ('done','invoiced') THEN 1 END) AS owed_jobs, COALESCE(SUM(CASE WHEN status = 'paid' AND substr(updated_at,1,7) = substr(?1,1,7) THEN amount END),0) AS paid_month FROM jobs WHERE (?2 IS NULL OR business = ?2)").bind(today, biz),
      db.prepare(`SELECT COUNT(CASE WHEN kind='lead' AND status NOT IN ${OFF_PIPE} THEN 1 END) AS open_leads, COUNT(CASE WHEN status='outreach' THEN 1 END) AS outreach, COUNT(CASE WHEN kind='customer' THEN 1 END) AS customers FROM contacts WHERE (?1 IS NULL OR business = ?1)`).bind(biz),
      db.prepare("SELECT t.id, t.contact_id, t.job_id, t.phone, t.body, t.due_date, t.automation_key, a.name AS automation, c.name AS contact_name FROM text_queue t JOIN contacts c ON c.id = t.contact_id LEFT JOIN automations a ON a.key = t.automation_key WHERE t.status = 'pending' AND t.due_date <= ? ORDER BY t.id LIMIT 50").bind(today),
      db.prepare("SELECT c.id, c.name, c.company, c.phone, c.email, c.business, MAX(i.paid_at) AS paid_at FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status = 'paid' AND i.paid_at >= datetime('now','-21 days') AND c.review_asked_at IS NULL AND (?1 IS NULL OR c.business = ?1) GROUP BY c.id ORDER BY paid_at DESC LIMIT 10").bind(biz),
      db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total FROM invoices WHERE status = 'sent' AND due_date < ?1 AND (?2 IS NULL OR business = ?2)").bind(today, biz),
      db.prepare("SELECT COUNT(*) AS n FROM jobs j WHERE j.status = 'done' AND j.amount > 0 AND (?1 IS NULL OR j.business = ?1) AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id AND i.status NOT IN ('void','cancelled'))").bind(biz),
      db.prepare("SELECT t.id, t.title, t.due_date, t.contact_id, c.name AS contact_name FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.done_at IS NULL ORDER BY CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date, t.id LIMIT 50"),
    ]);
    const od = odr.results[0], dn = dnr.results[0];
    return json({ ok: true, today, tasks: tk.results, reviews_due: rv.results, overdue: od, done_unbilled: dn.n, texts: texts.results, follow_contacts: fc.results, follow_jobs: fj.results, new_leads: nl.results, upcoming: up.results, money: money.results[0], counts: counts.results[0] });
  }

  if (res === 'texting') {
    if (isTech) return deny();
    if (m === 'GET') {
      const rows = await db.prepare("SELECT key, value FROM settings WHERE key IN ('tw_sid','tw_from','tw_forward','tw_token')").all();
      const s = {}; rows.results.forEach((r) => { s[r.key] = r.value; });
      return json({ ok: true, configured: !!(s.tw_sid && s.tw_token && s.tw_from), sid_end: s.tw_sid ? s.tw_sid.slice(-4) : '', from: s.tw_from || '', forward: s.tw_forward || '' });
    }
    if (m === 'PUT') {
      if (!isOwner) return json({ ok: false, error: 'Only the owner can change the texting setup.' }, 403);
      const sid = oneLine(body.sid, 64), token = oneLine(body.token, 128), from = e164(body.from), fwd = body.forward ? e164(body.forward) : null;
      if (body.forward && !fwd) return json({ ok: false, error: 'The forward-to number does not look right.' }, 400);
      if (!from) return json({ ok: false, error: 'Add your Twilio phone number.' }, 400);
      const cur = await twilioConf(db, env);
      const conf = { sid: sid || (cur && cur.sid), token: token || (cur && cur.token), from, forward: fwd };
      if (!/^AC[0-9a-fA-F]{32}$/.test(conf.sid || '')) return json({ ok: false, error: 'The Account SID starts with AC and is 34 characters.' }, 400);
      if (!/^[0-9a-fA-F]{32}$/.test(conf.token || '')) return json({ ok: false, error: 'The Auth Token is 32 letters and numbers.' }, 400);
      // Check the keys and the number, then point the number's texts and calls at the CRM.
      let nums;
      try { nums = await twilio(conf, '/IncomingPhoneNumbers.json', { PhoneNumber: from }, 'GET'); }
      catch (e) { return json({ ok: false, error: 'Twilio did not accept those keys. Check the Account SID and Auth Token.' }, 400); }
      const n = nums.incoming_phone_numbers && nums.incoming_phone_numbers[0];
      if (!n) return json({ ok: false, error: 'That number is not in this Twilio account.' }, 400);
      try {
        await twilio(conf, `/IncomingPhoneNumbers/${n.sid}.json`, { SmsUrl: url.origin + '/crm/twilio/sms', SmsMethod: 'POST', VoiceUrl: url.origin + '/crm/twilio/voice', VoiceMethod: 'POST' });
      } catch (e) { return json({ ok: false, error: 'The keys work, but I could not point the number at the CRM: ' + e.message }, 400); }
      // Messaging Services can override the number's own text webhook; tell them to use the number's.
      // Carriers only pass texts from a number that sits in the approved campaign's messaging service.
      let warn = '';
      try {
        const auth = { Authorization: 'Basic ' + btoa(conf.sid + ':' + conf.token) };
        const sv = await fetch('https://messaging.twilio.com/v1/Services?PageSize=20', { headers: auth }).then((r) => r.json()).catch(() => ({}));
        let inService = false, checked = false;
        for (const svc of (sv.services || [])) {
          await fetch(`https://messaging.twilio.com/v1/Services/${svc.sid}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ UseInboundWebhookOnNumber: 'true' }) }).catch(() => {});
          const pn = await fetch(`https://messaging.twilio.com/v1/Services/${svc.sid}/PhoneNumbers?PageSize=50`, { headers: auth }).then((r) => r.json()).catch(() => null);
          if (pn && Array.isArray(pn.phone_numbers)) { checked = true; if (pn.phone_numbers.some((x) => x.phone_number === from || x.sid === n.sid)) inService = true; }
        }
        if (checked && !inService) warn = 'Your number is not in your Twilio messaging service yet, so carriers may block texts. In Twilio, open Messaging, then Services, pick your service, open Sender Pool and add this number.';
      } catch {}
      const sealed = await seal(db, env, conf.token);
      await db.batch([['tw_sid', conf.sid], ['tw_token', sealed], ['tw_from', from], ['tw_forward', fwd || '']].map(([k, v]) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, v)));
      return json({ ok: true, warn });
    }
    if (m === 'DELETE') {
      if (!isOwner) return deny();
      await db.prepare("DELETE FROM settings WHERE key IN ('tw_sid','tw_token','tw_from','tw_forward')").run();
      return json({ ok: true });
    }
  }

  if (res === 'inbox' && m === 'GET') {
    if (isTech) return deny();
    const biz = bizParam(url);
    const rows = await db.prepare(`SELECT ${MSG_COLS}, c.name, c.company, c.phone, c.business, c.sms_opt_in,
        (SELECT COUNT(*) FROM messages u WHERE u.contact_id = m.contact_id AND u.direction = 'in' AND u.read_at IS NULL) AS unread,
        (SELECT COUNT(*) FROM messages d WHERE d.contact_id = m.contact_id AND d.status = 'draft') AS drafts
      FROM messages m JOIN contacts c ON c.id = m.contact_id
      WHERE m.id IN (SELECT MAX(id) FROM messages GROUP BY contact_id) AND (?1 IS NULL OR c.business = ?1)
      ORDER BY m.id DESC LIMIT 200`).bind(biz).all();
    return json({ ok: true, threads: rows.results, texting: !!(await twilioConf(db, env)) });
  }

  if (res === 'media' && id && m === 'GET') {
    if (isTech) return deny();
    const row = await db.prepare('SELECT url, mime FROM msg_media WHERE id = ?').bind(id).first();
    const conf = await twilioConf(db, env);
    if (!row || !twilioMediaOk(row.url, conf)) return text('Not found', 'text/plain', 404);
    const r = await fetch(row.url, { headers: { Authorization: 'Basic ' + btoa(conf.sid + ':' + conf.token) }, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (!r || !r.ok) return text('That photo could not be loaded from Twilio.', 'text/plain', 404);
    const type = r.headers.get('content-type') || row.mime || 'application/octet-stream';
    const safe = /^(image\/(jpeg|png|gif|webp|heic|heif)|video\/(mp4|3gpp|quicktime)|application\/pdf)$/i.test(type) ? type : 'application/octet-stream';
    return new Response(r.body, { headers: withSec({ 'Content-Type': safe, 'Cache-Control': 'private, max-age=86400', 'Content-Disposition': safe.startsWith('application/octet') ? 'attachment' : 'inline' }) });
  }
  if (res === 'messages') {
    if (isTech) return deny();
    if (!id && m === 'GET') {
      const cid = /^\d+$/.test(url.searchParams.get('contact_id') || '') ? Number(url.searchParams.get('contact_id')) : null;
      if (!cid) return json({ ok: false, error: 'Bad request' }, 400);
      const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(cid).first();
      if (!c) return json({ ok: false, error: 'Not found' }, 404);
      const rows = await db.prepare(`SELECT ${MSG_COLS} FROM messages m WHERE m.contact_id = ? ORDER BY m.id LIMIT 500`).bind(cid).all();
      const conf = await twilioConf(db, env);
      const attach = async () => {
        const med = await db.prepare('SELECT x.id, x.message_id FROM msg_media x JOIN messages m ON m.id = x.message_id WHERE m.contact_id = ? ORDER BY x.id').bind(cid).all();
        const by = {}; med.results.forEach((x) => { (by[x.message_id] = by[x.message_id] || []).push(x.id); });
        rows.results.forEach((r) => { r.media = by[r.id] || []; });
      };
      await attach();
      if (conf && await backfillMedia(db, conf, rows.results)) await attach();
      await db.prepare("UPDATE messages SET read_at = datetime('now') WHERE contact_id = ? AND direction = 'in' AND read_at IS NULL").bind(cid).run();
      return json({ ok: true, contact: c, messages: rows.results, texting: !!(await twilioConf(db, env)) });
    }
    if (!id && m === 'POST') {
      const cid = Number(body.contact_id) || 0;
      const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(cid).first();
      try { await sendSms(db, env, url.origin, user, c, body.body); } catch (e) { return json({ ok: false, error: e.message }, 400); }
      return json({ ok: true });
    }
    if (id) {
      const msg = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first();
      if (!msg) return json({ ok: false, error: 'Not found' }, 404);
      if (sub === 'send' && m === 'POST' && msg.status === 'draft') {
        const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(msg.contact_id).first();
        const text = clip(body.body || msg.body, msg.channel === 'email' ? 8000 : 1500);
        if (msg.channel === 'email') {
          await db.batch([
            db.prepare("UPDATE messages SET status = 'sent', body = ?, author = ? WHERE id = ?").bind(text, user.name || user.username, id),
            db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, ?, 'email_draft')").bind(msg.contact_id, 'Subject: ' + (msg.subject || '') + '\n\n' + text, user.name || user.username),
          ]);
          return json({ ok: true, email: c && c.email, subject: msg.subject || '', body: text });
        }
        try { await sendSms(db, env, url.origin, user, c, text); } catch (e) { return json({ ok: false, error: e.message }, 400); }
        await db.prepare('DELETE FROM messages WHERE id = ?').bind(id).run();
        return json({ ok: true });
      }
      if (!sub && m === 'DELETE' && msg.status === 'draft') { await db.prepare('DELETE FROM messages WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    }
  }

  if (res === 'calls' && m === 'POST') {
    if (isTech) return deny();
    const conf = await twilioConf(db, env);
    if (!conf || !conf.forward) return json({ ok: false, error: 'Add your Twilio number and your cell in Settings to call from the business number.' }, 400);
    const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(Number(body.contact_id) || 0).first();
    if (!c || !e164(c.phone)) return json({ ok: false, error: 'There is no US phone number on this record.' }, 400);
    try { await twilio(conf, '/Calls.json', { To: conf.forward, From: conf.from, Url: url.origin + '/crm/twilio/bridge?to=' + encodeURIComponent(e164(c.phone)) }); }
    catch (e) { return json({ ok: false, error: e.message }, 400); }
    await db.prepare("INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, ?, 'call_out')").bind(c.id, 'Called ' + c.phone + ' from the business number.', user.name || user.username).run();
    return json({ ok: true });
  }

  if (res === 'campaigns') {
    if (isTech) return deny();
    const audience = (f) => {
      const where = ["sms_opt_in = 1", "phone IS NOT NULL", "phone <> ''"], args = [];
      if (BUSINESSES.includes(f.business)) { where.push('business = ?'); args.push(f.business); }
      if (f.kind === 'lead' || f.kind === 'customer') { where.push('kind = ?'); args.push(f.kind); }
      if (f.trade) { where.push('service = ?'); args.push(oneLine(f.trade, 60)); }
      return { where: where.join(' AND '), args };
    };
    if (!id && m === 'GET') {
      const rows = await db.prepare('SELECT id, name, body, filters, status, total, sent, skipped, created_at FROM campaigns ORDER BY id DESC LIMIT 100').all();
      const optin = await db.prepare("SELECT COUNT(CASE WHEN sms_opt_in = 1 THEN 1 END) AS yes, COUNT(CASE WHEN sms_opt_in = 0 THEN 1 END) AS stopped FROM contacts").first();
      return json({ ok: true, campaigns: rows.results, optin });
    }
    if (!id && m === 'POST') {
      const name = oneLine(body.name, 80), text = clip(body.body, 600);
      if (!name || !text) return json({ ok: false, error: 'Give the campaign a name and a message.' }, 400);
      const f = { business: body.business || '', kind: body.kind || '', trade: oneLine(body.trade, 60) };
      const a = audience(f);
      const n = await db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE ${a.where}`).bind(...a.args).first();
      const r = await db.prepare("INSERT INTO campaigns (name, body, filters, status, total, created_by) VALUES (?, ?, ?, 'draft', ?, ?)").bind(name, text, JSON.stringify(f), n.n, user.id).run();
      return json({ ok: true, id: r.meta.last_row_id });
    }
    if (id) {
      const cp = await db.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
      if (!cp) return json({ ok: false, error: 'Not found' }, 404);
      const f = JSON.parse(cp.filters || '{}'), a = audience(f);
      const left = `SELECT ${CONTACT_COLS} FROM contacts WHERE ${a.where} AND id NOT IN (SELECT contact_id FROM messages WHERE campaign_id = ?)`;
      if (!sub && m === 'GET') {
        const [list, n] = await db.batch([db.prepare(left + ' ORDER BY name LIMIT 30').bind(...a.args, id), db.prepare(`SELECT COUNT(*) AS n FROM (${left})`).bind(...a.args, id)]);
        return json({ ok: true, campaign: cp, remaining: n.results[0].n, preview: list.results.map((c) => ({ id: c.id, name: c.name, phone: c.phone })), texting: !!(await twilioConf(db, env)) });
      }
      if (sub === 'send' && m === 'POST') {
        if (!isOwner) return json({ ok: false, error: 'Only the owner can send a campaign.' }, 403);
        if (cp.status === 'done') return json({ ok: true, sent: 0, remaining: 0 });
        const batch = await db.prepare(left + ' ORDER BY id LIMIT 30').bind(...a.args, id).all();
        let sent = 0, skipped = 0;
        for (const c of batch.results) {
          const first = String(c.name || '').split(' ')[0];
          let text = cp.body.replace(/\{first_name\}/g, first || 'there');
          if (!/\bstop\b/i.test(text)) text += ' Reply STOP to opt out.';
          try { await sendSms(db, env, url.origin, user, c, text, id); sent++; }
          catch (e) { skipped++; await db.prepare("INSERT INTO messages (contact_id, channel, direction, status, body, campaign_id, error, author) VALUES (?, 'sms', 'out', 'skipped', ?, ?, ?, ?)").bind(c.id, text, id, oneLine(e.message, 200), user.name || user.username).run(); }
        }
        const n = await db.prepare(`SELECT COUNT(*) AS n FROM (${left})`).bind(...a.args, id).first();
        await db.prepare("UPDATE campaigns SET sent = sent + ?, skipped = skipped + ?, status = ? WHERE id = ?").bind(sent, skipped, n.n ? 'sending' : 'done', id).run();
        return json({ ok: true, sent, skipped, remaining: n.n });
      }
      if (!sub && m === 'DELETE' && cp.status === 'draft') { await db.prepare('DELETE FROM campaigns WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    }
  }

  if (res === 'settings') {
    if (isTech) return deny();
    if (m === 'GET') {
      const r = await db.prepare("SELECT key, value FROM settings WHERE key IN ('pay_instructions','review_link')").all();
      const g = (k) => { const x = r.results.find((y) => y.key === k); return x ? x.value : ''; };
      return json({ ok: true, pay_instructions: g('pay_instructions'), review_link: g('review_link') });
    }
    if (m === 'PUT') {
      if ('review_link' in body) {
        const rl = oneLine(body.review_link, 500);
        if (rl && !/^https:\/\/[^\s<>"']+$/.test(rl)) return json({ ok: false, error: 'The review link has to start with https://' }, 400);
        await db.prepare("INSERT INTO settings (key, value) VALUES ('review_link', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(rl).run();
      }
      if ('pay_instructions' in body) await db.prepare("INSERT INTO settings (key, value) VALUES ('pay_instructions', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(clip(body.pay_instructions, 1000)).run();
      return json({ ok: true });
    }
  }

  if (res === 'payments') {
    if (isTech) return deny();
    if (!id && m === 'GET') {
      const rows = await db.prepare("SELECT p.*, c.name AS contact_name, i.number AS invoice_number, i.total AS invoice_total FROM payments p LEFT JOIN contacts c ON c.id = p.contact_id LEFT JOIN invoices i ON i.id = p.invoice_id WHERE p.status = 'unconfirmed' ORDER BY p.id DESC LIMIT 50").all();
      return json({ ok: true, payments: rows.results });
    }
    if (id && m === 'POST') {
      const p = await db.prepare("SELECT * FROM payments WHERE id = ? AND status = 'unconfirmed'").bind(id).first();
      if (!p) return json({ ok: false, error: 'Not found' }, 404);
      if (sub === 'ignore') { await db.prepare("UPDATE payments SET status = 'ignored' WHERE id = ?").bind(id).run(); return json({ ok: true }); }
      if (sub === 'confirm') {
        const invId = Number(body.invoice_id) || p.invoice_id;
        const inv = invId && await db.prepare("SELECT id, number, job_id, contact_id, total, status FROM invoices WHERE id = ?").bind(invId).first();
        if (!inv || inv.status === 'void' || inv.status === 'cancelled') return json({ ok: false, error: 'Pick the invoice this payment is for.' }, 400);
        await db.batch([
          db.prepare("UPDATE payments SET status = 'confirmed', invoice_id = ? WHERE id = ?").bind(inv.id, id),
          db.prepare("UPDATE invoices SET status = 'paid', paid_method = ?, paid_at = COALESCE(paid_at, datetime('now')), sent_at = COALESCE(sent_at, datetime('now')), updated_at = datetime('now') WHERE id = ?").bind(PAY_METHODS.includes(p.source) ? p.source : 'Zelle', inv.id),
          db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(inv.contact_id, inv.job_id, `Invoice ${inv.number} paid by ${p.source} (${money2(p.amount)} from ${p.sender || 'unknown sender'}${p.paid_on ? ' on ' + p.paid_on : ''}).`, user.name || user.username),
        ]);
        if (inv.job_id) await db.prepare("UPDATE jobs SET status = 'paid', updated_at = datetime('now') WHERE id = ? AND NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = ? AND status IN ('draft','sent'))").bind(inv.job_id, inv.job_id).run();
        return json({ ok: true });
      }
    }
  }

  if (res === 'photo' && id && m === 'GET') {
    const ph = await db.prepare('SELECT p.mime, p.data, p.job_id FROM job_photos p WHERE p.id = ?').bind(id).first();
    if (!ph || (isTech && !(await techJob(ph.job_id)))) return json({ ok: false, error: 'Not found' }, 404);
    return new Response(unb64(ph.data), { headers: withSec({ 'Content-Type': ph.mime || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' }) });
  }
  if (res === 'leadphoto' && id && m === 'GET') {
    const ph = await db.prepare('SELECT mime, data, contact_id FROM lead_photos WHERE id = ?').bind(id).first();
    if (!ph || (isTech && !(await techContact(ph.contact_id)))) return json({ ok: false, error: 'Not found' }, 404);
    return new Response(unb64(ph.data), { headers: withSec({ 'Content-Type': ph.mime || 'image/jpeg', 'Cache-Control': 'private, max-age=86400' }) });
  }
  if (res === 'ads') {
    if (isTech) return deny();
    const adFields = (d) => {
      const f = {}, num = (v) => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null; };
      const one = (k, n) => { if (k in d) f[k] = orNull(oneLine(d[k], n)); };
      one('name', 120); one('service', 60); one('goal', 40); one('area', 200); one('audience', 600); one('headline', 80); one('description', 120); one('cta', 30);
      if ('business' in d) f.business = BUSINESSES.includes(d.business) ? d.business : null;
      if ('primary_text' in d) f.primary_text = orNull(clip(d.primary_text, 1500));
      if ('notes' in d) f.notes = orNull(clip(d.notes, 1500));
      if ('budget_day' in d) f.budget_day = num(d.budget_day);
      if ('spend' in d) f.spend = num(d.spend);
      if ('leads' in d) { const n = parseInt(d.leads, 10); f.leads = Number.isFinite(n) && n >= 0 ? n : null; }
      if ('start_date' in d) f.start_date = dateOrNull(d.start_date);
      if ('end_date' in d) f.end_date = dateOrNull(d.end_date);
      if ('status' in d) f.status = ['idea', 'ready', 'running', 'paused', 'done'].includes(d.status) ? d.status : 'idea';
      return f;
    };
    if (!id && m === 'GET') {
      const rows = await db.prepare("SELECT a.*, (SELECT COUNT(*) FROM contacts c WHERE (c.source LIKE '%acebook%' OR c.source LIKE '%Meta%' OR c.source LIKE '%nstagram%') AND (a.start_date IS NULL OR c.created_at >= a.start_date) AND (a.end_date IS NULL OR c.created_at <= a.end_date || ' 23:59:59') AND (a.business IS NULL OR c.business = a.business)) AS crm_leads FROM ad_campaigns a ORDER BY CASE a.status WHEN 'running' THEN 0 WHEN 'ready' THEN 1 WHEN 'idea' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, a.id DESC LIMIT 100").all();
      return json({ ok: true, ads: rows.results });
    }
    if (!id && m === 'POST') {
      const f = adFields({ status: 'idea', ...body });
      if (!f.name) return json({ ok: false, error: 'Give the campaign a name.' }, 400);
      f.created_by = user.id;
      return json({ ok: true, id: await insert(db, 'ad_campaigns', f) });
    }
    if (id && !sub && m === 'GET') {
      const a = await db.prepare('SELECT * FROM ad_campaigns WHERE id = ?').bind(id).first();
      return a ? json({ ok: true, ad: a }) : json({ ok: false, error: 'Not found' }, 404);
    }
    if (id && !sub && m === 'PUT') { const f = adFields(body); if ('name' in f && !f.name) return json({ ok: false, error: 'Give the campaign a name.' }, 400); await update(db, 'ad_campaigns', id, f); return json({ ok: true }); }
    if (id && !sub && m === 'DELETE') { await db.prepare('DELETE FROM ad_campaigns WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    if (id && sub === 'write' && m === 'POST') {
      const a = await db.prepare('SELECT * FROM ad_campaigns WHERE id = ?').bind(id).first();
      if (!a) return json({ ok: false, error: 'Not found' }, 404);
      if (!env.AI) return json({ ok: false, error: 'Jarvis is not switched on yet.' }, 503);
      const sys = `You write Facebook and Instagram ads for J&J Coastal Complete, a small local business in Madeira Beach, Florida owned by Jaden Meadows. Write like a real local tradesman: plain, friendly, specific, no hype, no fake claims, no made-up reviews, discounts or guarantees unless the brief gives them. Follow Meta ad rules: no personal attributes ("Are you..."), no before-and-after body claims. Reply with ONLY JSON: {"variants":[{"headline":"max 40 chars","primary_text":"2 to 4 short lines","description":"max 30 chars","cta":"Get quote|Call now|Send message|Learn more|Book now"}]} with 3 variants.\n\n${KNOWLEDGE}`;
      const u = `Brief:\nBusiness: ${a.business || 'J&J Coastal'}\nService: ${a.service || ''}\nGoal: ${a.goal || 'leads'}\nArea: ${a.area || 'Pinellas County beaches'}\nWho it is for: ${a.audience || ''}\nJaden's notes: ${oneLine(body.notes || a.notes || '', 600)}`;
      let out; try { out = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages: [{ role: 'system', content: sys }, { role: 'user', content: u }], max_tokens: 900, temperature: 0.6, response_format: { type: 'json_object' } }); } catch { return json({ ok: false, error: 'Jarvis could not write it just now. Try again in a minute.' }, 424); }
      let v = []; try { const r = typeof out.response === 'string' ? JSON.parse(out.response) : out.response; v = (r && r.variants) || []; } catch {}
      v = v.slice(0, 3).map((x) => ({ headline: oneLine(x.headline, 80), primary_text: clip(x.primary_text, 1500), description: oneLine(x.description, 120), cta: oneLine(x.cta, 30) })).filter((x) => x.headline || x.primary_text);
      if (!v.length) return json({ ok: false, error: 'Jarvis could not write it just now. Try again.' }, 424);
      return json({ ok: true, variants: v });
    }
  }

  if (res === 'transcribe' && m === 'POST') {
    const b64s = String(body.audio || '');
    if (!b64s || b64s.length > 7000000 || !/^[A-Za-z0-9+/=]+$/.test(b64s)) return json({ ok: false, error: 'That recording was too long. Try a shorter one.' }, 400);
    if (!env.AI) return json({ ok: false, error: 'Voice typing is not switched on yet.' }, 503);
    try {
      const out = await env.AI.run('@cf/openai/whisper', { audio: [...unb64(b64s)] });
      return json({ ok: true, text: clip(out && out.text, 4000) });
    } catch { return json({ ok: false, error: 'Could not hear that. Try again.' }, 424); }
  }
  if (res === 'tasks') {
    const mine = isTech ? ' AND t.created_by = ' + Number(user.id) : '';
    if (!id && m === 'GET') {
      const rows = await db.prepare(`SELECT t.id, t.title, t.due_date, t.contact_id, t.job_id, t.done_at, t.created_at, c.name AS contact_name FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE (t.done_at IS NULL OR t.done_at >= datetime('now','-1 day'))${mine} ORDER BY t.done_at IS NOT NULL, CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date, t.id LIMIT 200`).all();
      return json({ ok: true, tasks: rows.results });
    }
    if (!id && m === 'POST') {
      const title = oneLine(body.title, 200);
      if (!title) return json({ ok: false, error: 'Write the task first.' }, 400);
      const cid = /^\d+$/.test(String(body.contact_id || '')) ? Number(body.contact_id) : null;
      const r = await db.prepare('INSERT INTO tasks (title, due_date, contact_id, created_by) VALUES (?, ?, ?, ?)').bind(title, dateOrNull(body.due_date), cid, user.id).run();
      return json({ ok: true, id: r.meta.last_row_id });
    }
    if (id) {
      const t = await db.prepare('SELECT id, created_by FROM tasks WHERE id = ?').bind(id).first();
      if (!t || (isTech && t.created_by !== user.id)) return json({ ok: false, error: 'Not found' }, 404);
      if (m === 'PUT') {
        const f = {};
        if ('done' in body) f.done_at = body.done ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null;
        if ('title' in body) { f.title = oneLine(body.title, 200); if (!f.title) return json({ ok: false, error: 'Write the task first.' }, 400); }
        if ('due_date' in body) f.due_date = dateOrNull(body.due_date);
        const keys = Object.keys(f);
        if (keys.length) await db.prepare(`UPDATE tasks SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...keys.map((k) => f[k]), id).run();
        return json({ ok: true });
      }
      if (m === 'DELETE') { await db.prepare('DELETE FROM tasks WHERE id = ?').bind(id).run(); return json({ ok: true }); }
    }
  }

  if (res === 'location') {
    if (idStr === 'consent' && m === 'POST') {
      await db.prepare('UPDATE users SET loc_consent_at = ? WHERE id = ?').bind(body.agree ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null, user.id).run();
      if (!body.agree) await db.prepare('DELETE FROM user_locations WHERE user_id = ?').bind(user.id).run();
      return json({ ok: true });
    }
    if (!idStr && m === 'GET') {
      const u = await db.prepare('SELECT loc_consent_at FROM users WHERE id = ?').bind(user.id).first();
      const open = await db.prepare('SELECT t.job_id, j.title FROM time_entries t JOIN jobs j ON j.id = t.job_id WHERE t.user_id = ? AND t.ended_at IS NULL').bind(user.id).first();
      return json({ ok: true, consent: !!(u && u.loc_consent_at), clocked_in: open || null });
    }
    if (!idStr && m === 'POST') {
      const lat = Number(body.lat), lng = Number(body.lng), acc = Number(body.acc) || null;
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return json({ ok: false, error: 'Bad request' }, 400);
      const u = await db.prepare('SELECT loc_consent_at FROM users WHERE id = ?').bind(user.id).first();
      const open = await db.prepare('SELECT job_id FROM time_entries WHERE user_id = ? AND ended_at IS NULL').bind(user.id).first();
      if (!u || !u.loc_consent_at || !open) { await db.prepare('DELETE FROM user_locations WHERE user_id = ?').bind(user.id).run(); return json({ ok: true, tracking: false }); }
      await db.prepare("INSERT INTO user_locations (user_id, lat, lng, acc, job_id, at) VALUES (?, ?, ?, ?, ?, datetime('now')) ON CONFLICT(user_id) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, acc = excluded.acc, job_id = excluded.job_id, at = excluded.at")
        .bind(user.id, Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5, acc, open.job_id).run();
      try { await updateEta(db, env, open.job_id, user.id, lat, lng); } catch {}
      return json({ ok: true, tracking: true });
    }
  }
  if (res === 'mailin') {
    if (!isOwner) return deny();
    if (!idStr && m === 'GET') { await processInbox(db, (msg) => notifyOffice(db, env, msg)).catch(() => 0); return json({ ok: true, address: MAIL_ADDR, ...(await mailStatus(db)) }); }
    if (idStr === 'seen' && m === 'POST') { await db.prepare("DELETE FROM settings WHERE key = 'mail_confirm'").run(); return json({ ok: true }); }
  }
  if (res === 'push') {
    if (isTech) return deny();
    if (!idStr && m === 'GET') {
      const v = await vapidKeys(db, env);
      const n = await db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').bind(user.id).first();
      return json({ ok: true, key: v.pub, subs: n.n });
    }
    if (!idStr && m === 'POST') {
      const ep = String(body.endpoint || ''), k = body.keys || {};
      if (!/^https:\/\/[a-z0-9.-]+\//i.test(ep) || ep.length > 1000 || !k.p256dh || !k.auth) return json({ ok: false, error: 'Bad request' }, 400);
      await db.prepare("INSERT INTO push_subs (user_id, endpoint, p256dh, auth, ua) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth").bind(user.id, ep, oneLine(k.p256dh, 200), oneLine(k.auth, 100), oneLine(req.headers.get('User-Agent') || '', 200)).run();
      return json({ ok: true });
    }
    if (idStr === 'remove' && m === 'POST') {
      await db.prepare('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?').bind(user.id, String(body.endpoint || '')).run();
      return json({ ok: true });
    }
    if (idStr === 'test' && m === 'POST') {
      const r = await pushTo(db, env, 'SELECT * FROM push_subs WHERE user_id = ?', [user.id], { title: 'J&J CRM', body: 'Alerts are on. New texts and requests will show up here.', url: '/crm/' });
      return json({ ok: true, sent: r });
    }
  }
  if (res === 'textaddr') {
    if (isTech) return deny();
    if (!idStr && m === 'GET') {
      const cid = Number(url.searchParams.get('contact_id')) || null;
      const rows = await db.prepare(`SELECT a.*, c.name AS contact_name, c.phone AS contact_phone, c.sms_opt_in FROM text_addresses a JOIN contacts c ON c.id = a.contact_id WHERE ${cid ? 'a.contact_id = ?1' : "a.created_at >= datetime('now','-2 days')"} ORDER BY a.id DESC LIMIT 20`).bind(...(cid ? [cid] : [])).all();
      const out = [];
      for (const r of rows.results) out.push({ ...r, eta: r.lat != null ? await etaOptions(db, env, { lat: r.lat, lng: r.lng }) : [] });
      const auto = await db.prepare("SELECT value FROM settings WHERE key = 'eta_auto'").first();
      return json({ ok: true, addresses: out, auto: !!(auto && auto.value === '1') });
    }
    if (idStr === 'auto' && m === 'PUT') {
      if (!isOwner) return deny();
      await setKV(db, 'eta_auto', body.on ? '1' : '0').run();
      return json({ ok: true });
    }
    if (id && sub === 'job' && m === 'POST') {
      const a = await db.prepare('SELECT a.*, c.business, c.name AS contact_name FROM text_addresses a JOIN contacts c ON c.id = a.contact_id WHERE a.id = ?').bind(id).first();
      if (!a) return json({ ok: false, error: 'Not found' }, 404);
      if (a.job_id) return json({ ok: true, id: a.job_id });
      const jid = await insert(db, 'jobs', { contact_id: a.contact_id, title: 'Service call: ' + (a.contact_name || 'text request'), status: 'scheduled', scheduled_for: todayET(), location: a.address, business: a.business || 'J&J Coastal', details: 'From their text: ' + clip(a.text || '', 500) });
      await db.batch([
        db.prepare('UPDATE text_addresses SET job_id = ? WHERE id = ?').bind(jid, id),
        db.prepare('UPDATE jobs SET geo_lat = ?, geo_lng = ?, geo_for = ? WHERE id = ?').bind(a.lat, a.lng, a.address, jid),
      ]);
      return json({ ok: true, id: jid });
    }
  }
  if (res === 'tracker' && m === 'GET') {
    if (isTech) return deny();
    const today = todayET();
    const [jobs, people] = await db.batch([
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE (j.scheduled_for = ?1 AND j.status IN ('scheduled','in_progress','done')) OR (j.enroute_at IS NOT NULL AND j.enroute_at >= datetime('now','-18 hours')) ORDER BY CASE WHEN j.enroute_at IS NOT NULL AND j.arrived_at IS NULL THEN 0 WHEN j.status = 'done' THEN 2 ELSE 1 END, j.start_time, j.id`).bind(today),
      db.prepare(`SELECT u.id, COALESCE(u.name, u.username) AS name, u.loc_consent_at, l.lat, l.lng, l.at, t.job_id AS clock_job FROM users u LEFT JOIN time_entries t ON t.user_id = u.id AND t.ended_at IS NULL LEFT JOIN user_locations l ON l.user_id = u.id AND t.id IS NOT NULL ORDER BY u.id`),
    ]);
    const routes = !!(await db.prepare("SELECT value FROM settings WHERE key = 'google_key'").first());
    return json({ ok: true, jobs: jobs.results, people: people.results, routes });
  }
  // One Google map with a pin for each job this week and each tech on the clock. The key stays on the server.
  if (res === 'team-map' && idStr === 'img' && m === 'GET') {
    if (isTech) return deny();
    const key = await googleKey(db, env);
    if (!key) return text('', 'text/plain', 404);
    const ck = 'maps_static_' + todayET().slice(0, 7);
    const used = Number(((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(ck).first()) || {}).value || 0);
    if (used >= 9000) return text('', 'text/plain', 404);
    const today = todayET();
    const jobs = (await db.prepare(`SELECT ${JOB_COLS}, j.geo_for FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for BETWEEN ? AND ? AND j.status IN ('scheduled','in_progress','done') ORDER BY j.scheduled_for, j.start_time LIMIT 15`).bind(today, addDays(today, 6)).all()).results;
    const marks = [];
    for (const [i, jb] of jobs.entries()) {
      const g = await geocodeJob(db, jb, env).catch(() => null);
      if (g) marks.push('markers=' + encodeURIComponent('color:' + (jb.scheduled_for === today ? 'red' : 'orange') + '|label:' + (i < 9 ? String(i + 1) : 'J') + '|' + g.lat.toFixed(5) + ',' + g.lng.toFixed(5)));
    }
    const techs = (await db.prepare('SELECT l.lat, l.lng FROM user_locations l JOIN time_entries t ON t.user_id = l.user_id AND t.ended_at IS NULL').all()).results;
    for (const t of techs) if (t.lat != null) marks.push('markers=' + encodeURIComponent('color:blue|label:T|' + Number(t.lat).toFixed(5) + ',' + Number(t.lng).toFixed(5)));
    const base = await baseSpot(db, env).catch(() => null);
    if (base) marks.push('markers=' + encodeURIComponent('color:green|label:H|' + base.lat.toFixed(5) + ',' + base.lng.toFixed(5)));
    if (!marks.length) return text('', 'text/plain', 404);
    await setKV(db, ck, String(used + 1)).run();
    const r = await fetch('https://maps.googleapis.com/maps/api/staticmap?size=640x420&scale=2&maptype=roadmap&' + marks.join('&') + '&key=' + encodeURIComponent(key), { signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (!r || !r.ok || !/^image\//.test(r.headers.get('content-type') || '')) {
      await setKV(db, 'google_last_error', new Date().toISOString().slice(0, 16) + ' staticmap ' + (r ? r.status : 0)).run().catch(() => {});
      return text('', 'text/plain', 404);
    }
    return new Response(r.body, { headers: withSec({ 'Content-Type': r.headers.get('content-type'), 'Cache-Control': 'private, no-store' }) });
  }
  if (res === 'team-map' && m === 'GET') {
    if (isTech) return deny();
    const today = todayET();
    const [people, jobs] = await db.batch([
      db.prepare(`SELECT u.id, COALESCE(u.name, u.username) AS name, CASE WHEN u.id = (SELECT MIN(id) FROM users) THEN 'owner' ELSE u.role END AS role, u.loc_consent_at, l.lat, l.lng, l.acc, l.at, l.job_id, t.job_id AS clock_job, t.started_at, j.title AS job_title
        FROM users u LEFT JOIN time_entries t ON t.user_id = u.id AND t.ended_at IS NULL LEFT JOIN user_locations l ON l.user_id = u.id AND t.id IS NOT NULL LEFT JOIN jobs j ON j.id = t.job_id ORDER BY u.id`),
      db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for = ? AND j.status IN ('scheduled','in_progress','done') ORDER BY j.start_time`).bind(today),
    ]);
    return json({ ok: true, people: people.results, jobs: jobs.results });
  }

  // Address suggestions while typing (Google Places Autocomplete). Off until the Google key is saved,
  // and stops at the monthly free amount so it never costs anything.
  if (res === 'places' && idStr === 'suggest' && m === 'GET') {
    const q = oneLine(url.searchParams.get('q'), 120);
    if (q.length < 4) return json({ ok: true, list: [] });
    const key = await googleKey(db, env);
    if (!key) return json({ ok: true, list: [], off: true });
    const ck = 'places_ac_' + todayET().slice(0, 7);
    const used = Number(((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(ck).first()) || {}).value || 0);
    if (used >= PLACES_AC_FREE) return json({ ok: true, list: [], capped: true });
    await setKV(db, ck, String(used + 1)).run();
    try {
      const r = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'suggestions.placePrediction.text' },
        body: JSON.stringify({ input: q, includedRegionCodes: ['us'], locationBias: { circle: { center: { latitude: 27.7976, longitude: -82.7973 }, radius: 50000 } } }),
      });
      const d = await r.json().catch(() => ({}));
      const list = (d.suggestions || []).map((x) => x.placePrediction && x.placePrediction.text && x.placePrediction.text.text).filter(Boolean).slice(0, 5).map((t) => oneLine(t, 200));
      return json({ ok: true, list });
    } catch { return json({ ok: true, list: [] }); }
  }
  if (res === 'scout') {
    if (isTech) return deny();
    const month = todayET().slice(0, 7), countKey = 'scout_count_' + month;
    const used = Number(((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(countKey).first()) || {}).value || 0);
    if (!idStr && m === 'GET') return json({ ok: true, connected: !!(await googleKey(db, env)), used, free: SCOUT_FREE });
    if (!idStr && m === 'PUT') {
      if (!isOwner) return json({ ok: false, error: 'Only the owner can connect Google.' }, 403);
      const key = oneLine(body.key, 120);
      if (!/^AIza[0-9A-Za-z_-]{20,}$/.test(key)) return json({ ok: false, error: 'Paste the API key from Google Cloud. It starts with AIza.' }, 400);
      const t = await placesSearch(key, { textQuery: 'hardware store in Madeira Beach, Florida', pageSize: 1 });
      if (!t.ok) await setKV(db, 'google_last_error', new Date().toISOString().slice(0, 16) + ' ' + t.status + ' ' + oneLine(String(t.error || '').replace(/AIza[0-9A-Za-z_-]+/g, '[key]'), 300)).run().catch(() => {});
      if (!t.ok) return json({ ok: false, error: 'Google did not accept that key: ' + (t.error || 'try again') + '. Check that Places API (New) is turned on and billing is linked.' }, 400);
      await db.batch([setKV(db, 'google_key', await seal(db, env, key)), setKV(db, countKey, String(used + 1))]);
      return json({ ok: true });
    }
    if (!idStr && m === 'DELETE') { if (!isOwner) return deny(); await db.prepare("DELETE FROM settings WHERE key = 'google_key'").run(); return json({ ok: true }); }
    if (idStr === 'search' && m === 'POST') {
      const key = await googleKey(db, env);
      if (!key) return json({ ok: false, error: 'Connect Google in Settings first.' }, 400);
      if (used >= SCOUT_FREE) return json({ ok: false, error: `You have used this month's ${SCOUT_FREE} free Google searches, so Scout is paused until next month to keep it free.` }, 400);
      const ask = oneLine(body.q, 200);
      const token = oneLine(body.page_token, 600);
      let query = oneLine(body.query, 200);
      if (!token) {
        if (ask.length < 3) return json({ ok: false, error: 'Tell Scout what to look for.' }, 400);
        query = ask;
        if (env.AI) {
          try {
            const out = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages: [
              { role: 'system', content: 'You turn a contractor\'s request into one Google Maps business search. Reply with only the search text, under 12 words, naming the kind of business and the place. If no place is given, use Pinellas County, Florida. Only businesses, never people or personal records.' },
              { role: 'user', content: ask }], max_tokens: 40, temperature: 0.2 });
            const q = oneLine(String((out && out.response) || '').replace(/^["']|["']$/g, ''), 160);
            if (q.length >= 3) query = q;
          } catch {}
        }
      }
      const r = await placesSearch(key, token ? { textQuery: query, pageSize: 20, pageToken: token } : { textQuery: query, pageSize: 20 });
      await setKV(db, countKey, String(used + 1)).run();
      if (!r.ok) return json({ ok: false, error: 'Google search failed: ' + (r.error || 'try again') }, 424);
      const phones = new Set((await db.prepare("SELECT phone FROM contacts WHERE phone IS NOT NULL AND phone <> ''").all()).results.map((x) => String(x.phone).replace(/\D/g, '').slice(-10)));
      const results = (r.data.places || []).filter((p) => p.businessStatus !== 'CLOSED_PERMANENTLY').map((p) => {
        const ph = (p.nationalPhoneNumber || '').replace(/\D/g, '').slice(-10);
        return { name: (p.displayName && p.displayName.text) || '', address: p.formattedAddress || '', phone: p.nationalPhoneNumber || '', website: p.websiteUri || '', category: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || '', types: p.types || [], maps: p.googleMapsUri || '', in_crm: ph.length === 10 && phones.has(ph) };
      });
      return json({ ok: true, query, results, next: r.data.nextPageToken || null, used: used + 1, free: SCOUT_FREE });
    }
  }
  if (res === 'meta') {
    if (isTech) return deny();
    if (!idStr && m === 'GET') {
      const c = await metaConf(db, env);
      return json({ ok: true, connected: !!c, page: c ? c.pageName : '', page_id: c ? c.pageId : '', ad_account: c ? c.adName : '', last: c ? c.last : '' });
    }
    if (!isOwner && m !== 'GET' && idStr !== 'sync') return json({ ok: false, error: 'Only the owner can connect Facebook.' }, 403);
    if (!idStr && m === 'PUT') {
      const tok = oneLine(body.token, 600);
      if (!/^EA[A-Za-z0-9]+$/.test(tok)) return json({ ok: false, error: 'Paste the access token from Meta. It starts with EA.' }, 400);
      const me = await graph(tok, '/me', { fields: 'id,name' });
      if (!me.ok) return json({ ok: false, error: 'Meta did not accept that token: ' + (me.error || 'try again') }, 400);
      const pages = await graph(tok, '/me/accounts', { fields: 'id,name,access_token', limit: '50' });
      const list = (pages.data.data || []).filter((p) => p.access_token);
      if (!list.length) return json({ ok: false, error: 'That token cannot see any Facebook page. Give it your J&J page and the pages permissions, then make the token again.' }, 400);
      const want = oneLine(body.page_id, 40);
      const page = list.find((p) => p.id === want) || list.find((p) => /j\s*&\s*j|coastal/i.test(p.name)) || list[0];
      const ads = await graph(tok, '/me/adaccounts', { fields: 'id,name', limit: '25' });
      const ad = (ads.data.data || [])[0];
      await db.batch([
        setKV(db, 'meta_token', await seal(db, env, tok)), setKV(db, 'meta_page_token', await seal(db, env, page.access_token)),
        setKV(db, 'meta_page_id', page.id), setKV(db, 'meta_page_name', page.name), setKV(db, 'meta_ad_account', ad ? ad.id : ''), setKV(db, 'meta_ad_name', ad ? ad.name : ''),
        db.prepare("DELETE FROM settings WHERE key = 'meta_synced_at'"),
      ]);
      const r = await metaSync(db, env, true);
      return json({ ok: true, page: page.name, pages: list.map((p) => ({ id: p.id, name: p.name })), ad_account: ad ? ad.name : '', sync: r });
    }
    if (!idStr && m === 'DELETE') { await db.prepare("DELETE FROM settings WHERE key LIKE 'meta_%'").run(); return json({ ok: true }); }
    if (idStr === 'sync' && m === 'POST') return json(await metaSync(db, env, true));
    if (idStr === 'campaigns' && m === 'GET') {
      const c = await metaConf(db, env);
      if (!c || !c.adAccount) return json({ ok: true, campaigns: [], connected: !!c });
      const r = await graph(c.token, `/${c.adAccount}/campaigns`, { fields: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,insights.date_preset(last_30d){spend,impressions,clicks,actions}', limit: '50' });
      if (!r.ok) return json({ ok: true, connected: true, error: 'Could not read your ad campaigns: ' + r.error, campaigns: [] });
      const camps = (r.data.data || []).map((x) => {
        const ins = (x.insights && x.insights.data && x.insights.data[0]) || {};
        const leadAct = (ins.actions || []).find((a) => /lead/.test(a.action_type));
        return { id: x.id, name: x.name, status: x.effective_status || x.status, objective: x.objective, daily: x.daily_budget ? Number(x.daily_budget) / 100 : null, lifetime: x.lifetime_budget ? Number(x.lifetime_budget) / 100 : null,
          spend: ins.spend ? Number(ins.spend) : 0, impressions: Number(ins.impressions || 0), clicks: Number(ins.clicks || 0), leads: leadAct ? Number(leadAct.value) : 0 };
      });
      return json({ ok: true, connected: true, account: c.adName, campaigns: camps });
    }
  }
  if (res === 'stripe') {
    if (!isOwner) return json({ ok: false, error: 'Only the owner can set up payments.' }, 403);
    if (!idStr && m === 'GET') {
      const key = await stripeKey(db, env);
      const wh = await db.prepare("SELECT value FROM settings WHERE key = 'stripe_wh_url'").first();
      return json({ ok: true, connected: !!key, key_end: key ? key.slice(-4) : '', live: key ? /_live_/.test(key) : false, webhook: wh ? wh.value : '' });
    }
    if (!idStr && m === 'PUT') {
      const key = oneLine(body.key, 300);
      if (!/^(rk|sk)_(live|test)_[A-Za-z0-9]+$/.test(key)) return json({ ok: false, error: 'Paste the restricted key from Stripe. It starts with rk_live_.' }, 400);
      const chk = await stripe(key, '/payment_links', { limit: 1 }, 'GET');
      if (!chk.ok) return json({ ok: false, error: chk.status === 401 ? 'Stripe did not accept that key.' : chk.status === 403 ? 'That key is missing a permission. Give it Payment Links, Prices, Products and Webhook Endpoints write, and Checkout Sessions read.' : (chk.error || 'Stripe did not answer. Try again.') }, 400);
      await db.prepare("INSERT INTO settings (key, value) VALUES ('stripe_key', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(await seal(db, env, key)).run();
      const hookUrl = url.origin + '/crm/stripe/webhook';
      const old = await db.prepare("SELECT value FROM settings WHERE key = 'stripe_wh_id'").first();
      if (old) await stripe(key, '/webhook_endpoints/' + encodeURIComponent(old.value), null, 'DELETE');
      const wh = await stripe(key, '/webhook_endpoints', { url: hookUrl, enabled_events: ['checkout.session.completed', 'checkout.session.async_payment_succeeded'], description: 'J&J CRM: marks invoices paid' });
      if (wh.ok && wh.data.secret) {
        await db.batch([
          db.prepare("INSERT INTO settings (key, value) VALUES ('stripe_whsec', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(await seal(db, env, wh.data.secret)),
          db.prepare("INSERT INTO settings (key, value) VALUES ('stripe_wh_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(wh.data.id),
          db.prepare("INSERT INTO settings (key, value) VALUES ('stripe_wh_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(hookUrl),
        ]);
      }
      return json({ ok: true, webhook: wh.ok, live: /_live_/.test(key) });
    }
    if (!idStr && m === 'DELETE') {
      const key = await stripeKey(db, env);
      const old = await db.prepare("SELECT value FROM settings WHERE key = 'stripe_wh_id'").first();
      if (key && old) await stripe(key, '/webhook_endpoints/' + encodeURIComponent(old.value), null, 'DELETE');
      await db.prepare("DELETE FROM settings WHERE key IN ('stripe_key','stripe_whsec','stripe_wh_id','stripe_wh_url')").run();
      return json({ ok: true });
    }
    if (idStr === 'sync' && m === 'POST') { await db.prepare("DELETE FROM settings WHERE key = 'stripe_synced_at'").run(); await stripeSyncOpen(db, env); return json({ ok: true }); }
  }
  if (res === 'bank') {
    if (!isOwner) return json({ ok: false, error: 'Only the owner can see banking.' }, 403);
    const row = await db.prepare("SELECT value FROM settings WHERE key = 'mercury_token'").first();
    if (!idStr && m === 'PUT') {
      const tok = oneLine(body.token, 300);
      if (!tok) return json({ ok: false, error: 'Paste your Mercury read-only token.' }, 400);
      const r = await mercury(tok, '/accounts');
      if (!r.ok) return json({ ok: false, error: r.status === 401 || r.status === 403 ? 'Mercury did not accept that token. Make a new read-only token and paste it again.' : 'Mercury did not answer. Try again in a minute.' }, 400);
      await db.prepare("INSERT INTO settings (key, value) VALUES ('mercury_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(await seal(db, env, tok)).run();
      return json({ ok: true });
    }
    if (!idStr && m === 'DELETE') { await db.prepare("DELETE FROM settings WHERE key = 'mercury_token'").run(); return json({ ok: true }); }
    if (!idStr && m === 'GET') {
      if (!row) return json({ ok: true, connected: false });
      let tok; try { tok = await unseal(db, env, row.value); } catch { return json({ ok: true, connected: false }); }
      const a = await mercury(tok, '/accounts');
      if (!a.ok) return json({ ok: true, connected: true, error: a.status === 401 || a.status === 403 ? 'Mercury stopped accepting the token. Paste a new read-only token in Settings.' : 'Mercury did not answer. Try again in a minute.' });
      const accounts = (a.data.accounts || []).filter((x) => x.status !== 'deleted').map((x) => ({ id: x.id, name: x.nickname || x.name || 'Account', kind: x.kind || x.type || '', available: x.availableBalance, current: x.currentBalance, last4: String(x.accountNumber || '').slice(-4) }));
      const txns = [];
      for (const acc of accounts.slice(0, 4)) {
        const t = await mercury(tok, `/account/${encodeURIComponent(acc.id)}/transactions?limit=40`);
        if (t.ok) for (const x of t.data.transactions || []) txns.push({ id: x.id, account: acc.name, amount: x.amount, who: x.counterpartyName || x.bankDescription || '', status: x.status, kind: x.kind || '', date: (x.postedAt || x.createdAt || '').slice(0, 10), note: x.note || x.externalMemo || '' });
      }
      txns.sort((p, q) => (p.date < q.date ? 1 : -1));
      const open = await db.prepare("SELECT i.id, i.number, i.total, i.due_date, c.name AS contact_name, c.company AS contact_company FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status = 'sent'").all();
      const done = await db.prepare("SELECT ext_id, status, invoice_id FROM payments WHERE ext_id LIKE 'mercury:%'").all();
      const seen = new Set(done.results.filter((x) => x.status !== 'revenue').map((x) => x.ext_id));
      const counted = new Set(done.results.filter((x) => x.status === 'revenue').map((x) => x.ext_id));
      const list = txns.slice(0, 80).map((x) => {
        const matches = x.amount > 0 && !seen.has('mercury:' + x.id) ? open.results.filter((v) => Math.abs(v.total - x.amount) < 0.01) : [];
        return { ...x, matched: seen.has('mercury:' + x.id), counted: counted.has('mercury:' + x.id), matches: counted.has('mercury:' + x.id) ? [] : matches };
      });
      const inMonth = txns.filter((x) => x.amount > 0 && x.date.slice(0, 7) === todayET().slice(0, 7) && x.status !== 'failed' && x.status !== 'cancelled').reduce((s, x) => s + x.amount, 0);
      const outMonth = txns.filter((x) => x.amount < 0 && x.date.slice(0, 7) === todayET().slice(0, 7) && x.status !== 'failed' && x.status !== 'cancelled').reduce((s, x) => s - x.amount, 0);
      return json({ ok: true, connected: true, accounts, transactions: list, in_month: cents(inMonth), out_month: cents(outMonth), open_invoices: open.results });
    }
    // A deposit that is not tied to an invoice (cash job, transfer from a client) can still count as revenue
    // on the Money page. This only writes a record in the CRM; it never moves money.
    if (idStr === 'revenue' && m === 'POST') {
      const tid = oneLine(body.txn_id, 80), amt = Number(body.amount);
      if (!tid || !Number.isFinite(amt) || amt <= 0 || amt > 1e7) return json({ ok: false, error: 'Only money coming in can count as revenue.' }, 400);
      const day = /^\d{4}-\d{2}-\d{2}/.test(String(body.date || '')) ? String(body.date).slice(0, 10) : todayET();
      const biz = BUSINESSES.includes(body.business) ? body.business : BUSINESSES[0];
      if (body.undo) { await db.prepare("DELETE FROM payments WHERE ext_id = ? AND status = 'revenue' AND invoice_id IS NULL").bind('mercury:' + tid).run(); return json({ ok: true }); }
      const r = await db.prepare("INSERT OR IGNORE INTO payments (source, amount, sender, paid_on, memo, ext_id, status, business) VALUES ('Mercury', ?, ?, ?, 'Counted as revenue from the Bank page', ?, 'revenue', ?)")
        .bind(cents(amt), orNull(oneLine(body.who, 120)), day, 'mercury:' + tid, biz).run();
      return json({ ok: true, added: r.meta.changes });
    }
    if (idStr === 'match' && m === 'POST') {
      const inv = await db.prepare("SELECT id, number, contact_id, job_id, total FROM invoices WHERE id = ? AND status = 'sent'").bind(Number(body.invoice_id) || 0).first();
      const tid = oneLine(body.txn_id, 80);
      if (!inv || !tid) return json({ ok: false, error: 'Pick the invoice this deposit pays.' }, 400);
      await db.batch([
        db.prepare("INSERT OR IGNORE INTO payments (source, amount, sender, paid_on, memo, ext_id, contact_id, invoice_id, status) VALUES ('Mercury', ?, ?, ?, ?, ?, ?, ?, 'confirmed')").bind(cents(Number(body.amount) || inv.total), orNull(oneLine(body.who, 120)), dateOrNull(body.date), 'Matched in Banking', 'mercury:' + tid, inv.contact_id, inv.id),
        db.prepare("UPDATE invoices SET status = 'paid', paid_method = 'ACH / bank', paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(inv.id),
        db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(inv.contact_id, inv.job_id, `Invoice ${inv.number} paid: Mercury deposit of ${money2(inv.total)}${body.who ? ' from ' + oneLine(body.who, 120) : ''} matched in Banking.`, user.name || user.username),
      ]);
      if (inv.job_id) await db.prepare("UPDATE jobs SET status = 'paid', updated_at = datetime('now') WHERE id = ? AND NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = ? AND status IN ('draft','sent'))").bind(inv.job_id, inv.job_id).run();
      return json({ ok: true });
    }
  }

  if (res === 'geo' && idStr === 'counties' && m === 'GET') {
    if (isTech) return deny();
    const st = /^\d{2}$/.test(url.searchParams.get('state') || '') ? url.searchParams.get('state') : '12';
    const key = 'geo_svg_' + st;
    const c = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
    if (c) return text(c.value, 'application/json');
    const topo = await usAtlas();
    if (!topo) return json({ ok: false, error: 'The county map could not load. Try again in a minute.' }, 424);
    const out = JSON.stringify({ ok: true, state: st, ...countySvg(topo, st) });
    await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, out).run();
    return text(out, 'application/json');
  }
  if (res === 'scan') {
    if (isTech) return deny();
    if (!idStr && m === 'GET') {
      const rows = await db.prepare('SELECT id, state, county, what, goal, found, added, created_at FROM scans ORDER BY id DESC LIMIT 30').all();
      return json({ ok: true, scans: rows.results, google: !!(await db.prepare("SELECT 1 AS x FROM settings WHERE key = 'google_key'").first()), categories: Object.entries(SCAN_CATS).map(([k, v]) => ({ key: k, label: v.label })) });
    }
    if (!idStr && m === 'POST') {
      const fips = /^\d{5}$/.test(String(body.fips || '')) ? String(body.fips) : null;
      const cats = (Array.isArray(body.categories) ? body.categories : []).filter((k) => SCAN_CATS[k]).slice(0, 4);
      const words = oneLine(body.words, 60).replace(/[^\w &'-]/g, '');
      if (!fips || (!cats.length && words.length < 3)) return json({ ok: false, error: 'Pick a county and what to look for.' }, 400);
      // County outline: read the saved one (fast). Only a county never seen before loads the US map, once.
      let county = null;
      if (env && env.ASSETS) { try { const a = await env.ASSETS.fetch(new Request(url.origin + '/assets/crm/geo/' + fips + '.json')); if (a.ok) county = await a.json(); } catch {} }
      if (!county) { const row = await db.prepare('SELECT name, bbox, rings FROM geo_counties WHERE fips = ?').bind(fips).first().catch(() => null); if (row) county = { name: row.name, bbox: JSON.parse(row.bbox), rings: JSON.parse(row.rings) }; }
      if (!county) {
        const topo = await usAtlas();
        if (!topo) return json({ ok: false, error: 'The county map could not load. Try again in a minute.' }, 424);
        county = countyRings(topo, fips);
        if (!county) return json({ ok: false, error: 'That county was not found.' }, 404);
        await db.prepare('INSERT OR IGNORE INTO geo_counties (fips, name, bbox, rings) VALUES (?, ?, ?, ?)').bind(fips, county.name, JSON.stringify(county.bbox), JSON.stringify(county.rings)).run().catch(() => {});
      }
      const [w, s, e, n] = county.bbox;
      const bb = `(${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)})`;
      const parts = [];
      for (const k of cats) for (const q of SCAN_CATS[k].q) parts.push(`${q}["name"]${bb};`);
      if (words.length >= 3) parts.push(`nwr["name"~"${words.replace(/["\\]/g, '')}",i]${bb};`);
      const ql = `[out:json][timeout:50];(${parts.join('')});out center tags 600;`;
      // The phone or computer asks the free map servers itself (they often turn away cloud servers), then sends the list here.
      if (body.plan) return json({ ok: true, ql, hosts: OVERPASS });
      let data = null, lastErr = '';
      if (Array.isArray(body.osm) && !body.osm_err) data = { elements: body.osm.slice(0, 1500) };
      if (body.osm_err) lastErr = oneLine(body.osm_err, 40);
      // OpenStreetMap's free Overpass servers: try the main one, then a mirror if it is busy or down.
      if (!data && !body.osm_err) for (const host of OVERPASS) {
        try {
          const r = await fetch(host, { method: 'POST', signal: AbortSignal.timeout(55000), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'JJ-CRM/1.0 (small business CRM; crm.jjcoastalcomplete.pro)' }, body: 'data=' + encodeURIComponent(ql) });
          if (r.ok) { data = await r.json(); break; }
          lastErr = r.status === 429 ? 'busy' : 'status ' + r.status;
        } catch (e) { lastErr = e && e.name === 'TimeoutError' ? 'took too long' : 'no answer'; }
      }
      const gkey = await googleKey(db, env);
      if (!data && !gkey) return json({ ok: false, error: lastErr === 'busy' ? 'The map data servers are busy. Wait a minute and try again.' : lastErr === 'took too long' ? 'That search was too big for the map data servers. Pick fewer kinds of business, or a smaller county.' : 'The map data servers did not answer (' + lastErr + '). Try again in a minute.' }, 424);
      const seen = new Set(), results = [];
      const catOf = (tags) => { for (const k of cats) if (SCAN_CATS[k].match(tags)) return SCAN_CATS[k].label; return words ? 'Name has "' + words + '"' : ''; };
      for (const el of (data && data.elements) || []) {
        const t = el.tags || {}, lat = el.lat ?? (el.center && el.center.lat), lon = el.lon ?? (el.center && el.center.lon);
        if (!t.name || lat == null || !inRings(lon, lat, county.rings)) continue;
        const addr = [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'], t['addr:postcode']].filter(Boolean).join(', ');
        const k2 = (t.name + '|' + addr).toLowerCase();
        if (seen.has(k2)) continue; seen.add(k2);
        results.push({ name: oneLine(t.name, 120), address: oneLine(addr, 200), phone: oneLine(t.phone || t['contact:phone'] || '', 40), email: oneLine(t.email || t['contact:email'] || '', 120), website: oneLine(t.website || t['contact:website'] || '', 200), category: catOf(t), lat, lon });
        if (results.length >= 400) break;
      }
      // Google Places on top of the free map data, once the Google key is saved (stays inside the free monthly searches).
      let gUsed = 0;
      if (gkey) {
        const countKey = 'scout_count_' + todayET().slice(0, 7);
        let used = Number(((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(countKey).first()) || {}).value || 0);
        const names = new Set(results.map((x) => x.name.toLowerCase().replace(/[^a-z0-9]/g, '')));
        const where = county.name + ', ' + (STATE_NAMES[fips.slice(0, 2)] || '');
        const qs = [...cats.map((k) => [SCAN_CATS[k].g, SCAN_CATS[k].label]), ...(words.length >= 3 ? [[words, 'Name has "' + words + '"']] : [])].slice(0, 5);
        for (const [q, label] of qs) {
          if (used >= SCOUT_FREE) break;
          const t = await placesSearch(gkey, { textQuery: q + ' in ' + where, pageSize: 20, locationRestriction: { rectangle: { low: { latitude: s, longitude: w }, high: { latitude: n, longitude: e } } } });
          used++; gUsed++;
          if (!t.ok) continue;
          for (const pl of t.data.places || []) {
            const lat = pl.location && pl.location.latitude, lon = pl.location && pl.location.longitude;
            if (lat == null || !inRings(lon, lat, county.rings) || pl.businessStatus === 'CLOSED_PERMANENTLY') continue;
            if (RETAIL_SKIP[q] && (pl.types || []).some((ty) => RETAIL_SKIP[q].test(ty))) continue; // a plant search should not bring back stores and restaurants
            const nm = oneLine(pl.displayName && pl.displayName.text, 120), key2 = nm.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!nm || names.has(key2)) continue; names.add(key2);
            results.push({ name: nm, address: oneLine(pl.formattedAddress, 200), phone: oneLine(pl.nationalPhoneNumber, 40), email: '', website: oneLine(pl.websiteUri, 200), category: label, lat, lon, source: 'Google' });
          }
        }
        await setKV(db, countKey, String(used)).run();
      }
      if (!results.length && !data) return json({ ok: false, error: 'The map data servers did not answer and Google found nothing. Try again in a minute.' }, 424);
      results.sort((a, b) => (b.phone ? 1 : 0) + (b.website ? 1 : 0) - (a.phone ? 1 : 0) - (a.website ? 1 : 0) || a.name.localeCompare(b.name));
      const what = [...cats.map((k) => SCAN_CATS[k].label), words ? '"' + words + '"' : ''].filter(Boolean).join(', ');
      const r = await db.prepare('INSERT INTO scans (state, county, fips, what, goal, found, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(fips.slice(0, 2), county.name, fips, what, orNull(oneLine(body.goal, 60)), results.length, user.id).run();
      return json({ ok: true, scan_id: r.meta.last_row_id, county: county.name, what, results });
    }
    if (id && sub === 'added' && m === 'POST') {
      await db.prepare('UPDATE scans SET added = ? WHERE id = ?').bind(Math.max(0, Math.round(Number(body.added) || 0)), id).run();
      return json({ ok: true });
    }
  }

  if (res === 'timesheets' && m === 'GET') {
    const today = todayET();
    const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : addDays(today, -6);
    const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today;
    const who = isTech ? user.id : (/^\d+$/.test(url.searchParams.get('user') || '') ? Number(url.searchParams.get('user')) : null);
    const rows = await db.prepare(`SELECT t.id, t.job_id, t.user_id, t.started_at, t.ended_at, COALESCE(t.minutes, CAST(ROUND((julianday('now') - julianday(t.started_at)) * 1440) AS INTEGER)) AS minutes, t.note, u.name AS user_name, u.username, j.title AS job_title, c.name AS contact_name
      FROM time_entries t JOIN users u ON u.id = t.user_id JOIN jobs j ON j.id = t.job_id JOIN contacts c ON c.id = j.contact_id
      WHERE date(t.started_at, '-5 hours') BETWEEN ? AND ? AND (? IS NULL OR t.user_id = ?) ORDER BY t.started_at DESC LIMIT 1000`).bind(from, to, who, who).all();
    const open = await db.prepare('SELECT t.job_id, t.started_at, j.title FROM time_entries t JOIN jobs j ON j.id = t.job_id WHERE t.user_id = ? AND t.ended_at IS NULL').bind(user.id).first();
    return json({ ok: true, from, to, entries: rows.results, mine_open: open || null });
  }

  if (res === 'reports' && m === 'GET') {
    if (isTech) return deny();
    const today = todayET(), biz = bizParam(url);
    const start = addDays(today.slice(0, 7) + '-01', -335).slice(0, 7) + '-01';
    const [byMonth, byBiz, byTrade, owed, top, qs, ytd] = await db.batch([
      db.prepare("SELECT substr(paid_at,1,7) AS month, SUM(total) AS paid, COUNT(*) AS n FROM invoices WHERE status = 'paid' AND paid_at >= ?1 AND (?2 IS NULL OR business = ?2) GROUP BY month ORDER BY month").bind(start, biz),
      db.prepare("SELECT COALESCE(business,'Not set') AS business, SUM(total) AS paid, COUNT(*) AS n FROM invoices WHERE status = 'paid' AND paid_at >= ?1 GROUP BY business ORDER BY paid DESC").bind(start),
      db.prepare("SELECT COALESCE(j.service,'Not set') AS trade, SUM(i.total) AS paid, COUNT(*) AS n FROM invoices i LEFT JOIN jobs j ON j.id = i.job_id WHERE i.status = 'paid' AND i.paid_at >= ?1 AND (?2 IS NULL OR i.business = ?2) GROUP BY trade ORDER BY paid DESC LIMIT 12").bind(start, biz),
      db.prepare("SELECT COALESCE(SUM(total),0) AS owed, COUNT(*) AS n, COALESCE(SUM(CASE WHEN due_date < ?1 THEN total END),0) AS overdue, COUNT(CASE WHEN due_date < ?1 THEN 1 END) AS overdue_n FROM invoices WHERE status = 'sent' AND (?2 IS NULL OR business = ?2)").bind(today, biz),
      db.prepare(`SELECT j.id, j.title, j.amount, c.name AS contact_name, COALESCE((SELECT SUM(amount) FROM job_costs WHERE job_id = j.id),0) AS costs, COALESCE((SELECT SUM(COALESCE(minutes,0)) FROM time_entries WHERE job_id = j.id),0) AS minutes
        FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.status IN ('done','invoiced','paid') AND j.amount > 0 AND j.updated_at >= ?1 AND (?2 IS NULL OR j.business = ?2) ORDER BY (j.amount - costs) DESC LIMIT 10`).bind(start, biz),
      db.prepare("SELECT COUNT(CASE WHEN status = 'approved' THEN 1 END) AS won, COUNT(CASE WHEN status = 'declined' THEN 1 END) AS lost, COUNT(CASE WHEN status = 'sent' THEN 1 END) AS waiting, COALESCE(AVG(CASE WHEN status = 'approved' THEN NULL END),0) AS x FROM quotes WHERE created_at >= ?1 AND (?2 IS NULL OR business = ?2)").bind(start, biz),
      db.prepare("SELECT COALESCE(SUM(total),0) AS paid, COUNT(*) AS n, COALESCE(AVG(total),0) AS avg FROM invoices WHERE status = 'paid' AND substr(paid_at,1,4) = substr(?1,1,4) AND (?2 IS NULL OR business = ?2)").bind(today, biz),
    ]);
    return json({ ok: true, start, months: byMonth.results, businesses: byBiz.results, trades: byTrade.results, owed: owed.results[0], top_jobs: top.results, quotes: qs.results[0], year: ytd.results[0] });
  }

  if (res === 'money' && m === 'GET') {
    if (isTech) return deny();
    const today = todayET();
    const start = addDays(today.slice(0, 7) + '-01', -335).slice(0, 7) + '-01';
    const [rev, costs, exps, unbilled] = await db.batch([
      db.prepare("SELECT substr(paid_at,1,7) AS month, business, SUM(subtotal) AS rev, SUM(tax) AS tax, COUNT(*) AS n FROM invoices WHERE status = 'paid' AND paid_at >= ?1 GROUP BY month, business UNION ALL SELECT substr(paid_on,1,7) AS month, business, SUM(amount) AS rev, 0 AS tax, COUNT(*) AS n FROM payments WHERE status = 'revenue' AND invoice_id IS NULL AND paid_on >= ?1 GROUP BY month, business").bind(start),
      db.prepare("SELECT substr(c.created_at,1,7) AS month, j.business, c.kind, SUM(c.amount) AS amt FROM job_costs c JOIN jobs j ON j.id = c.job_id WHERE c.created_at >= ? GROUP BY month, j.business, c.kind").bind(start),
      db.prepare("SELECT substr(spent_on,1,7) AS month, business, category, SUM(amount) AS amt FROM expenses WHERE spent_on >= ? GROUP BY month, business, category").bind(start),
      db.prepare("SELECT COALESCE(SUM(total),0) AS owed, COUNT(*) AS n FROM invoices WHERE status = 'sent'"),
    ]);
    return json({ ok: true, start, today, revenue: rev.results, costs: costs.results, expenses: exps.results, owed: unbilled.results[0], businesses: BUSINESSES, categories: EXP_CATS });
  }
  if (res === 'expenses') {
    if (isTech) return deny();
    if (!id && m === 'GET') {
      const mon = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : todayET().slice(0, 7);
      const rows = await db.prepare('SELECT id, spent_on, business, category, amount, vendor, note, ext_id FROM expenses WHERE substr(spent_on,1,7) = ? ORDER BY spent_on DESC, id DESC').bind(mon).all();
      const jc = await db.prepare("SELECT c.id, c.job_id, c.kind, c.description, c.amount, c.created_at, j.title, j.business FROM job_costs c JOIN jobs j ON j.id = c.job_id WHERE substr(c.created_at,1,7) = ? ORDER BY c.id DESC LIMIT 200").bind(mon).all();
      return json({ ok: true, month: mon, expenses: rows.results, job_costs: jc.results });
    }
    if (!id && m === 'POST') {
      const amt = parseFloat(String(body.amount ?? '').replace(/[$,\s]/g, ''));
      const day = /^\d{4}-\d{2}-\d{2}$/.test(body.spent_on || '') ? body.spent_on : todayET();
      if (!Number.isFinite(amt) || amt <= 0 || amt > 1e7) return json({ ok: false, error: 'Add what it cost.' }, 400);
      const cat = EXP_CATS.includes(body.category) ? body.category : 'other';
      const biz = BUSINESSES.includes(body.business) ? body.business : null;
      const ext = body.ext_id ? oneLine(body.ext_id, 120) : null;
      const r = await db.prepare('INSERT OR IGNORE INTO expenses (spent_on, business, category, amount, vendor, note, ext_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(day, biz, cat, cents(amt), orNull(oneLine(body.vendor, 120)), orNull(oneLine(body.note, 300)), ext, user.id).run();
      return json({ ok: true, added: r.meta.changes });
    }
    if (id && m === 'DELETE') { await db.prepare('DELETE FROM expenses WHERE id = ?').bind(id).run(); return json({ ok: true }); }
  }

  if (res === 'invoices' && idStr === 'batch' && m === 'POST') {
    if (isTech) return deny();
    const today = todayET();
    const jobs = await db.prepare("SELECT j.id, j.contact_id, j.title, j.details, j.amount, j.business FROM jobs j WHERE j.status = 'done' AND j.amount > 0 AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_id = j.id AND i.status NOT IN ('void','cancelled')) LIMIT 50").all();
    let made = 0;
    for (const job of jobs.results) {
      const items = [{ desc: oneLine(job.title + (job.details ? ': ' + job.details : ''), 300), qty: 1, price: Number(job.amount) || 0 }];
      const t = invTotals(items, 0);
      const r = await db.prepare("INSERT INTO invoices (contact_id, job_id, status, items, subtotal, tax_rate, tax, total, due_date, token, business, created_by) VALUES (?, ?, 'draft', ?, ?, 0, ?, ?, ?, ?, ?, ?)")
        .bind(job.contact_id, job.id, JSON.stringify(items), t.subtotal, t.tax, t.total, addDays(today, 7), randHex(16), job.business, user.id).run();
      await db.prepare('UPDATE invoices SET number = ? WHERE id = ?').bind('JJ-' + (1000 + r.meta.last_row_id), r.meta.last_row_id).run();
      made++;
    }
    return json({ ok: true, made });
  }
  if (res === 'invoices' && id && sub === 'remind' && m === 'POST') {
    if (isTech) return deny();
    const inv = await db.prepare("SELECT id, number, contact_id, job_id, total, due_date, status FROM invoices WHERE id = ?").bind(id).first();
    if (!inv || inv.status !== 'sent') return json({ ok: false, error: 'Only a sent, unpaid invoice can get a reminder.' }, 400);
    const via = body.via === 'text' ? 'text' : 'email';
    await db.batch([
      db.prepare("UPDATE invoices SET reminded_at = datetime('now'), remind_count = COALESCE(remind_count,0) + 1 WHERE id = ?").bind(id),
      db.prepare('INSERT INTO notes (contact_id, job_id, body, author, kind) VALUES (?, ?, ?, ?, ?)').bind(inv.contact_id, inv.job_id, `Payment reminder for invoice ${inv.number} (${money2(inv.total)}) opened to send by ${via}.`, user.name || user.username, via === 'text' ? 'text_out' : 'email_draft'),
    ]);
    return json({ ok: true });
  }
  if (res === 'contacts' && id && sub === 'review' && m === 'POST' && !isTech) {
    const via = body.via === 'text' ? 'text' : 'email';
    if (body.via === 'skip') { await db.prepare("UPDATE contacts SET review_asked_at = datetime('now') WHERE id = ?").bind(id).run(); return json({ ok: true }); }
    await db.batch([
      db.prepare("UPDATE contacts SET review_asked_at = datetime('now') WHERE id = ?").bind(id),
      db.prepare('INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, ?, ?)').bind(id, `Review request opened to send by ${via}.`, user.name || user.username, via === 'text' ? 'text_out' : 'email_draft'),
    ]);
    return json({ ok: true });
  }

  if (res === 'quotes') {
    if (isTech) return deny();
    const today = todayET();
    if (!id && m === 'GET') {
      const st = url.searchParams.get('status') || 'open';
      const where = [], args = [];
      if (st === 'open') where.push("q.status IN ('draft','sent')");
      else if (QUOTE_STATUSES.includes(st)) { where.push('q.status = ?'); args.push(st); }
      const biz = bizParam(url);
      if (biz) { where.push('q.business = ?'); args.push(biz); }
      const cidF = /^\d+$/.test(url.searchParams.get('contact') || '') ? Number(url.searchParams.get('contact')) : null;
      if (cidF) { where.push('q.contact_id = ?'); args.push(cidF); }
      const rows = await db.prepare(`SELECT ${QUOTE_COLS} FROM quotes q JOIN contacts c ON c.id = q.contact_id LEFT JOIN jobs j ON j.id = q.job_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY q.id DESC LIMIT 300`).bind(...args).all();
      const sum = await db.prepare("SELECT COUNT(CASE WHEN status = 'draft' THEN 1 END) AS drafts, COUNT(CASE WHEN status = 'sent' THEN 1 END) AS waiting, COUNT(CASE WHEN status = 'approved' AND substr(decided_at,1,7) = substr(?1,1,7) THEN 1 END) AS won_month, COUNT(CASE WHEN status = 'declined' AND substr(decided_at,1,7) = substr(?1,1,7) THEN 1 END) AS lost_month FROM quotes WHERE (?2 IS NULL OR business = ?2)").bind(today, biz).first();
      return json({ ok: true, quotes: rows.results.map(quoteOut), summary: sum });
    }
    if (!id && m === 'POST') {
      const jid = /^\d+$/.test(String(body.job_id || '')) ? Number(body.job_id) : null;
      let cid = /^\d+$/.test(String(body.contact_id || '')) ? Number(body.contact_id) : null, job = null;
      if (jid) {
        job = await db.prepare('SELECT id, contact_id, title, details, amount, business FROM jobs WHERE id = ?').bind(jid).first();
        if (!job) return json({ ok: false, error: 'That job was not found.' }, 404);
        cid = job.contact_id;
      }
      const c = cid && await db.prepare('SELECT id, business FROM contacts WHERE id = ?').bind(cid).first();
      if (!c) return json({ ok: false, error: 'Pick who the quote is for.' }, 400);
      let options = quoteOptions(body.options);
      if (!options.length && job) options = [{ name: '', items: [{ desc: oneLine(job.title + (job.details ? ': ' + job.details : ''), 300), qty: 1, price: Number(job.amount) || 0 }] }];
      if (!options.length) options = [{ name: '', items: [{ desc: 'Work', qty: 1, price: 0 }] }];
      const valid = isDate(body.valid_until) ? body.valid_until : addDays(today, 30);
      const r = await db.prepare("INSERT INTO quotes (contact_id, job_id, status, options, tax_rate, deposit_pct, notes, valid_until, token, business, created_by) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(cid, jid, JSON.stringify(options), taxRate(body.tax_rate), depositPct(body.deposit_pct), orNull(clip(body.notes, 1500)), valid, randHex(16), (job && job.business) || c.business || null, user.id).run();
      const nid = r.meta.last_row_id;
      await db.prepare('UPDATE quotes SET number = ? WHERE id = ?').bind('Q-' + (1000 + nid), nid).run();
      return json({ ok: true, id: nid });
    }
    if (id) {
      const q = await db.prepare(`SELECT ${QUOTE_COLS} FROM quotes q JOIN contacts c ON c.id = q.contact_id LEFT JOIN jobs j ON j.id = q.job_id WHERE q.id = ?`).bind(id).first();
      if (!q) return json({ ok: false, error: 'Not found' }, 404);
      const qo = quoteOut(q);
      if (!sub && m === 'GET') {
        const inv = q.job_id ? await db.prepare("SELECT id, number, status FROM invoices WHERE job_id = ? AND status NOT IN ('void','cancelled') ORDER BY id DESC LIMIT 1").bind(q.job_id).first() : null;
        return json({ ok: true, quote: qo, invoice: inv });
      }
      if (!sub && m === 'PUT') {
        if (q.status !== 'draft') return json({ ok: false, error: 'This quote was already sent, so it can not change. Make a new quote instead.' }, 400);
        const f = {};
        if ('options' in body) {
          const options = quoteOptions(body.options);
          if (!options.length) return json({ ok: false, error: 'Add at least one line.' }, 400);
          f.options = JSON.stringify(options);
        }
        if ('tax_rate' in body) f.tax_rate = taxRate(body.tax_rate);
        if ('deposit_pct' in body) f.deposit_pct = depositPct(body.deposit_pct);
        if ('valid_until' in body) f.valid_until = dateOrNull(body.valid_until);
        if ('notes' in body) f.notes = orNull(clip(body.notes, 1500));
        await update(db, 'quotes', id, f);
        return json({ ok: true });
      }
      if (sub === 'send' && m === 'POST') {
        if (!['draft', 'sent'].includes(q.status)) return json({ ok: false, error: 'This quote is closed.' }, 400);
        const via = body.via === 'text' ? 'text' : body.via === 'link' ? 'link' : 'email';
        if (via === 'email' && !q.contact_email) return json({ ok: false, error: 'This customer has no email. Add one, or send it by text.' }, 400);
        if (via === 'text' && !q.contact_phone) return json({ ok: false, error: 'This customer has no phone number. Add one, or send it by email.' }, 400);
        if (qo.options.some((o) => !(o.total > 0))) return json({ ok: false, error: 'Every option needs a price before it goes out.' }, 400);
        await db.batch([
          db.prepare("UPDATE quotes SET status = 'sent', sent_at = COALESCE(sent_at, datetime('now')), updated_at = datetime('now') WHERE id = ?").bind(id),
          db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(q.contact_id, q.job_id, `Quote ${q.number} sent by ${via} (${quoteRange(qo)}).`, user.name || user.username),
          db.prepare("UPDATE contacts SET status = 'quoted', updated_at = datetime('now') WHERE id = ? AND kind = 'lead' AND status IN ('new','contacted','outreach','prospect','c1','c2','c3','i1','i2','i3')").bind(q.contact_id),
        ]);
        return json({ ok: true });
      }
      if (sub === 'approve' && m === 'POST') {
        if (!['draft', 'sent'].includes(q.status)) return json({ ok: false, error: 'This quote is already closed.' }, 400);
        const idx = Number(body.option) || 0;
        if (!qo.options[idx]) return json({ ok: false, error: 'Pick the option they chose.' }, 400);
        const jobId = await approveQuote(db, q, idx, 'Marked approved by ' + (user.name || user.username), null);
        if (!jobId) return json({ ok: false, error: 'This quote is already closed.' }, 400);
        return json({ ok: true, job_id: jobId });
      }
      if (sub === 'decline' && m === 'POST') {
        if (!['draft', 'sent'].includes(q.status)) return json({ ok: false, error: 'This quote is already closed.' }, 400);
        await db.batch([
          db.prepare("UPDATE quotes SET status = 'declined', decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").bind(id),
          db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(q.contact_id, q.job_id, `Quote ${q.number} marked declined.`, user.name || user.username),
        ]);
        return json({ ok: true });
      }
      if (sub === 'invoice' && m === 'POST') {
        if (q.status !== 'approved') return json({ ok: false, error: 'Only an approved quote can become an invoice.' }, 400);
        const o = qo.options[q.chosen || 0];
        if (q.job_id) {
          const open = await db.prepare("SELECT id FROM invoices WHERE job_id = ? AND status IN ('draft','sent') LIMIT 1").bind(q.job_id).first();
          if (open) return json({ ok: true, id: open.id, existing: true });
        }
        const t = invTotals(o.items, q.tax_rate || 0);
        const r = await db.prepare("INSERT INTO invoices (contact_id, job_id, status, items, subtotal, tax_rate, tax, total, due_date, notes, token, business, created_by) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(q.contact_id, q.job_id, JSON.stringify(o.items), t.subtotal, q.tax_rate || 0, t.tax, t.total, addDays(today, 7), `From quote ${q.number}${o.name ? ' (' + o.name + ')' : ''}.`, randHex(16), q.business, user.id).run();
        const nid = r.meta.last_row_id;
        await db.prepare('UPDATE invoices SET number = ? WHERE id = ?').bind('JJ-' + (1000 + nid), nid).run();
        return json({ ok: true, id: nid });
      }
      if (!sub && m === 'DELETE') {
        if (q.status !== 'draft') return json({ ok: false, error: 'Only drafts can be deleted.' }, 400);
        await db.prepare('DELETE FROM quotes WHERE id = ?').bind(id).run();
        return json({ ok: true });
      }
    }
  }

  if (res === 'contacts' && id && sub === 'portal' && !isTech) {
    const c = await db.prepare('SELECT id, portal_token FROM contacts WHERE id = ?').bind(id).first();
    if (!c) return json({ ok: false, error: 'Not found' }, 404);
    if (m === 'POST') {
      const tok = c.portal_token || randHex(16);
      if (!c.portal_token) await db.prepare('UPDATE contacts SET portal_token = ? WHERE id = ?').bind(tok, id).run();
      return json({ ok: true, token: tok });
    }
    if (m === 'DELETE') {
      await db.prepare('UPDATE contacts SET portal_token = NULL WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
  }

  if (res === 'invoices') {
    const today = todayET();
    if (!id && m === 'GET') {
      if (!isTech) await stripeSyncOpen(db, env).catch(() => {});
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
        if (inv.status === 'paid' || inv.status === 'void' || inv.status === 'cancelled') return json({ ok: false, error: 'This invoice is closed. Void it and make a new one to change it.' }, 400);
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
        if (inv.status === 'paid' || inv.status === 'void' || inv.status === 'cancelled') return json({ ok: false, error: 'This invoice is closed.' }, 400);
        let stripeNote = null;
        if (!inv.pay_link && inv.total > 0) {
          const sl = await stripePayLink(db, env, inv, url.origin);
          if (sl.ok) stripeNote = 'made'; else if (!sl.skipped) stripeNote = sl.error;
        }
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
        return json({ ok: true, stripe: stripeNote });
      }
      if (sub === 'paid' && m === 'POST') {
        if (inv.status === 'void' || inv.status === 'cancelled') return json({ ok: false, error: 'This invoice was voided.' }, 400);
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
        if (inv.stripe_link) { const key = await stripeKey(db, env); if (key) await stripe(key, '/payment_links/' + encodeURIComponent(inv.stripe_link), { active: false }); }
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
      FROM contacts WHERE (?1 IS NULL OR business = ?1) AND ((status IN ${OPEN_PIPE} AND kind = 'lead') OR (status = 'won' AND won_at >= datetime('now','-30 days')) OR (status = 'lost' AND kind = 'lead' AND updated_at >= datetime('now','-30 days')))
      ORDER BY urgent DESC, CASE WHEN follow_up IS NULL THEN 1 ELSE 0 END, follow_up, updated_at DESC LIMIT 600`).bind(biz).all();
    return json({ ok: true, contacts: rows.results, stages: await pipeStages(db, biz) });
  }
  if (res === 'pipelines') {
    if (m === 'GET') return json({ ok: true, config: await pipeConfig(db), stages: await pipeStages(db, null) });
    if (m === 'PUT') {
      if (isTech) return deny();
      const cfg = {};
      for (const b of BUSINESSES) {
        const src = (body && body[b]) || {}, labels = {}, custom = [];
        for (const k of ['new', 'contacted', 'quoted', 'won', 'lost']) { const v = oneLine(src.labels && src.labels[k], 30); if (v) labels[k] = v; }
        const keys = b === 'J&J Coastal' ? ['c1', 'c2', 'c3'] : ['i1', 'i2', 'i3'];
        (Array.isArray(src.custom) ? src.custom : []).slice(0, 3).forEach((v, i) => { const l = oneLine(v, 30); if (l) custom.push({ key: keys[i], label: l }); });
        cfg[b] = { labels, custom };
      }
      await db.prepare("INSERT INTO settings (key, value) VALUES ('pipelines', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(cfg)).run();
      return json({ ok: true });
    }
  }

  if (res === 'calls' && m === 'GET') {
    const biz = bizParam(url);
    const today = isDate(url.searchParams.get('today')) ? url.searchParams.get('today') : todayET();
    const list = ['today', 'pipeline', 'prospects', 'customers'].includes(url.searchParams.get('list')) ? url.searchParams.get('list') : 'today';
    const cond = {
      today: `((follow_up IS NOT NULL AND follow_up <= ?2 AND status NOT IN ('outreach','lost')) OR (kind = 'lead' AND status = 'new' AND follow_up IS NULL))`,
      pipeline: `kind = 'lead' AND status IN ${OPEN_PIPE}`,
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
    const rec = reconcileStmts(db);
    const [, , , jobs, fus, loose] = await db.batch([...rec,
      db.prepare(`SELECT ${JOB_COLS}, (SELECT SUM(total) FROM invoices i WHERE i.job_id = j.id AND i.status = 'paid') AS paid_total, (SELECT group_concat(number, ', ') FROM invoices i WHERE i.job_id = j.id AND i.status = 'paid') AS paid_nums FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for BETWEEN ?1 AND ?2 AND j.status NOT IN ('lost','cancelled') AND (?3 IS NULL OR j.business = ?3) ORDER BY j.scheduled_for, j.start_time`).bind(from, to, biz),
      db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE follow_up BETWEEN ?1 AND ?2 AND status NOT IN ('outreach','lost') AND (?3 IS NULL OR business = ?3) ORDER BY follow_up`).bind(from, to, biz),
      db.prepare("SELECT i.id, i.number, i.total, date(i.paid_at, '-5 hours') AS day, c.id AS contact_id, c.name AS contact_name, c.business FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status = 'paid' AND i.job_id IS NULL AND i.paid_at IS NOT NULL AND date(i.paid_at, '-5 hours') BETWEEN ?1 AND ?2 AND (?3 IS NULL OR i.business = ?3)").bind(from, to, biz),
    ]);
    const uns = await db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.scheduled_for IS NULL AND j.status IN ('scheduled','in_progress') AND (?1 IS NULL OR j.business = ?1) ORDER BY j.id DESC LIMIT 30`).bind(biz).all();
    return json({ ok: true, jobs: jobs.results, follow_ups: fus.results, unscheduled: uns.results, paid: loose.results });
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
    await processInbox(db, (msg) => notifyOffice(db, env, msg)).catch(() => 0);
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
      const lp = await db.prepare('SELECT id, caption, created_at FROM lead_photos WHERE contact_id = ? ORDER BY id DESC LIMIT 40').bind(id).all();
      return json({ ok: true, contact: c, jobs: jobs.results, notes: dedupeEmails(notes.results), photos: lp.results, limited: true });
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
      const rows = await db.prepare(`SELECT ${CONTACT_COLS.replace('details,', 'substr(details, 1, 240) AS details,')} FROM contacts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY urgent DESC, CASE WHEN follow_up IS NULL THEN 1 ELSE 0 END, follow_up, id DESC LIMIT 500`).bind(...args).all();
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
      // The whole record in one trip to the database.
      const [cr, jobs, notes, qr, pt, lp] = await db.batch([
        db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(id),
        db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.contact_id = ? ORDER BY j.id DESC`).bind(id),
        db.prepare('SELECT n.id, n.job_id, n.kind, n.body, n.author, n.created_at, j.title AS job_title FROM notes n LEFT JOIN jobs j ON j.id = n.job_id WHERE n.contact_id = ? ORDER BY n.id DESC LIMIT 300').bind(id),
        db.prepare(`SELECT ${QUOTE_COLS} FROM quotes q JOIN contacts c ON c.id = q.contact_id LEFT JOIN jobs j ON j.id = q.job_id WHERE q.contact_id = ? ORDER BY q.id DESC LIMIT 50`).bind(id),
        db.prepare('SELECT portal_token FROM contacts WHERE id = ?').bind(id),
        db.prepare('SELECT id, caption, created_at FROM lead_photos WHERE contact_id = ? ORDER BY id DESC LIMIT 40').bind(id),
      ]);
      const c = cr.results[0];
      if (!c) return json({ ok: false, error: 'Not found' }, 404);
      let quotes = [], portal = null;
      if (!isTech) {
        quotes = qr.results.map(quoteOut).map((x) => ({ id: x.id, number: x.number, status: x.status, low: x.low, high: x.high, total: x.total, job_id: x.job_id }));
        portal = pt.results[0] && pt.results[0].portal_token;
      }
      return json({ ok: true, contact: c, jobs: jobs.results, notes: dedupeEmails(notes.results), quotes, portal, photos: lp.results });
    }
    if (id && !sub && m === 'PUT') {
      const f = contactFields(body, true);
      if ('name' in f && !f.name) return json({ ok: false, error: 'Add a name.' }, 400);
      if (f.status === 'won' && !('kind' in f)) f.kind = 'customer';
      if ('sms_opt_in' in body) {
        const was = await db.prepare('SELECT sms_opt_in FROM contacts WHERE id = ?').bind(id).first();
        if (was && was.sms_opt_in === 0) return json({ ok: false, error: 'They replied STOP. Only they can turn texts back on, by texting START.' }, 400);
        f.sms_opt_in = body.sms_opt_in === true || body.sms_opt_in === 1 || body.sms_opt_in === '1' ? 1 : body.sms_opt_in === false || body.sms_opt_in === 0 || body.sms_opt_in === '0' ? 0 : null;
        f.sms_opt_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
        f.sms_opt_source = orNull(oneLine(body.sms_opt_source, 80)) || ('Set by ' + (user.name || user.username));
      }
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
        db.prepare('DELETE FROM quotes WHERE contact_id = ?').bind(id),
        db.prepare('DELETE FROM lead_photos WHERE contact_id = ?').bind(id),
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
      if (!('status' in body) && 'checklist' in body) { Object.keys(body).forEach((k) => { if (k !== 'checklist') delete body[k]; }); }
      else {
      if (!['scheduled', 'in_progress', 'done'].includes(body.status)) return json({ ok: false, error: 'You can mark the job started or done. Ask the office for other changes.' }, 400);
      const cur = await db.prepare('SELECT status FROM jobs WHERE id = ?').bind(id).first();
      if (cur && ['invoiced', 'paid', 'lost', 'cancelled'].includes(cur.status)) return json({ ok: false, error: 'This job is already billed. Ask the office to change it.' }, 400);
      Object.keys(body).forEach((k) => { if (k !== 'status') delete body[k]; });
      }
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
      else if (st === 'schedule') { const t = isDate(url.searchParams.get('today')) ? url.searchParams.get('today') : todayET(); andW("j.scheduled_for >= ? AND j.status NOT IN ('lost','paid','cancelled')"); args.push(t); }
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
      if (f.status === 'quote') await db.prepare("UPDATE contacts SET status = 'quoted', updated_at = datetime('now') WHERE id = ? AND kind = 'lead' AND status IN ('new','contacted','outreach','prospect','c1','c2','c3','i1','i2','i3')").bind(cid).run();
      else if (f.status !== 'lost') await db.prepare("UPDATE contacts SET kind = 'customer', status = 'won', won_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND kind = 'lead'").bind(cid).run();
      if (f.status === 'scheduled' && f.scheduled_for) await queueText(db, 'job_scheduled', cid, newId);
      return json({ ok: true, id: newId });
    }
    if (id && sub === 'photos') {
      if (m === 'GET' && !parts[3]) {
        const rows = await db.prepare('SELECT p.id, p.caption, p.ai_text, p.created_at, u.name AS by_name FROM job_photos p LEFT JOIN users u ON u.id = p.created_by WHERE p.job_id = ? ORDER BY p.id DESC LIMIT 60').bind(id).all();
        return json({ ok: true, photos: rows.results });
      }
      if (m === 'POST' && !parts[3]) {
        const mm = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data || ''));
        if (!mm || mm[2].length > 2000000) return json({ ok: false, error: 'That photo could not be read. Try a smaller one.' }, 400);
        if (!(await db.prepare('SELECT id FROM jobs WHERE id = ?').bind(id).first())) return json({ ok: false, error: 'Not found' }, 404);
        const n = await db.prepare('SELECT COUNT(*) AS n FROM job_photos WHERE job_id = ?').bind(id).first();
        if (n.n >= 60) return json({ ok: false, error: 'This job already has 60 photos.' }, 400);
        const r = await db.prepare('INSERT INTO job_photos (job_id, mime, data, caption, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, 'image/' + mm[1], mm[2], orNull(oneLine(body.caption, 200)), user.id).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      const pid = /^\d+$/.test(parts[3] || '') ? Number(parts[3]) : null;
      if (pid && parts[4] === 'ask' && m === 'POST') {
        const ph = await db.prepare('SELECT p.id, p.data, p.mime, j.title, j.service, j.details FROM job_photos p JOIN jobs j ON j.id = p.job_id WHERE p.id = ? AND p.job_id = ?').bind(pid, id).first();
        if (!ph) return json({ ok: false, error: 'Not found' }, 404);
        if (!env.AI) return json({ ok: false, error: 'Jarvis is not switched on yet.' }, 503);
        const q = oneLine(body.question, 300);
        let seen = '';
        try {
          const bytes = [...unb64(ph.data)];
          const v = await env.AI.run('@cf/llava-hf/llava-1.5-7b-hf', { image: bytes, prompt: 'Describe this job-site photo for a tradesman: the equipment or part, make or model if readable, its condition, and any visible damage, wear, leaks, rust or loose parts. Be specific and short.', max_tokens: 350 });
          seen = String((v && (v.description || v.response)) || '').trim();
        } catch (e) { return json({ ok: false, error: 'Jarvis could not read the photo just now. Try again in a minute.' }, 424); }
        let answer = seen;
        try {
          const sys = `You are Jarvis, the assistant for J&J Coastal Complete (handyman, mobile mechanic for cars, trucks, boats and jet skis, and J&J Industrial Worx millwright work). A photo from a job was described by an image model (it can be wrong). Using that description and the job details, explain in plain words what the job likely is, what to check next, likely parts or tools, safety notes, and answer Jaden's question if he asked one. Say clearly when you are unsure. Keep it under 180 words, short lines, no markdown headers.\n\n${KNOWLEDGE}`;
          const u = `Job: ${ph.title || ''}${ph.service ? ' (' + ph.service + ')' : ''}\nJob notes: ${clip(ph.details, 600) || 'none'}\nPhoto description: ${seen}\nJaden's question: ${q || 'What am I looking at and what should I do next?'}`;
          const o = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages: [{ role: 'system', content: sys }, { role: 'user', content: u }], max_tokens: 500, temperature: 0.3 });
          if (o && o.response) answer = String(o.response).trim();
        } catch {}
        const textOut = clip((q ? 'Q: ' + q + '\n' : '') + answer + (seen && answer !== seen ? '\n\nWhat the photo shows: ' + seen : ''), 4000);
        await db.prepare('UPDATE job_photos SET ai_text = ? WHERE id = ?').bind(textOut, pid).run();
        return json({ ok: true, text: textOut });
      }
      if (pid && m === 'DELETE') { await db.prepare('DELETE FROM job_photos WHERE id = ? AND job_id = ?').bind(pid, id).run(); return json({ ok: true }); }
    }
    if (id && sub === 'trip' && m === 'POST') {
      // On my way / I'm here. Going starts the job timer, so location is shared only while clocked in (with consent).
      const jb = await db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.id = ?`).bind(id).first();
      if (!jb) return json({ ok: false, error: 'Not found' }, 404);
      if (body.action === 'go') {
        const open = await db.prepare('SELECT id, job_id FROM time_entries WHERE user_id = ? AND ended_at IS NULL').bind(user.id).first();
        const stmts = [];
        if (open && open.job_id !== id) stmts.push(db.prepare("UPDATE time_entries SET ended_at = datetime('now'), minutes = MAX(1, CAST(ROUND((julianday('now') - julianday(started_at)) * 1440) AS INTEGER)) WHERE id = ?").bind(open.id));
        if (!open || open.job_id !== id) stmts.push(db.prepare("INSERT INTO time_entries (job_id, user_id, note) VALUES (?, ?, 'Drive')").bind(id, user.id));
        stmts.push(db.prepare("UPDATE jobs SET enroute_at = datetime('now'), enroute_by = ?, arrived_at = NULL, eta_min = NULL, eta_mi = NULL, eta_src = NULL, eta_calc_at = NULL, updated_at = datetime('now') WHERE id = ?").bind(user.id, id));
        await db.batch(stmts);
        await geocodeJob(db, jb, env);
        const u = await db.prepare('SELECT loc_consent_at FROM users WHERE id = ?').bind(user.id).first();
        return json({ ok: true, needs_consent: !(u && u.loc_consent_at) });
      }
      if (body.action === 'here') {
        await db.prepare("UPDATE jobs SET arrived_at = COALESCE(arrived_at, datetime('now')), enroute_at = COALESCE(enroute_at, datetime('now')), enroute_by = COALESCE(enroute_by, ?), eta_min = 0, status = CASE WHEN status = 'scheduled' THEN 'in_progress' ELSE status END, updated_at = datetime('now') WHERE id = ?").bind(user.id, id).run();
        return json({ ok: true });
      }
      if (body.action === 'cancel') {
        await db.prepare("UPDATE jobs SET enroute_at = NULL, enroute_by = NULL, arrived_at = NULL, eta_min = NULL, eta_mi = NULL, eta_src = NULL, eta_calc_at = NULL WHERE id = ?").bind(id).run();
        return json({ ok: true });
      }
      return json({ ok: false, error: 'Bad request' }, 400);
    }
    if (id && sub === 'clock' && m === 'POST') {
      const jb = await db.prepare('SELECT id, contact_id, title FROM jobs WHERE id = ?').bind(id).first();
      if (!jb) return json({ ok: false, error: 'Not found' }, 404);
      const open = await db.prepare('SELECT id, job_id FROM time_entries WHERE user_id = ? AND ended_at IS NULL').bind(user.id).first();
      if (body.action === 'in') {
        if (open && open.job_id === id) return json({ ok: true });
        const stmts = [];
        if (open) stmts.push(db.prepare("UPDATE time_entries SET ended_at = datetime('now'), minutes = MAX(1, CAST(ROUND((julianday('now') - julianday(started_at)) * 1440) AS INTEGER)) WHERE id = ?").bind(open.id));
        stmts.push(db.prepare('INSERT INTO time_entries (job_id, user_id) VALUES (?, ?)').bind(id, user.id));
        stmts.push(db.prepare("UPDATE jobs SET status = 'in_progress', updated_at = datetime('now') WHERE id = ? AND status = 'scheduled'").bind(id));
        await db.batch(stmts);
        return json({ ok: true, switched: !!open });
      }
      if (body.action === 'out') {
        if (!open || open.job_id !== id) return json({ ok: false, error: 'Your timer is not running on this job.' }, 400);
        await db.prepare("UPDATE time_entries SET ended_at = datetime('now'), minutes = MAX(1, CAST(ROUND((julianday('now') - julianday(started_at)) * 1440) AS INTEGER)), note = ? WHERE id = ?").bind(orNull(oneLine(body.note, 200)), open.id).run();
        await db.prepare('DELETE FROM user_locations WHERE user_id = ?').bind(user.id).run();
        return json({ ok: true });
      }
      return json({ ok: false, error: 'Bad request' }, 400);
    }
    if (id && sub === 'costs') {
      if (m === 'POST' && !parts[3]) {
        const amt = parseFloat(String(body.amount ?? '').replace(/[$,\s]/g, ''));
        const desc = oneLine(body.description, 200);
        if (!desc || !Number.isFinite(amt) || amt < 0 || amt > 1e7) return json({ ok: false, error: 'Add what it was and what it cost.' }, 400);
        const kind = COST_KINDS.includes(body.kind) ? body.kind : 'parts';
        if (!(await db.prepare('SELECT id FROM jobs WHERE id = ?').bind(id).first())) return json({ ok: false, error: 'Not found' }, 404);
        await db.prepare('INSERT INTO job_costs (job_id, kind, description, amount, created_by) VALUES (?, ?, ?, ?, ?)').bind(id, kind, desc, cents(amt), user.id).run();
        return json({ ok: true });
      }
      if (m === 'DELETE' && /^\d+$/.test(parts[3] || '')) {
        await db.prepare('DELETE FROM job_costs WHERE id = ? AND job_id = ?').bind(Number(parts[3]), id).run();
        return json({ ok: true });
      }
    }
    if (id && m === 'GET') {
      // The whole job in one trip to the database.
      const [jr, notes, invs, costs, times, mine, qr] = await db.batch([
        db.prepare(`SELECT ${JOB_COLS} FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.id = ?`).bind(id),
        db.prepare('SELECT id, body, author, created_at FROM notes WHERE job_id = ? ORDER BY id DESC').bind(id),
        db.prepare('SELECT id, number, status, total, due_date FROM invoices WHERE job_id = ? ORDER BY id DESC').bind(id),
        db.prepare('SELECT k.id, k.kind, k.description, k.amount, k.created_at, u.name AS by_name FROM job_costs k LEFT JOIN users u ON u.id = k.created_by WHERE k.job_id = ? ORDER BY k.id').bind(id),
        db.prepare("SELECT t.user_id, u.name AS user_name, SUM(COALESCE(t.minutes, CAST(ROUND((julianday('now') - julianday(t.started_at)) * 1440) AS INTEGER))) AS minutes, COUNT(*) AS visits, MAX(CASE WHEN t.ended_at IS NULL THEN t.started_at END) AS running_since FROM time_entries t JOIN users u ON u.id = t.user_id WHERE t.job_id = ? GROUP BY t.user_id").bind(id),
        db.prepare('SELECT job_id, started_at FROM time_entries WHERE user_id = ? AND ended_at IS NULL').bind(user.id),
        db.prepare(`SELECT ${QUOTE_COLS} FROM quotes q JOIN contacts c ON c.id = q.contact_id LEFT JOIN jobs j ON j.id = q.job_id WHERE q.job_id = ? ORDER BY q.id DESC`).bind(id),
      ]);
      const j = jr.results[0];
      if (!j) return json({ ok: false, error: 'Not found' }, 404);
      const qs = isTech ? { results: [] } : qr;
      return json({ ok: true, job: j, notes: notes.results, invoices: invs.results, costs: costs.results, time: times.results, my_timer: mine.results[0] || null, quotes: qs.results.map(quoteOut).map((x) => ({ id: x.id, number: x.number, status: x.status, low: x.low, high: x.high, total: x.total })) });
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
      await db.batch([db.prepare('UPDATE notes SET job_id = NULL WHERE job_id = ?').bind(id), db.prepare('UPDATE quotes SET job_id = NULL WHERE job_id = ?').bind(id), db.prepare('DELETE FROM job_costs WHERE job_id = ?').bind(id), db.prepare('DELETE FROM job_photos WHERE job_id = ?').bind(id), db.prepare('DELETE FROM time_entries WHERE job_id = ?').bind(id), db.prepare('DELETE FROM jobs WHERE id = ?').bind(id)]);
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
      catch (e) { console.log('brain error', e && e.message); return json({ ok: false, error: 'The assistant could not answer just now. Try again in a minute.' }, 424); }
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
    if (id && sub === 'reset' && m === 'POST') {
      if (id === user.id) return json({ ok: false, error: 'Change your own password above.' }, 400);
      const code = newResetCode();
      await db.batch([
        db.prepare('DELETE FROM reset_codes WHERE user_id = ?').bind(id),
        db.prepare("INSERT INTO reset_codes (code_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+24 hours'))").bind(await sha256(code.replace(/-/g, '')), id),
      ]);
      return json({ ok: true, code });
    }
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
      if (await db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(username).first()) return json({ ok: false, error: 'That username is taken.' }, 400);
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

// ---------- texting and calling (Twilio) ----------
// Every text goes out on a person's press in the app. Nothing here sends on its own except Twilio's own STOP reply.
const STOP_WORDS = ['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'optout', 'revoke'];
const START_WORDS = ['start', 'unstop'];
const p10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const e164 = (p) => { const d = String(p || '').replace(/\D/g, ''); if (d.length === 10) return '+1' + d; if (d.length === 11 && d[0] === '1') return '+' + d; return null; };
const PHONE_SQL = "substr(replace(replace(replace(replace(replace(replace(phone,'(',''),')',''),'-',''),' ',''),'.',''),'+',''), -10)";
const MSG_COLS = 'm.id, m.contact_id, m.channel, m.direction, m.status, m.body, m.subject, m.from_num, m.to_num, m.campaign_id, m.error, m.author, m.read_at, m.created_at';

async function encKey(db, env) {
  let raw;
  if (env.CRM_SECRET && String(env.CRM_SECRET).length >= 32) raw = await crypto.subtle.digest('SHA-256', enc.encode(env.CRM_SECRET));
  else {
    await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('enc_key', ?)").bind(randHex(32)).run();
    const k = await db.prepare("SELECT value FROM settings WHERE key = 'enc_key'").first();
    raw = Uint8Array.from(k.value.match(/../g).map((h) => parseInt(h, 16)));
  }
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(db, env, s) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encKey(db, env), enc.encode(s)); return b64(iv) + '.' + b64(ct); }
async function unseal(db, env, s) { const [a, b] = String(s).split('.'); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(a) }, await encKey(db, env), unb64(b))); }

// Photos people text in stay at Twilio. The CRM shows them by fetching each one with the Twilio login, only for a signed-in owner or office user.
function twilioMediaOk(u, conf) {
  return !!conf && typeof u === 'string' && u.startsWith('https://api.twilio.com/2010-04-01/Accounts/' + conf.sid + '/Messages/') && /\/Media\/ME[0-9a-f]{32}$/i.test(u);
}
async function backfillMedia(db, conf, rows) {
  // Texts that came in before photos were saved: ask Twilio which photos each one had.
  const need = rows.filter((r) => r.direction === 'in' && r.channel === 'sms' && /\[\d+ photos?( sent, open them in Twilio)?\]$/.test(r.body || '') && !(r.media && r.media.length)).slice(-12);
  for (const r of need) {
    const row = await db.prepare('SELECT sid FROM messages WHERE id = ?').bind(r.id).first();
    if (!row || !/^MM[0-9a-f]{32}$/i.test(row.sid || '')) continue;
    try {
      const j = await twilio(conf, '/Messages/' + row.sid + '/Media.json', null, 'GET');
      for (const md of j.media_list || []) {
        const mu = 'https://api.twilio.com/2010-04-01/Accounts/' + conf.sid + '/Messages/' + row.sid + '/Media/' + md.sid;
        if (twilioMediaOk(mu, conf)) await db.prepare('INSERT OR IGNORE INTO msg_media (message_id, url, mime) VALUES (?, ?, ?)').bind(r.id, mu, oneLine(md.content_type || '', 60)).run();
      }
    } catch {}
  }
  return need.length;
}
async function twilioConf(db, env) {
  const rows = await db.prepare("SELECT key, value FROM settings WHERE key IN ('tw_sid','tw_token','tw_from','tw_forward')").all();
  const m = {}; rows.results.forEach((r) => { m[r.key] = r.value; });
  if (!m.tw_sid || !m.tw_token || !m.tw_from) return null;
  try { return { sid: m.tw_sid, token: await unseal(db, env, m.tw_token), from: m.tw_from, forward: m.tw_forward || null }; } catch { return null; }
}
async function twilio(conf, path, params, method = 'POST') {
  const base = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(conf.sid)}${path}`;
  const r = await fetch(method === 'GET' && params ? base + '?' + new URLSearchParams(params) : base, {
    method, headers: { Authorization: 'Basic ' + btoa(conf.sid + ':' + conf.token), ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: method === 'POST' ? new URLSearchParams(params) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message ? 'Twilio: ' + j.message : 'Twilio did not accept that (' + r.status + ').');
  return j;
}
async function validTwilio(req, conf, params) {
  const sig = req.headers.get('X-Twilio-Signature');
  if (!sig || !conf) return false;
  const data = req.url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const key = await crypto.subtle.importKey('raw', enc.encode(conf.token), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  return safeEqual(b64(await crypto.subtle.sign('HMAC', key, enc.encode(data))), sig);
}
const twiml = (x) => new Response('<?xml version="1.0" encoding="UTF-8"?><Response>' + x + '</Response>', { headers: { 'Content-Type': 'text/xml' } });
const xesc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

function canText(c) {
  if (!c) return 'Not found.';
  if (!e164(c.phone)) return 'There is no US phone number on this record.';
  if (c.sms_opt_in === 0) return (c.name || 'They') + ' asked not to get texts.';
  return null;
}
async function sendSms(db, env, origin, user, c, body, campaignId) {
  const conf = await twilioConf(db, env);
  if (!conf) throw new Error('Texting is not set up yet. Add your Twilio details in Settings.');
  const why = canText(c); if (why) throw new Error(why);
  const text = clip(body, 1500);
  if (!text) throw new Error('Write the text first.');
  const msg = await twilio(conf, '/Messages.json', { To: e164(c.phone), From: conf.from, Body: text, StatusCallback: origin + '/crm/twilio/status' });
  await db.batch([
    db.prepare("INSERT INTO messages (contact_id, channel, direction, status, body, from_num, to_num, sid, campaign_id, author) VALUES (?, 'sms', 'out', ?, ?, ?, ?, ?, ?, ?)").bind(c.id, msg.status || 'queued', text, conf.from, e164(c.phone), msg.sid || null, campaignId || null, user ? user.name || user.username : 'J&J'),
    db.prepare("UPDATE contacts SET updated_at = datetime('now') WHERE id = ?").bind(c.id),
  ]);
  return msg;
}

async function draftTextReply(env, db, contactId) {
  if (!env.AI) return;
  const c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(contactId).first();
  if (!c || c.sms_opt_in === 0) return;
  const hist = await db.prepare("SELECT direction, body, created_at FROM messages WHERE contact_id = ? AND channel = 'sms' AND status <> 'draft' ORDER BY id DESC LIMIT 12").bind(contactId).all();
  const jobs = await db.prepare('SELECT title, status, amount, scheduled_for, start_time FROM jobs WHERE contact_id = ? ORDER BY id DESC LIMIT 5').bind(contactId).all();
  const sys = `You write text message replies for Jaden Meadows of J&J. Use only the facts below and the conversation. Reply with ONLY JSON: {"body":"the text"}. Keep it under 320 characters, friendly, plain, first person, signed "Jaden". Never promise a date or a final price; offer a free estimate or ask for photos, make and model, or the address as needed. If they said stop or not interested, reply {"body":""}.\n\n${KNOWLEDGE}`;
  const convo = hist.results.reverse().map((h) => (h.direction === 'in' ? 'Them: ' : 'Jaden: ') + h.body).join('\n');
  const user = `Customer record: ${JSON.stringify({ name: c.name, company: c.company, service: c.service, business: c.business, status: c.status, kind: c.kind, address: c.address, details: (c.details || '').slice(0, 600) })}\nTheir jobs: ${JSON.stringify(jobs.results)}\nConversation (newest last):\n${convo}\n\nWrite Jaden's next text.`;
  let out;
  try { out = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages: [{ role: 'system', content: sys }, { role: 'user', content: user }], max_tokens: 300, temperature: 0.4, response_format: { type: 'json_object' } }); } catch { return; }
  let body = '';
  const r = out && (out.response ?? out.result ?? out);
  try { body = typeof r === 'object' ? r.body : JSON.parse(String(r).match(/\{[\s\S]*\}/)[0]).body; } catch { body = ''; }
  body = clip(body, 600);
  if (!body) return;
  await db.prepare("DELETE FROM messages WHERE contact_id = ? AND channel = 'sms' AND status = 'draft' AND author = 'Jarvis'").bind(contactId).run();
  await db.prepare("INSERT INTO messages (contact_id, channel, direction, status, body, author) VALUES (?, 'sms', 'out', 'draft', ?, 'Jarvis')").bind(contactId, body).run();
}

async function twilioWebhook(req, db, env, path, ctx) {
  const form = await req.formData().catch(() => null);
  const params = {}; if (form) for (const [k, v] of form.entries()) params[k] = String(v);
  const conf = await twilioConf(db, env);
  if (!(await validTwilio(req, conf, params))) return new Response('Forbidden', { status: 403 });
  const url = new URL(req.url);

  if (path === '/twilio/status') {
    if (params.MessageSid) await db.prepare('UPDATE messages SET status = ?, error = ? WHERE sid = ?').bind(oneLine(params.MessageStatus, 20), params.ErrorCode ? 'Error ' + oneLine(params.ErrorCode, 10) : null, params.MessageSid).run();
    return new Response('', { status: 204 });
  }

  // Find who it is (or add them as a new lead).
  const fromNum = params.From || '';
  let c = p10(fromNum).length === 10 ? await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE ${PHONE_SQL} = ? ORDER BY CASE kind WHEN 'customer' THEN 0 ELSE 1 END, id LIMIT 1`).bind(p10(fromNum)).first() : null;

  if (path === '/twilio/sms') {
    const body = clip(params.Body, 1600);
    if (!c) {
      const d = p10(fromNum);
      const nid = await insert(db, 'contacts', { kind: 'lead', status: 'new', name: `Text from (${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`, phone: fromNum, source: 'Text', business: 'J&J Coastal' });
      c = await db.prepare(`SELECT ${CONTACT_COLS} FROM contacts WHERE id = ?`).bind(nid).first();
    }
    const nMedia = Math.min(10, Number(params.NumMedia || 0) || 0);
    const media = nMedia > 0 ? (body ? ' ' : '') + '[' + nMedia + ' photo' + (nMedia > 1 ? 's' : '') + ']' : '';
    const ins = await db.prepare("INSERT OR IGNORE INTO messages (contact_id, channel, direction, status, body, from_num, to_num, sid, author) VALUES (?, 'sms', 'in', 'received', ?, ?, ?, ?, ?)").bind(c.id, body + media, fromNum, params.To || null, params.MessageSid || null, c.name).run();
    if (nMedia && ins.meta && ins.meta.changes) {
      const mid = ins.meta.last_row_id;
      for (let i = 0; i < nMedia; i++) {
        const mu = String(params['MediaUrl' + i] || '');
        if (twilioMediaOk(mu, conf)) await db.prepare('INSERT OR IGNORE INTO msg_media (message_id, url, mime) VALUES (?, ?, ?)').bind(mid, mu, oneLine(params['MediaContentType' + i] || '', 60)).run();
      }
    }
    const word = body.toLowerCase().replace(/[^a-z]/g, '');
    if (STOP_WORDS.includes(word)) {
      await db.prepare("UPDATE contacts SET sms_opt_in = 0, sms_opt_at = datetime('now'), sms_opt_source = 'Texted STOP', updated_at = datetime('now') WHERE id = ?").bind(c.id).run();
      await db.prepare("DELETE FROM messages WHERE contact_id = ? AND status = 'draft' AND channel = 'sms'").bind(c.id).run();
    } else if (START_WORDS.includes(word)) {
      await db.prepare("UPDATE contacts SET sms_opt_in = 1, sms_opt_at = datetime('now'), sms_opt_source = 'Texted START', updated_at = datetime('now') WHERE id = ?").bind(c.id).run();
    } else {
      // A real text back puts a cold contact on the pipeline, and gets a follow-up today.
      await db.prepare("UPDATE contacts SET status = CASE WHEN kind = 'lead' AND status IN ('outreach','prospect') THEN 'contacted' ELSE status END, follow_up = CASE WHEN follow_up IS NULL OR follow_up > ?2 THEN ?2 ELSE follow_up END, updated_at = datetime('now') WHERE id = ?1").bind(c.id, todayET()).run();
      if (ctx && ctx.waitUntil) ctx.waitUntil(notifyOffice(db, env, { title: 'Text from ' + (c.name || fromNum), body: clip(body + media, 140), url: '/crm/#/texts/' + c.id }).catch(() => {}));
      if (ctx && ctx.waitUntil) ctx.waitUntil(draftTextReply(env, db, c.id).catch(() => {}));
      if (findAddress(body)) {
        const mrow = params.MessageSid ? await db.prepare('SELECT id FROM messages WHERE sid = ?').bind(params.MessageSid).first() : null;
        const job = addressFromText(db, env, c, mrow ? mrow.id : null, body, url.origin).catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      }
    }
    return twiml('');
  }

  if (path === '/twilio/voice') {
    if (c) await db.prepare('INSERT INTO notes (contact_id, body, author, kind) VALUES (?, ?, ?, ?)').bind(c.id, 'Called the business line from ' + fromNum + '.', c.name, 'call_in').run();
    if (!conf.forward) return twiml('<Say>Thanks for calling J and J. Please text this number and we will get right back to you.</Say>');
    return twiml(`<Dial answerOnBridge="true" timeout="25" callerId="${xesc(fromNum)}"><Number>${xesc(conf.forward)}</Number></Dial>`);
  }

  if (path === '/twilio/bridge') {
    const to = e164(url.searchParams.get('to'));
    if (!to) return twiml('<Say>Sorry, that number is not valid.</Say>');
    return twiml(`<Say>Connecting your call.</Say><Dial callerId="${xesc(conf.from)}" answerOnBridge="true"><Number>${xesc(to)}</Number></Dial>`);
  }
  return new Response('Not found', { status: 404 });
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
        if (f.status === 'quote') await db.prepare("UPDATE contacts SET status = 'quoted', updated_at = datetime('now') WHERE id = ? AND kind = 'lead' AND status IN ('new','contacted','outreach','prospect','c1','c2','c3','i1','i2','i3')").bind(cid).run();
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
      else if (a.type === 'create_quote' && cid) {
        let jid = Number(a.job_id) || null;
        if (jid && !(await db.prepare('SELECT id FROM jobs WHERE id = ? AND contact_id = ?').bind(jid, cid).first())) jid = null;
        const options = quoteOptions(a.options);
        if (!options.length) continue;
        const c = await db.prepare('SELECT business FROM contacts WHERE id = ?').bind(cid).first();
        const r = await db.prepare("INSERT INTO quotes (contact_id, job_id, status, options, notes, valid_until, token, business, created_by) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?)")
          .bind(cid, jid, JSON.stringify(options), orNull(clip(a.notes, 1500)), addDays(todayET(), 30), randHex(16), (c && c.business) || null, user.id).run();
        const nid = r.meta.last_row_id;
        await db.prepare('UPDATE quotes SET number = ? WHERE id = ?').bind('Q-' + (1000 + nid), nid).run();
        a.done = true; a.link = '#/quote/' + nid;
      }
    } catch (e) { console.log('jarvis apply', a.type, e && e.message); }
  }
}

// ---------- invoices ----------
const INV_COLS = 'i.id, i.number, i.contact_id, i.job_id, i.status, i.items, i.subtotal, i.tax_rate, i.tax, i.total, i.due_date, i.notes, i.pay_link, i.stripe_link, i.token, i.business, i.created_by, i.paid_method, i.created_at, i.updated_at, i.sent_at, i.paid_at, i.reminded_at, i.remind_count, c.name AS contact_name, c.company AS contact_company, c.email AS contact_email, c.phone AS contact_phone, c.address AS contact_address, j.title AS job_title, j.location AS job_location';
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

async function invoicePage(db, token, env) {
  if (env) {
    const pre = await db.prepare("SELECT id, number, contact_id, job_id, total, status, stripe_link FROM invoices WHERE token = ? AND status = 'sent' AND stripe_link IS NOT NULL").bind(token).first();
    if (pre) await stripeSync(db, env, pre).catch(() => {});
  }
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

// ---------- quotes and the customer page ----------
const QUOTE_STATUSES = ['draft', 'sent', 'approved', 'declined'];
const QUOTE_COLS = 'q.id, q.number, q.contact_id, q.job_id, q.status, q.options, q.tax_rate, q.chosen, q.deposit_pct, q.notes, q.valid_until, q.token, q.business, q.created_by, q.signer, q.created_at, q.updated_at, q.sent_at, q.decided_at, c.name AS contact_name, c.company AS contact_company, c.email AS contact_email, c.phone AS contact_phone, c.address AS contact_address, j.title AS job_title, j.location AS job_location';
const depositPct = (v) => { const n = parseFloat(String(v ?? '0')); return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : 0; };
function quoteOptions(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 3).map((o) => ({ name: oneLine(o && o.name, 60), items: invItems(o && o.items) })).filter((o) => o.items.length);
}
function quoteOut(q) {
  let opts = []; try { opts = JSON.parse(q.options) || []; } catch {}
  const options = opts.map((o) => ({ name: o.name || '', items: o.items || [], ...invTotals(o.items || [], q.tax_rate || 0) }));
  const totals = options.map((o) => o.total);
  const chosen = q.chosen != null && options[q.chosen] ? options[q.chosen] : null;
  return { ...q, options, low: totals.length ? Math.min(...totals) : 0, high: totals.length ? Math.max(...totals) : 0, total: chosen ? chosen.total : totals.length ? Math.min(...totals) : 0, deposit: chosen && q.deposit_pct ? cents(chosen.total * q.deposit_pct / 100) : 0 };
}
const quoteRange = (qo) => (qo.low === qo.high ? money2(qo.low) : `${money2(qo.low)} to ${money2(qo.high)}`);

// Marks a sent quote approved, books the job and moves the client to Won. Returns the job id, or null if it was already closed.
async function approveQuote(db, q, idx, who, signer) {
  const qo = quoteOut(q), o = qo.options[idx];
  const done = await db.prepare("UPDATE quotes SET status = 'approved', chosen = ?, signer = ?, decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status IN ('draft','sent')").bind(idx, signer, q.id).run();
  if (!done.meta.changes) return null;
  let jobId = q.job_id;
  const today = todayET();
  if (jobId) {
    await db.prepare("UPDATE jobs SET amount = ?, status = CASE WHEN status = 'quote' THEN 'scheduled' ELSE status END, follow_up = COALESCE(follow_up, ?), updated_at = datetime('now') WHERE id = ?").bind(o.total, today, jobId).run();
  } else {
    jobId = await insert(db, 'jobs', { contact_id: q.contact_id, title: oneLine(o.name ? `${o.name} (quote ${q.number})` : `Quote ${q.number}`, 160), status: 'scheduled', amount: o.total, business: q.business, follow_up: today, details: clip(o.items.map((it) => (it.qty !== 1 ? it.qty + ' x ' : '') + it.desc).join('\n'), 4000) });
    await db.prepare('UPDATE quotes SET job_id = ? WHERE id = ?').bind(jobId, q.id).run();
  }
  await db.batch([
    db.prepare("UPDATE contacts SET kind = 'customer', status = 'won', won_at = datetime('now'), follow_up = COALESCE(follow_up, ?), updated_at = datetime('now') WHERE id = ? AND (kind = 'lead' OR status != 'won')").bind(today, q.contact_id),
    db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(q.contact_id, jobId, `Quote ${q.number} approved${o.name ? ': ' + o.name : ''} for ${money2(o.total)}. ${who}.${qo.deposit_pct ? ` Deposit asked: ${qo.deposit_pct}% (${money2(cents(o.total * qo.deposit_pct / 100))}).` : ''} Schedule the job.`, signer ? 'Customer page' : 'CRM'),
  ]);
  return jobId;
}

const PUB_CSS = `body{margin:0;background:#f5f6f8;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2328}
.inv{max-width:720px;margin:1.5rem auto;background:#fff;border:1px solid #e3e6ea;border-radius:12px;padding:1.6rem}
.top{display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap}.top h1{margin:0;font-size:1.35rem}h2{font-size:1.05rem;margin:1.6rem 0 .4rem}.muted{color:#6a737d}.small{font-size:.85rem}
.st{display:inline-block;padding:.2rem .6rem;border-radius:6px;font-weight:600;font-size:.85rem;background:#eef1f3}.st.ok{background:#e2f3e7;color:#1d7a3a}.st.no{background:#fbe9e9;color:#a32020}
table{width:100%;border-collapse:collapse;margin:.6rem 0}th,td{text-align:left;padding:.5rem .3rem;border-bottom:1px solid #eceef1;vertical-align:top}th{font-size:.8rem;color:#6a737d;font-weight:600}
td.n,th.n{text-align:right;white-space:nowrap}.tot td{border:0;padding:.2rem .3rem}.grand td{font-size:1.1rem;font-weight:700;border-top:2px solid #1f2328}
.opt{border:1px solid #e3e6ea;border-radius:10px;padding:1rem;margin:1rem 0}.opt.pick{border-color:#0b5f6b;box-shadow:0 0 0 2px #0b5f6b22}.opt h3{margin:0 0 .2rem;font-size:1.05rem}
.btn{display:inline-block;border:0;background:#0b5f6b;color:#fff;text-decoration:none;font:inherit;font-weight:600;padding:.75rem 1.1rem;border-radius:8px;cursor:pointer}.btn.light{background:#eef1f3;color:#1f2328}
input,textarea{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #cfd4da;border-radius:8px;margin:.3rem 0 .6rem}label{font-size:.9rem;font-weight:600}
.box{background:#f7f8fa;border-radius:8px;padding:.8rem 1rem;white-space:pre-wrap;margin-top:.8rem}.row{display:flex;justify-content:space-between;gap:1rem;padding:.6rem 0;border-bottom:1px solid #eceef1}.row a{color:#0b5f6b;font-weight:600}
@media print{body{background:#fff}.inv{border:0;margin:0}form{display:none}}`;
const pubHead = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${hesc(title)}</title><style>${PUB_CSS}</style></head><body>`;
const pubPage = (title, inner, status = 200) => new Response(pubHead(title) + `<div class="inv">${inner}</div></body></html>`, { status, headers: withSec({ 'Content-Type': 'text/html; charset=utf-8' }) });
const brandOf = (biz) => (biz === 'J&J Industrial Worx' ? 'J&J Industrial Worx' : 'J&J Coastal Complete');
const pubTop = (biz, right) => `<div class="top"><div><h1>${hesc(brandOf(biz))}</h1><div class="muted small">J&amp;J Coastal Complete LLC · Madeira Beach, FL<br>727-283-5676 · info@jjcoastalcomplete.pro</div></div><div style="text-align:right">${right}</div></div>`;
const PUB_FOOT = '<p class="muted small" style="margin-top:1.4rem">Questions? Call or text Jaden at 727-283-5676.</p>';
const sameOrigin = (req) => {
  const o = req.headers.get('Origin'), sf = req.headers.get('Sec-Fetch-Site');
  if (sf && !['same-origin', 'none'].includes(sf)) return false;
  return !o || o === new URL(req.url).origin;
};
const quoteByToken = (db, token) => db.prepare(`SELECT ${QUOTE_COLS} FROM quotes q JOIN contacts c ON c.id = q.contact_id LEFT JOIN jobs j ON j.id = q.job_id WHERE q.token = ? AND q.status IN ('sent','approved','declined')`).bind(token).first();

async function quotePage(db, token, msg) {
  const q = await quoteByToken(db, token);
  if (!q) return pubPage('Quote', '<h1>This quote is not available</h1><p class="muted">Ask J&amp;J for a new link: call or text 727-283-5676.</p>', 404);
  const qo = quoteOut(q), today = todayET();
  const expired = q.status === 'sent' && q.valid_until && q.valid_until < today;
  const open = q.status === 'sent' && !expired;
  const who = q.contact_company && q.contact_company !== q.contact_name ? q.contact_company : q.contact_name;
  const badge = q.status === 'approved' ? '<div class="st ok">Approved</div>' : q.status === 'declined' ? '<div class="st no">Declined</div>' : expired ? '<div class="st">Expired</div>' : '<div class="st">Quote</div>';
  const optHtml = qo.options.map((o, i) => {
    const picked = q.status === 'approved' && q.chosen === i;
    if (q.status === 'approved' && !picked) return '';
    return `<div class="opt${picked ? ' pick' : ''}">${qo.options.length > 1 || o.name ? `<h3>${hesc(o.name || 'Option ' + (i + 1))}</h3>` : ''}
<table><thead><tr><th>Work</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>${o.items.map((it) => `<tr><td>${hesc(it.desc)}</td><td class="n">${hesc(it.qty)}</td><td class="n">${money2(it.price)}</td><td class="n">${money2(cents(it.qty * it.price))}</td></tr>`).join('')}</tbody>
<tfoot>${o.tax ? `<tr class="tot"><td colspan="3" class="n">Subtotal</td><td class="n">${money2(o.subtotal)}</td></tr><tr class="tot"><td colspan="3" class="n">Tax (${hesc(q.tax_rate)}%)</td><td class="n">${money2(o.tax)}</td></tr>` : ''}<tr class="grand"><td colspan="3" class="n">Total</td><td class="n">${money2(o.total)}</td></tr></tfoot></table>
${q.deposit_pct ? `<p class="small muted">Deposit to start: ${hesc(q.deposit_pct)}% (${money2(cents(o.total * q.deposit_pct / 100))})</p>` : ''}
${open ? `<form method="post" action="/crm/q/${hesc(token)}/approve"><input type="hidden" name="option" value="${i}"><label>Your name<input name="signer" required minlength="2" maxlength="80" autocomplete="name"></label><button class="btn" type="submit">Approve ${qo.options.length > 1 ? 'this option' : 'this quote'}</button></form>` : ''}</div>`;
  }).join('');
  const inner = pubTop(q.business, `${badge}<div><b>${hesc(q.number)}</b></div><div class="muted small">Sent ${hesc(niceDate((q.sent_at || q.created_at).slice(0, 10)))}</div>${open && q.valid_until ? `<div class="small">Good until ${hesc(niceDate(q.valid_until))}</div>` : ''}`) +
    `<p style="margin-top:1.2rem"><span class="muted small">Prepared for</span><br><b>${hesc(who)}</b>${who !== q.contact_name ? '<br>' + hesc(q.contact_name) : ''}${q.job_location || q.contact_address ? '<br>' + hesc(q.job_location || q.contact_address) : ''}</p>` +
    (msg ? `<div class="box"><b>${hesc(msg)}</b></div>` : '') +
    (q.status === 'approved' ? `<p><b>Approved${q.signer ? ' by ' + hesc(q.signer) : ''}${q.decided_at ? ' on ' + hesc(niceDate(q.decided_at.slice(0, 10))) : ''}. Thank you! Jaden will reach out to set the day.</b></p>` : '') +
    (q.status === 'declined' ? '<p><b>This quote was declined.</b> If you change your mind, call or text 727-283-5676.</p>' : '') +
    (expired ? '<p><b>This quote has expired.</b> Call or text 727-283-5676 for an updated price.</p>' : '') +
    (qo.options.length > 1 && open ? '<p class="muted">Pick the option that fits you best.</p>' : '') + optHtml +
    (q.notes ? `<div class="box">${hesc(q.notes)}</div>` : '') +
    (open ? `<form method="post" action="/crm/q/${hesc(token)}/decline" style="margin-top:1rem"><button class="btn light" type="submit">No thanks, decline this quote</button></form>` : '') + PUB_FOOT;
  return pubPage(`${brandOf(q.business)} quote ${q.number}`, inner);
}

async function quoteAction(req, db, token, action) {
  if (!sameOrigin(req)) return text('Bad request', 'text/plain', 400);
  const q = await quoteByToken(db, token);
  if (!q) return quotePage(db, token);
  if (q.status !== 'sent' || (q.valid_until && q.valid_until < todayET())) return quotePage(db, token);
  const form = await req.formData().catch(() => null);
  if (action === 'decline') {
    const done = await db.prepare("UPDATE quotes SET status = 'declined', decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'sent'").bind(q.id).run();
    if (done.meta.changes) await db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(q.contact_id, q.job_id, `Quote ${q.number} was declined by the customer on their quote page.`, 'Customer page').run();
    return quotePage(db, token, 'Got it. This quote is declined. Thanks for letting us know.');
  }
  const idx = Number(form && form.get('option'));
  const signer = oneLine(form && form.get('signer'), 80);
  const qo = quoteOut(q);
  if (!Number.isInteger(idx) || !qo.options[idx] || signer.length < 2) return quotePage(db, token, 'Type your name, then tap Approve.');
  await approveQuote(db, q, idx, `Approved by ${signer} on the quote page`, signer);
  return quotePage(db, token);
}

async function portalPage(db, token, msg) {
  const c = await db.prepare('SELECT id, name, company, business FROM contacts WHERE portal_token = ?').bind(token).first();
  if (!c) return pubPage('Your page', '<h1>This page is not available</h1><p class="muted">Ask J&amp;J for a new link: call or text 727-283-5676.</p>', 404);
  const today = todayET();
  const [qs, js, is] = await db.batch([
    db.prepare("SELECT id, number, status, options, tax_rate, chosen, deposit_pct, valid_until, token, sent_at, decided_at FROM quotes WHERE contact_id = ? AND status IN ('sent','approved','declined') ORDER BY id DESC LIMIT 20").bind(c.id),
    db.prepare("SELECT title, scheduled_for, start_time, location, status FROM jobs WHERE contact_id = ? AND status IN ('scheduled','in_progress') AND (scheduled_for IS NULL OR scheduled_for >= ?) ORDER BY CASE WHEN scheduled_for IS NULL THEN 1 ELSE 0 END, scheduled_for, start_time LIMIT 20").bind(c.id, today),
    db.prepare("SELECT number, status, total, due_date, token, paid_at FROM invoices WHERE contact_id = ? AND status IN ('sent','paid') ORDER BY id DESC LIMIT 20").bind(c.id),
  ]);
  const first = String(c.name || '').split(' ')[0];
  const t12 = (t) => { if (!t) return ''; const [h, mm] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const inner = pubTop(c.business, '<div class="st">Your page</div>') +
    `<p style="margin-top:1.2rem">Hi ${hesc(first || 'there')}, here is everything you have with us in one place. Keep this link private.</p>` +
    (msg ? `<div class="box"><b>${hesc(msg)}</b></div>` : '') +
    '<h2>Coming up</h2>' + (js.results.length ? js.results.map((j) => `<div class="row"><div><b>${hesc(j.title)}</b><div class="muted small">${hesc(j.location || '')}</div></div><div class="small" style="text-align:right">${j.scheduled_for ? hesc(niceDate(j.scheduled_for)) + (j.start_time ? '<br>' + t12(j.start_time) : '') : 'Day to be set'}</div></div>`).join('') : '<p class="muted">Nothing booked right now.</p>') +
    '<h2>Quotes</h2>' + (qs.results.length ? qs.results.map((q) => { const qo = quoteOut(q); const st = q.status === 'approved' ? 'Approved' : q.status === 'declined' ? 'Declined' : q.valid_until && q.valid_until < today ? 'Expired' : 'Waiting for you'; return `<div class="row"><div><a href="/crm/q/${hesc(q.token)}">${hesc(q.number)}</a><div class="muted small">${hesc(st)}</div></div><div>${q.status === 'approved' ? money2(qo.total) : hesc(quoteRange(qo))}</div></div>`; }).join('') : '<p class="muted">No quotes yet.</p>') +
    '<h2>Invoices</h2>' + (is.results.length ? is.results.map((v) => `<div class="row"><div><a href="/crm/i/${hesc(v.token)}">${hesc(v.number)}</a><div class="muted small">${v.status === 'paid' ? 'Paid' + (v.paid_at ? ' ' + hesc(niceDate(v.paid_at.slice(0, 10))) : '') : v.due_date ? 'Due ' + hesc(niceDate(v.due_date)) : 'Due on receipt'}</div></div><div>${money2(v.total)}</div></div>`).join('') : '<p class="muted">No invoices yet.</p>') +
    `<h2>Need something else?</h2><form method="post" action="/crm/c/${hesc(token)}/request"><label>What do you need?<textarea name="details" rows="3" required minlength="5" maxlength="2000" placeholder="For example: the back gate sticks, can you take a look next week?"></textarea></label><label>Best day for you (optional)<input name="when" type="date" min="${today}"></label><button class="btn" type="submit">Send request</button></form>` + PUB_FOOT;
  return pubPage(`${brandOf(c.business)}: your page`, inner);
}

async function portalRequest(req, db, token) {
  if (!sameOrigin(req)) return text('Bad request', 'text/plain', 400);
  const c = await db.prepare('SELECT id FROM contacts WHERE portal_token = ?').bind(token).first();
  if (!c) return portalPage(db, token);
  const form = await req.formData().catch(() => null);
  const details = clip(form && form.get('details'), 2000);
  const when = dateOrNull(form && form.get('when'));
  if (details.length < 5) return portalPage(db, token, 'Tell us a little about what you need, then tap Send.');
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM notes WHERE contact_id = ? AND author = 'Customer page' AND created_at > datetime('now','-1 day')").bind(c.id).first();
  if (recent && recent.n >= 5) return portalPage(db, token, 'We got your requests. Jaden will be in touch soon, or call 727-283-5676.');
  await db.batch([
    db.prepare('INSERT INTO notes (contact_id, body, author) VALUES (?, ?, ?)').bind(c.id, `New request from their customer page${when ? ' (best day ' + when + ')' : ''}:\n${details}`, 'Customer page'),
    db.prepare("UPDATE contacts SET follow_up = ?, updated_at = datetime('now') WHERE id = ?").bind(todayET(), c.id),
  ]);
  return portalPage(db, token, 'Thanks! Your request is in. Jaden will reach out soon.');
}

// ---------- banking (Mercury, read only), county maps and scanner ----------
async function mercury(token, path) {
  try {
    const r = await fetch('https://api.mercury.com/api/v1' + path, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
    if (!r.ok) return { ok: false, status: r.status };
    return { ok: true, data: await r.json() };
  } catch { return { ok: false, status: 0 }; }
}
// US county shapes: US Census data via the us-atlas package (public domain).
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
async function usAtlas() {
  try {
    const r = await fetch('https://cdn.jsdelivr.net/npm/us-atlas@3/counties-10m.json', { cf: { cacheTtl: 604800, cacheEverything: true } });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
function topoDecode(topo) {
  const tr = topo.transform || { scale: [1, 1], translate: [0, 0] };
  const arcs = topo.arcs.map((a) => { let x = 0, y = 0; return a.map((p) => { x += p[0]; y += p[1]; return [x * tr.scale[0] + tr.translate[0], y * tr.scale[1] + tr.translate[1]]; }); });
  const arc = (i) => (i >= 0 ? arcs[i] : arcs[~i].slice().reverse());
  const ring = (idx) => { const pts = []; idx.forEach((i, k) => { const a = arc(i); for (let j = k ? 1 : 0; j < a.length; j++) pts.push(a[j]); }); return pts; };
  return (g) => (g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : []).map((poly) => poly.map(ring));
}
function countySvg(topo, st) {
  const rings = topoDecode(topo);
  const geos = topo.objects.counties.geometries.filter((g) => String(g.id).padStart(5, '0').slice(0, 2) === st);
  const shapes = geos.map((g) => ({ fips: String(g.id).padStart(5, '0'), name: (g.properties && g.properties.name) || '', polys: rings(g) }));
  let w = 180, e = -180, s = 90, n = -90;
  for (const sh of shapes) for (const p of sh.polys) for (const r of p) for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const k = Math.cos(((s + n) / 2) * Math.PI / 180), W = 1000, sc = W / ((e - w) * k || 1), H = Math.round((n - s) * sc);
  const px = (x, y) => [(x - w) * k * sc, (n - y) * sc];
  const counties = shapes.map((sh) => {
    let d = '', cx = 0, cy = 0, cnt = 0;
    for (const p of sh.polys) for (const r of p) {
      let last = null, seg = '';
      for (const [x, y] of r) { const [X, Y] = px(x, y); if (last && Math.abs(X - last[0]) < 0.6 && Math.abs(Y - last[1]) < 0.6) continue; seg += (seg ? 'L' : 'M') + X.toFixed(1) + ',' + Y.toFixed(1); last = [X, Y]; cx += X; cy += Y; cnt++; }
      d += seg + 'Z';
    }
    return { fips: sh.fips, name: sh.name, d, cx: Math.round(cx / (cnt || 1)), cy: Math.round(cy / (cnt || 1)) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { width: W, height: H, counties };
}
function countyRings(topo, fips) {
  const g = topo.objects.counties.geometries.find((x) => String(x.id).padStart(5, '0') === fips);
  if (!g) return null;
  const polys = topoDecode(topo)(g);
  let w = 180, e = -180, s = 90, n = -90;
  for (const p of polys) for (const r of p) for (const [x, y] of r) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  return { name: ((g.properties && g.properties.name) || '') + ' County', rings: polys, bbox: [w, s, e, n] };
}
function inRing(x, y, r) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }
function inRings(x, y, polys) { return polys.some((p) => p.length && inRing(x, y, p[0]) && !p.slice(1).some((h) => inRing(x, y, h))); }
const RETAIL_TYPES = /^(restaurant|cafe|coffee_shop|bakery|bar|meal_takeaway|meal_delivery|fast_food_restaurant|.*_restaurant|supermarket|grocery_store|convenience_store|food_store|market|liquor_store|department_store|discount_store|shopping_mall|clothing_store|gas_station)$/;
const RETAIL_SKIP = { 'food processing plant': RETAIL_TYPES, 'manufacturing plant': RETAIL_TYPES, 'truck and fleet service': /^(restaurant|cafe|.*_restaurant|supermarket|grocery_store|convenience_store)$/ };
const tagHas = (t, k, re) => t[k] != null && re.test(t[k]);
const STATE_NAMES = { '12': 'Florida', '01': 'Alabama', '13': 'Georgia', '45': 'South Carolina', '37': 'North Carolina', '47': 'Tennessee', '28': 'Mississippi', '22': 'Louisiana', '48': 'Texas', '30': 'Montana', '16': 'Idaho', '56': 'Wyoming' };
const SCAN_CATS = {
  auto: { g: 'auto repair shop', label: 'Auto repair and body shops', q: ['nwr["shop"="car_repair"]', 'nwr["shop"="tyres"]', 'nwr["craft"="car_repair"]'], match: (t) => tagHas(t, 'shop', /car_repair|tyres/) || tagHas(t, 'craft', /car_repair/) },
  fleet: { g: 'truck and fleet service', label: 'Truck, fleet and dealers', q: ['nwr["shop"="car"]', 'nwr["shop"="truck"]', 'nwr["office"="logistics"]', 'nwr["industrial"="logistics"]'], match: (t) => tagHas(t, 'shop', /^(car|truck)$/) || tagHas(t, 'office', /logistics/) || tagHas(t, 'industrial', /logistics/) },
  marine: { g: 'marina and boat repair', label: 'Marinas and boat shops', q: ['nwr["leisure"="marina"]', 'nwr["shop"="boat"]', 'nwr["craft"="boatbuilder"]'], match: (t) => tagHas(t, 'leisure', /marina/) || tagHas(t, 'shop', /boat/) || tagHas(t, 'craft', /boatbuilder/) },
  food: { g: 'food processing plant', label: 'Food plants, meat and seafood', q: ['nwr["man_made"="works"]["product"~"food|meat|seafood|fish|beverage|dairy|juice",i]', 'nwr["industrial"~"food|slaughterhouse|meat|fish",i]', 'nwr["craft"="butcher"]', 'nwr["shop"="butcher"]', 'nwr["shop"="seafood"]["wholesale"]'], match: (t) => tagHas(t, 'product', /food|meat|seafood|fish|beverage|dairy|juice/i) || tagHas(t, 'industrial', /food|slaughter|meat|fish/i) || tagHas(t, 'craft', /butcher/) || tagHas(t, 'shop', /butcher|seafood/) },
  factory: { g: 'manufacturing plant', label: 'Factories, mills and plants', q: ['nwr["man_made"="works"]', 'nwr["industrial"]', 'nwr["landuse"="industrial"]'], match: (t) => tagHas(t, 'man_made', /works/) || t.industrial != null || tagHas(t, 'landuse', /industrial/) },
  brewery: { g: 'brewery or distillery', label: 'Breweries and distilleries', q: ['nwr["craft"~"brewery|distillery|winery"]', 'nwr["industrial"="brewery"]'], match: (t) => tagHas(t, 'craft', /brewery|distillery|winery/) || tagHas(t, 'industrial', /brewery/) },
  builders: { g: 'general contractor', label: 'Builders and contractors', q: ['nwr["office"="construction_company"]', 'nwr["craft"~"builder|carpenter|electrician|plumber|hvac|roofer|hvac"]'], match: (t) => tagHas(t, 'office', /construction/) || tagHas(t, 'craft', /builder|carpenter|electrician|plumber|hvac|roofer/) },
  property: { g: 'property management company', label: 'Property managers and rentals', q: ['nwr["office"~"property_management|estate_agent"]', 'nwr["tourism"~"guest_house|apartment|motel"]'], match: (t) => tagHas(t, 'office', /property|estate/) || tagHas(t, 'tourism', /guest_house|apartment|motel/) },
  hospitality: { g: 'hotel', label: 'Hotels and restaurants', q: ['nwr["tourism"="hotel"]', 'nwr["amenity"="restaurant"]'], match: (t) => tagHas(t, 'tourism', /hotel/) || tagHas(t, 'amenity', /restaurant/) },
};

// ---------- pipeline stages ----------
async function pipeConfig(db) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'pipelines'").first();
  let c = {}; try { c = r ? JSON.parse(r.value) : {}; } catch {}
  for (const b of BUSINESSES) c[b] = { labels: (c[b] && c[b].labels) || {}, custom: (c[b] && c[b].custom) || [] };
  return c;
}
async function pipeStages(db, biz) {
  const c = await pipeConfig(db), std = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost']];
  const list = biz ? [biz] : BUSINESSES, lab = (k, d) => { for (const b of list) if (c[b].labels[k]) return c[b].labels[k]; return d; };
  const custom = []; for (const b of list) for (const x of c[b].custom) custom.push([x.key, x.label + (biz ? '' : b === 'J&J Industrial Worx' ? ' (Industrial)' : ' (Coastal)')]);
  return [[std[0][0], lab('new', 'New')], [std[1][0], lab('contacted', 'Contacted')], ...custom, [std[2][0], lab('quoted', 'Quoted')], [std[3][0], lab('won', 'Won')], [std[4][0], lab('lost', 'Lost')]];
}

// ---------- router ----------
async function intake(req, db, env) {
  if (Number(req.headers.get('Content-Length') || 0) > 9 * 1024 * 1024) return json({ ok: false, error: 'too_large' }, 413);
  let d;
  try { d = await req.json(); } catch { return json({ ok: false, error: 'bad_request' }, 400); }
  if (!d || typeof d !== 'object' || d.website) return json({ ok: true });
  const lead = leadFromForm(d);
  if (!lead) return json({ ok: false, error: 'missing_fields' }, 400);
  const busy = await db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE source IN ('Website form','Emergency form') AND created_at > datetime('now','-1 hour')").first();
  if (busy && busy.n >= 40) return json({ ok: false, error: 'busy' }, 429);
  const cid = await saveLead(env, lead);
  if (!cid) return json({ ok: false }, 500);
  await Promise.race([notifyOffice(db, env, { title: 'New website request', body: clip([lead.name, lead.service].filter(Boolean).join(' · ') || 'Someone sent the request form', 140), url: '/crm/#/contact/' + cid }).catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
  let saved = 0;
  for (const ph of lead.photos || []) {
    try { await db.prepare('INSERT INTO lead_photos (contact_id, mime, data, caption) VALUES (?, ?, ?, ?)').bind(cid, 'image/jpeg', ph.content, ph.caption || null).run(); saved++; }
    catch (e) { console.log('lead photo failed', e && e.message); }
  }
  return json({ ok: true, photos: saved });
}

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
  if (path === '/reset' && req.method === 'GET') return text(LOGIN_HTML('reset'), 'text/html; charset=utf-8');
  if (path === '/login.js') return asset(LOGIN_JS, 'text/javascript; charset=utf-8', url);
  if (path === '/app.css') return asset(APP_CSS, 'text/css; charset=utf-8', url);
  if (path === '/manifest.webmanifest') return text(MANIFEST, 'application/manifest+json');
  if (path === '/sw.js') return new Response(SW_JS, { headers: withSec({ 'Content-Type': 'text/javascript; charset=utf-8', 'Service-Worker-Allowed': '/crm/' }) });
  // Customer invoice page: only reachable with the invoice's long random link, and only once it has been sent.
  const im = /^\/i\/([0-9a-f]{32})$/.exec(path);
  if (im && req.method === 'GET') return invoicePage(db, im[1], env);
  const qm = /^\/q\/([0-9a-f]{32})(?:\/(approve|decline))?$/.exec(path);
  if (qm && req.method === 'GET' && !qm[2]) return quotePage(db, qm[1]);
  if (qm && req.method === 'POST' && qm[2]) return quoteAction(req, db, qm[1], qm[2]);
  const pm = /^\/c\/([0-9a-f]{32})(?:\/(request))?$/.exec(path);
  if (pm && req.method === 'GET' && !pm[2]) return portalPage(db, pm[1]);
  if (pm && req.method === 'POST' && pm[2]) return portalRequest(req, db, pm[1]);

  // Calendar feed for Google Calendar: only with the long secret link the owner turns on in Calendar.
  const cm = /^\/cal\/([0-9a-f]{40})\.ics$/.exec(path);
  if (cm && req.method === 'GET') {
    const ics = await calendarFeed(db, cm[1], url.host, addDays, todayET).catch(() => null);
    if (!ics) return text('Not found', 'text/plain', 404);
    return new Response(ics, { headers: withSec({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' }) });
  }
  // Website forms on the live J&J site forward each request here, so it lands in the CRM as a lead.
  if (path === '/intake' && req.method === 'POST') return intake(req, db, env);
  if (path === '/stripe/webhook' && req.method === 'POST') return stripeWebhook(req, db, env);
  if (path.startsWith('/twilio/') && req.method === 'POST') return twilioWebhook(req, db, env, path, context);
  // The CRM mail Worker saved a new email: read it now. Only reads what is already waiting in the database.
  if (path === '/mail-ping' && req.method === 'POST') {
    const n = await processInbox(db, (msg) => notifyOffice(db, env, msg)).catch(() => 0);
    return json({ ok: true, n });
  }
  // The Google Cloud business agent (morning report + project search). Off until its account is saved in settings.
  if (path.startsWith('/agent/')) return agentRoute(req, db, env, path, (msg) => notifyOffice(db, env, msg));
  const isApi = path.startsWith('/api/');
  if (isApi && req.method !== 'GET' && req.headers.get('X-CRM') !== '1') return json({ ok: false, error: 'Bad request' }, 400);
  if (path === '/api/login' && req.method === 'POST') return handleLogin(req, db);
  if (path === '/api/setup' && req.method === 'POST') return handleSetup(req, db);
  if (path === '/api/reset' && req.method === 'POST') return handleReset(req, db);
  if (path === '/api/reset-text' && req.method === 'POST') return handleResetText(req, db, env);

  // Everything below needs a signed-in session.
  const user = await currentUser(req, db);
  if (!user) return isApi ? json({ ok: false, error: 'signed_out' }, 401) : redirect('/crm/login');

  // Google sends Jaden back here after he lets the CRM read his Gmail.
  if (path === '/gmail/callback' && req.method === 'GET') {
    if (user.role !== 'owner' && !(await db.prepare('SELECT 1 FROM users WHERE id = ? AND id = (SELECT MIN(id) FROM users)').bind(user.id).first())) return redirect('/crm/');
    const r = await finishSignIn(db, gmailHelpers(env, context), url.origin, url).catch((e) => ({ ok: false, error: e && e.message }));
    return redirect('/crm/#/settings?gmail=' + encodeURIComponent(r.ok ? 'ok:' + r.email : 'err:' + (r.error || 'Something went wrong.')));
  }
  if (path === '' || path === '/index.html') {
    const role = ROLES.includes(user.role) ? user.role : 'tech';
    const stages = await pipeStages(db, null).catch(() => null);
    return text(APP_HTML({ v: APP_VER, user: { id: user.id, username: user.username, name: user.name, role }, stages }), 'text/html; charset=utf-8');
  }
  if (path === '/app.js') return asset(APP_JS, 'text/javascript; charset=utf-8', url);
  if (isApi) {
    try { return await api(req, db, user, path.slice(5).split('/'), url, env, context); }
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


// ---------- Stripe: pay links on invoices (card and bank transfer). Read: checkout sessions. Never moves money out. ----------
function stripeForm(obj, prefix, out) {
  out = out || [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v == null) continue;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === 'object' ? stripeForm(x, `${key}[${i}]`, out) : out.push([`${key}[${i}]`, String(x)])));
    else if (typeof v === 'object') stripeForm(v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}
async function stripe(key, path, params, method) {
  method = method || (params ? 'POST' : 'GET');
  const qs = params ? new URLSearchParams(stripeForm(params)).toString() : '';
  try {
    const r = await fetch('https://api.stripe.com/v1' + path + (method === 'GET' && qs ? '?' + qs : ''), {
      method, headers: { Authorization: 'Bearer ' + key, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: method === 'POST' ? qs : undefined,
    });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data, error: data && data.error ? data.error.message : null };
  } catch (e) { return { ok: false, status: 0, data: {}, error: 'Stripe did not answer.' }; }
}
async function stripeKey(db, env) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'stripe_key'").first();
  if (!row) return null;
  try { return await unseal(db, env, row.value); } catch { return null; }
}
async function stripePayLink(db, env, inv, origin) {
  const key = await stripeKey(db, env);
  if (!key) return { ok: false, skipped: true };
  const cents100 = Math.round(Number(inv.total) * 100);
  if (!(cents100 >= 50)) return { ok: false, error: 'Stripe needs at least $0.50.' };
  const who = inv.contact_company && inv.contact_company !== inv.contact_name ? inv.contact_company : inv.contact_name;
  const price = await stripe(key, '/prices', { currency: 'usd', unit_amount: cents100, product_data: { name: `Invoice ${inv.number} from ${inv.business || 'J&J Coastal Complete'}`.slice(0, 250) } });
  if (!price.ok) return { ok: false, error: price.error || 'Stripe would not make the price.' };
  const base = { line_items: [{ price: price.data.id, quantity: 1 }], metadata: { crm_invoice: String(inv.id), invoice_number: inv.number },
    payment_intent_data: { description: `Invoice ${inv.number}${who ? ' for ' + who : ''}`.slice(0, 300), metadata: { crm_invoice: String(inv.id) } },
    after_completion: { type: 'redirect', redirect: { url: `${origin}/crm/i/${inv.token}` } } };
  let link = await stripe(key, '/payment_links', { ...base, payment_method_types: ['card', 'us_bank_account'], restrictions: { completed_sessions: { limit: 1 } } });
  if (!link.ok) link = await stripe(key, '/payment_links', base);
  if (!link.ok) return { ok: false, error: link.error || 'Stripe would not make the pay link.' };
  await db.prepare('UPDATE invoices SET pay_link = ?, stripe_link = ?, updated_at = datetime(\'now\') WHERE id = ?').bind(link.data.url, link.data.id, inv.id).run();
  return { ok: true, url: link.data.url };
}
async function stripeMarkPaid(db, inv, s) {
  if (!inv || inv.status !== 'sent') return false;
  const amt = Math.round(Number(s.amount_total || 0)) / 100;
  const who = (s.customer_details && s.customer_details.name) || '';
  await db.batch([
    db.prepare("UPDATE invoices SET status = 'paid', paid_method = 'Stripe', paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'sent'").bind(inv.id),
    db.prepare("INSERT OR IGNORE INTO payments (source, amount, sender, paid_on, memo, ext_id, contact_id, invoice_id, status) VALUES ('Stripe', ?, ?, date('now'), ?, ?, ?, ?, 'confirmed')").bind(amt || inv.total, who || null, `Invoice ${inv.number}`, 'stripe:' + s.id, inv.contact_id, inv.id),
    db.prepare('INSERT INTO notes (contact_id, job_id, body, author) VALUES (?, ?, ?, ?)').bind(inv.contact_id, inv.job_id, `Invoice ${inv.number} paid online through Stripe (${money2(amt || inv.total)}). Stripe sends it to your bank on your payout schedule.`, 'Stripe'),
  ]);
  if (inv.job_id) await db.prepare("UPDATE jobs SET status = 'paid', updated_at = datetime('now') WHERE id = ? AND NOT EXISTS (SELECT 1 FROM invoices WHERE job_id = ? AND status IN ('draft','sent'))").bind(inv.job_id, inv.job_id).run();
  return true;
}
// Looks up a sent invoice's Stripe pay link and marks it paid when a payment went through.
async function stripeSync(db, env, inv, key) {
  if (!inv || inv.status !== 'sent' || !inv.stripe_link) return false;
  key = key || await stripeKey(db, env);
  if (!key) return false;
  const r = await stripe(key, '/checkout/sessions', { payment_link: inv.stripe_link, limit: 10 }, 'GET');
  if (!r.ok) return false;
  const paid = (r.data.data || []).find((x) => x.payment_status === 'paid');
  return paid ? stripeMarkPaid(db, inv, paid) : false;
}
async function stripeSyncOpen(db, env) {
  const last = await db.prepare("SELECT value FROM settings WHERE key = 'stripe_synced_at'").first();
  if (last && Date.now() - Number(last.value) < 120000) return;
  await db.prepare("INSERT INTO settings (key, value) VALUES ('stripe_synced_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(Date.now())).run();
  const key = await stripeKey(db, env);
  if (!key) return;
  const open = await db.prepare("SELECT id, number, contact_id, job_id, total, status, stripe_link FROM invoices WHERE status = 'sent' AND stripe_link IS NOT NULL ORDER BY id DESC LIMIT 15").all();
  for (const inv of open.results) await stripeSync(db, env, inv, key);
}
async function stripeWebhook(req, db, env) {
  const raw = await req.text();
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'stripe_whsec'").first();
  if (!row) return new Response('not set', { status: 400 });
  let secret; try { secret = await unseal(db, env, row.value); } catch { return new Response('not set', { status: 400 }); }
  const sig = req.headers.get('Stripe-Signature') || '';
  const t = (/(?:^|,)t=(\d+)/.exec(sig) || [])[1];
  const v1s = [...sig.matchAll(/(?:^|,)v1=([0-9a-f]+)/g)].map((x) => x[1]);
  if (!t || !v1s.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return new Response('bad signature', { status: 400 });
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(`${t}.${raw}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!v1s.includes(mac)) return new Response('bad signature', { status: 400 });
  let ev; try { ev = JSON.parse(raw); } catch { return new Response('bad json', { status: 400 }); }
  const s = ev && ev.data && ev.data.object;
  if (s && s.object === 'checkout.session' && s.payment_status === 'paid' && s.payment_link) {
    const inv = await db.prepare('SELECT id, number, contact_id, job_id, total, status, stripe_link FROM invoices WHERE stripe_link = ?').bind(s.payment_link).first();
    await stripeMarkPaid(db, inv, s);
  }
  return new Response('ok');
}


// ---------- Facebook (Meta): read-only pull of lead-ad leads, page messages and ad campaign numbers ----------
const GRAPH = 'https://graph.facebook.com';
async function graph(token, path, params) {
  const qs = new URLSearchParams({ ...(params || {}), access_token: token }).toString();
  try {
    const r = await fetch(`${GRAPH}${path}${path.includes('?') ? '&' : '?'}${qs}`);
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok && !data.error, status: r.status, data, error: data && data.error ? data.error.message : null };
  } catch { return { ok: false, status: 0, data: {}, error: 'Facebook did not answer.' }; }
}
async function metaConf(db, env) {
  const rows = await db.prepare("SELECT key, value FROM settings WHERE key IN ('meta_token','meta_page_token','meta_page_id','meta_page_name','meta_ad_account','meta_ad_name','meta_synced_at','meta_last')").all();
  const o = {}; for (const r of rows.results) o[r.key] = r.value;
  if (!o.meta_token) return null;
  try {
    return { token: await unseal(db, env, o.meta_token), pageToken: o.meta_page_token ? await unseal(db, env, o.meta_page_token) : null, pageId: o.meta_page_id || null, pageName: o.meta_page_name || '', adAccount: o.meta_ad_account || null, adName: o.meta_ad_name || '', syncedAt: o.meta_synced_at || null, last: o.meta_last || '' };
  } catch { return null; }
}
const setKV = (db, k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, v);
async function metaSync(db, env, force) {
  const c = await metaConf(db, env);
  if (!c || !c.pageId || !c.pageToken) return { ok: false, error: 'Facebook is not connected.' };
  if (!force && c.syncedAt && Date.now() - Number(c.syncedAt) < 600000) return { ok: true, skipped: true };
  await setKV(db, 'meta_synced_at', String(Date.now())).run();
  let leads = 0, chats = 0; const problems = [];
  // Lead ad forms
  const forms = await graph(c.pageToken, `/${c.pageId}/leadgen_forms`, { fields: 'id,name', limit: '50' });
  if (!forms.ok) problems.push('lead forms: ' + forms.error);
  for (const f of (forms.data.data || []).slice(0, 25)) {
    const lr = await graph(c.pageToken, `/${f.id}/leads`, { fields: 'id,created_time,field_data,ad_name,campaign_name', limit: '50' });
    if (!lr.ok) { problems.push('leads: ' + lr.error); continue; }
    for (const L of lr.data.data || []) {
      const ext = 'lead:' + L.id;
      if (await db.prepare('SELECT 1 FROM meta_links WHERE ext_id = ?').bind(ext).first()) continue;
      const fd = {}; for (const x of L.field_data || []) fd[String(x.name).toLowerCase()] = (x.values || []).join(', ');
      const pick = (...ks) => { for (const k of ks) if (fd[k]) return fd[k]; return ''; };
      const name = pick('full_name', 'name') || [pick('first_name'), pick('last_name')].filter(Boolean).join(' ') || 'Facebook lead';
      const lines = Object.entries(fd).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`);
      const cid = await saveLead(env, { name: name.slice(0, 120), phone: pick('phone_number', 'phone'), email: pick('email'), address: [pick('street_address'), pick('city'), pick('zip_code', 'post_code')].filter(Boolean).join(', '),
        company: pick('company_name'), source: 'Facebook', noText: true,
        summary: `Facebook lead form: ${f.name || ''}`.slice(0, 500),
        note: `Lead from Facebook form "${f.name || ''}"${L.campaign_name ? ` (campaign ${L.campaign_name})` : ''}, ${String(L.created_time || '').slice(0, 10)}\n\n${lines.join('\n')}`.slice(0, 6000) });
      await db.prepare('INSERT OR IGNORE INTO meta_links (ext_id, contact_id) VALUES (?, ?)').bind(ext, cid || null).run();
      if (cid) leads++;
    }
  }
  // Page messages (Messenger)
  const conv = await graph(c.pageToken, `/${c.pageId}/conversations`, { fields: 'id,updated_time,participants,messages.limit(5){id,message,from,created_time}', limit: '25' });
  if (!conv.ok) problems.push('messages: ' + conv.error);
  for (const cv of conv.data.data || []) {
    const person = ((cv.participants && cv.participants.data) || []).find((p) => p.id !== c.pageId);
    if (!person) continue;
    const msgs = ((cv.messages && cv.messages.data) || []).slice().reverse();
    const ext = 'conv:' + cv.id;
    const link = await db.prepare('SELECT contact_id, last FROM meta_links WHERE ext_id = ?').bind(ext).first();
    const fresh = link ? msgs.filter((x) => x.created_time > (link.last || '')) : msgs;
    if (!fresh.length) continue;
    const text = fresh.map((x) => `${x.from && x.from.id === c.pageId ? 'You' : (x.from && x.from.name) || 'Them'}: ${x.message || '(photo or sticker)'}`).join('\n');
    const newest = msgs[msgs.length - 1].created_time;
    let cid = link && link.contact_id;
    if (cid && await db.prepare('SELECT id FROM contacts WHERE id = ?').bind(cid).first()) {
      await db.batch([
        db.prepare('INSERT INTO notes (contact_id, body, author) VALUES (?, ?, ?)').bind(cid, `Facebook message:\n${text}`.slice(0, 6000), 'Facebook'),
        db.prepare("UPDATE contacts SET follow_up = ?, updated_at = datetime('now') WHERE id = ?").bind(todayET(), cid),
        db.prepare('UPDATE meta_links SET last = ? WHERE ext_id = ?').bind(newest, ext),
      ]);
    } else {
      cid = await saveLead(env, { name: (person.name || 'Facebook message').slice(0, 120), source: 'Facebook', noText: true, summary: (fresh[fresh.length - 1].message || '').slice(0, 300), note: `Facebook message to ${c.pageName || 'your page'}:\n${text}`.slice(0, 6000) });
      await db.prepare('INSERT INTO meta_links (ext_id, contact_id, last) VALUES (?, ?, ?) ON CONFLICT(ext_id) DO UPDATE SET contact_id = excluded.contact_id, last = excluded.last').bind(ext, cid || null, newest).run();
    }
    chats++;
  }
  const summary = `${leads} new lead${leads === 1 ? '' : 's'}, ${chats} chat${chats === 1 ? '' : 's'} with new messages`;
  await setKV(db, 'meta_last', `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: ${summary}${problems.length ? '. Could not read ' + problems.join('; ') : ''}`.slice(0, 600)).run();
  return { ok: true, leads, chats, problems };
}


// ---------- Scout: Google Places (official API) search for public business listings ----------
const SCOUT_FREE = 1000;
const PLACES_AC_FREE = 9000; // Google gives 10,000 address suggestions a month free; stop just under it.
async function googleKey(db, env) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'google_key'").first();
  if (!row) return null;
  try { return await unseal(db, env, row.value); } catch { return null; }
}
async function placesSearch(key, body) {
  try {
    const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber,places.websiteUri,places.primaryTypeDisplayName,places.types,places.googleMapsUri,places.businessStatus,nextPageToken' },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data, error: data && data.error ? data.error.message : null };
  } catch { return { ok: false, status: 0, data: {}, error: 'Google did not answer.' }; }
}

// ---- Job tracker: where the job is, and how long until the tech gets there ----
function kmBetween(a, b, c, d) {
  const R = 6371, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r;
  const h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Free estimate: straight line times a road factor, at town or highway speed, plus a few minutes to park.
function roughEta(km) {
  const mi = km * 1.3 / 1.609;
  const mph = mi > 20 ? 50 : mi > 6 ? 38 : 28;
  return { min: Math.max(1, Math.round(mi / mph * 60 + 3)), mi: Math.round(mi * 10) / 10 };
}
async function geocodeJob(db, j, env) {
  const addr = String(j.location || j.contact_address || '').trim();
  if (!addr) return null;
  if (j.geo_lat != null && j.geo_for === addr) return { lat: j.geo_lat, lng: j.geo_lng };
  const cur = await db.prepare('SELECT geo_lat, geo_lng, geo_for FROM jobs WHERE id = ?').bind(j.id).first();
  if (cur && cur.geo_lat != null && cur.geo_for === addr) return { lat: cur.geo_lat, lng: cur.geo_lng };
  let hit = null;
  try {
    // US Census Bureau geocoder: free, no key. Only the job address is sent.
    const u = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=' + encodeURIComponent(addr.slice(0, 200));
    const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
    const d = await r.json();
    const mt = d && d.result && d.result.addressMatches && d.result.addressMatches[0];
    if (mt && mt.coordinates) hit = { lat: Number(mt.coordinates.y), lng: Number(mt.coordinates.x) };
  } catch {}
  // Census missed it: Google finds it, once the Google key is saved.
  if (!hit && env) { const g = await geocodeText(db, env, addr).catch(() => null); if (g) hit = { lat: g.lat, lng: g.lng }; }
  await db.prepare('UPDATE jobs SET geo_lat = ?, geo_lng = ?, geo_for = ? WHERE id = ?').bind(hit ? hit.lat : null, hit ? hit.lng : null, addr, j.id).run();
  return hit;
}
const ROUTES_FREE = 9000; // Google gives 10,000 Compute Routes Essentials a month free; stop short of it.
async function googleDrive(db, env, from, to) {
  const key = await googleKey(db, env);
  if (!key) return null;
  const month = todayET().slice(0, 7), ck = 'routes_count_' + month;
  const off = await db.prepare("SELECT value FROM settings WHERE key = 'routes_off_until'").first();
  if (off && off.value > new Date().toISOString()) return null;
  const used = Number(((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(ck).first()) || {}).value || 0);
  if (used >= ROUTES_FREE) return null;
  await setKV(db, ck, String(used + 1)).run();
  try {
    const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters' },
      body: JSON.stringify({ origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } }, destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' }),
    });
    const d = await r.json().catch(() => ({}));
    const rt = r.ok && d.routes && d.routes[0];
    if (!rt) { await setKV(db, 'routes_off_until', new Date(Date.now() + 864e5).toISOString()).run(); return null; }
    const sec = parseInt(String(rt.duration || '0'), 10) || 0;
    return { min: Math.max(1, Math.round(sec / 60) + 2), mi: Math.round((rt.distanceMeters || 0) / 160.9) / 10 };
  } catch { return null; }
}
async function updateEta(db, env, jobId, userId, lat, lng) {
  const j = await db.prepare(`SELECT ${JOB_COLS}, j.geo_for FROM jobs j JOIN contacts c ON c.id = j.contact_id WHERE j.id = ?`).bind(jobId).first();
  if (!j || !j.enroute_at || j.arrived_at || j.enroute_by !== userId) return;
  const to = await geocodeJob(db, j, env);
  if (!to) return;
  const km = kmBetween(lat, lng, to.lat, to.lng);
  if (km < 0.15) {
    await db.prepare("UPDATE jobs SET arrived_at = datetime('now'), eta_min = 0, eta_mi = 0, status = CASE WHEN status = 'scheduled' THEN 'in_progress' ELSE status END WHERE id = ?").bind(jobId).run();
    return;
  }
  let eta = null, src = 'estimate';
  const fresh = j.eta_src === 'google' && j.eta_calc_at && (Date.now() - Date.parse(j.eta_calc_at.replace(' ', 'T') + 'Z')) < 5 * 60e3;
  if (!fresh) { eta = await googleDrive(db, env, { lat, lng }, to); if (eta) src = 'google'; }
  if (!eta && fresh) return; // keep the recent Google drive time
  if (!eta) eta = roughEta(km);
  await db.prepare("UPDATE jobs SET eta_min = ?, eta_mi = ?, eta_src = ?, eta_calc_at = datetime('now') WHERE id = ?").bind(eta.min, eta.mi, src, jobId).run();
}

// ---- Addresses that customers text in: pin them, work out who is closest, and the ETA ----
const ST_SUFFIX = '(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Way|Pl|Place|Ter|Terrace|Cir|Circle|Hwy|Highway|Pkwy|Parkway|Trl|Trail|Pt|Point|Loop|Run|Cv|Cove|Bay|Sq|Square|Path|Pass|Isle|Key)';
const STREET_RE = new RegExp('\\b(\\d{1,6}[A-Za-z]?)\\s+((?:[NSEW]\\.?\\s+)?(?:[A-Za-z0-9\'.-]+\\s+){0,4}?)' + ST_SUFFIX + '\\b\\.?(?:\\s+(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West)\\b\\.?)?', 'i');
const TOWNS = ['north redington beach', 'redington shores', 'redington beach', 'indian rocks beach', 'indian shores', 'belleair beach', 'belleair bluffs', 'belleair', 'madeira beach', 'treasure island', 'st pete beach', 'st. pete beach', 'saint pete beach', 'st petersburg', 'st. petersburg', 'saint petersburg', 'st pete', 'st. pete', 'pinellas park', 'clearwater beach', 'clearwater', 'seminole', 'largo', 'dunedin', 'gulfport', 'kenneth city', 'palm harbor', 'tarpon springs', 'oldsmar', 'safety harbor', 'tampa', 'bradenton', 'sarasota', 'lakeland', 'brandon', 'riverview', 'new port richey', 'holiday', 'wesley chapel'];
function findAddress(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const mt = STREET_RE.exec(t);
  if (!mt) return null;
  let a = mt[0].replace(/\.$/, '').trim();
  let rest = t.slice(mt.index + mt[0].length);
  const unit = rest.match(/^[ ,]*((?:Apt|Unit|Suite|Ste|Lot|#)\.?\s*[\w-]+)/i);
  if (unit) { a += ' ' + unit[1]; rest = rest.slice(unit[0].length); }
  const low = rest.replace(/^[ ,]+/, '').toLowerCase();
  const town = TOWNS.find((x) => low.startsWith(x) && !/[a-z]/.test(low.charAt(x.length) || ''));
  if (town) { const raw = rest.replace(/^[ ,]+/, '').slice(0, town.length); a += ', ' + raw; rest = rest.replace(/^[ ,]+/, '').slice(town.length); }
  const st = rest.match(/^[ ,]*(FL|Florida)\b\.?/i);
  if (st) { a += ', FL'; rest = rest.slice(st[0].length); }
  const zip = rest.match(/^[ ,]*(\d{5})(?:-\d{4})?\b/);
  if (zip) a += ' ' + zip[1];
  return a.length >= 6 ? a.slice(0, 120) : null;
}
function niceAddr(a) {
  // Census answers in capitals: "516 129TH AVE E, MADEIRA BEACH, FL, 33708" -> "516 129th Ave E, Madeira Beach, FL 33708"
  return String(a).toLowerCase().replace(/\b([a-z])/g, (x) => x.toUpperCase()).replace(/(\d)(St|Nd|Rd|Th)\b/g, (x, d, t) => d + t.toLowerCase())
    .replace(/\b(Fl|Ne|Nw|Se|Sw)\b/g, (x) => x.toUpperCase()).replace(/, (\d{5})$/, ' $1');
}
async function geocodeText(db, env, addr) {
  const tries = [addr];
  if (!/\b(FL|Florida)\b/i.test(addr)) tries.push(addr + ', FL');
  for (const q of tries) {
    try {
      const r = await fetch('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=' + encodeURIComponent(q), { signal: AbortSignal.timeout(7000) });
      const d = await r.json();
      const mt = d && d.result && d.result.addressMatches && d.result.addressMatches[0];
      if (mt && mt.coordinates) return { lat: Number(mt.coordinates.y), lng: Number(mt.coordinates.x), full: mt.matchedAddress ? niceAddr(mt.matchedAddress) : q };
    } catch {}
  }
  // A street with no town: let Google find it near Pinellas County, if a Google key is set up (counts as a Scout search).
  const key = await googleKey(db, env);
  if (key) {
    const month = todayET().slice(0, 7), ck = 'scout_count_' + month;
    const used = Number(((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(ck).first()) || {}).value || 0);
    if (used < SCOUT_FREE) {
      await setKV(db, ck, String(used + 1)).run();
      try {
        const r = await fetch('https://places.googleapis.com/v1/places:searchText', { method: 'POST', signal: AbortSignal.timeout(7000), headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.location,places.formattedAddress' }, body: JSON.stringify({ textQuery: addr, pageSize: 1, locationBias: { circle: { center: { latitude: 27.85, longitude: -82.75 }, radius: 50000 } } }) });
        const d = await r.json();
        const p = d.places && d.places[0];
        if (p && p.location) return { lat: p.location.latitude, lng: p.location.longitude, full: p.formattedAddress || addr };
      } catch {}
    }
  }
  return null;
}
const BASE_ADDR = '516 129th Ave E, Madeira Beach, FL 33708';
async function baseSpot(db, env) {
  const rows = await db.prepare("SELECT key, value FROM settings WHERE key IN ('base_lat','base_lng')").all();
  const o = {}; rows.results.forEach((r) => { o[r.key] = Number(r.value); });
  if (Number.isFinite(o.base_lat) && Number.isFinite(o.base_lng)) return { lat: o.base_lat, lng: o.base_lng };
  const g = await geocodeText(db, env, BASE_ADDR);
  const spot = g || { lat: 27.7985, lng: -82.7955 }; // Madeira Beach, if the lookup fails
  await db.batch([setKV(db, 'base_lat', String(spot.lat)), setKV(db, 'base_lng', String(spot.lng))]);
  return spot;
}
// Arrival times from each tech who is clocked in and sharing location, nearest first, then from the shop.
async function etaOptions(db, env, to) {
  const ppl = await db.prepare(`SELECT u.id, COALESCE(u.name, u.username) AS name, l.lat, l.lng, l.at FROM users u JOIN time_entries t ON t.user_id = u.id AND t.ended_at IS NULL JOIN user_locations l ON l.user_id = u.id WHERE u.loc_consent_at IS NOT NULL AND l.at >= datetime('now','-30 minutes')`).all();
  const out = ppl.results.map((p) => ({ who: p.name, from: 'tech', km: kmBetween(p.lat, p.lng, to.lat, to.lng), lat: p.lat, lng: p.lng }));
  const base = await baseSpot(db, env);
  out.push({ who: 'the shop', from: 'shop', km: kmBetween(base.lat, base.lng, to.lat, to.lng), lat: base.lat, lng: base.lng });
  out.sort((a, b) => a.km - b.km);
  const best = out[0];
  const g = await googleDrive(db, env, { lat: best.lat, lng: best.lng }, to);
  return out.slice(0, 4).map((o, i) => { const e = i === 0 && g ? g : roughEta(o.km); return { who: o.who, from: o.from, min: e.min, mi: e.mi, src: i === 0 && g ? 'google' : 'estimate' }; });
}
async function addressFromText(db, env, c, messageId, text, origin) {
  const addr = findAddress(text);
  if (!addr) return;
  const dup = await db.prepare("SELECT id FROM text_addresses WHERE contact_id = ? AND address = ? AND created_at >= datetime('now','-1 day')").bind(c.id, addr).first();
  if (dup) return;
  const g = await geocodeText(db, env, addr);
  const full = g ? g.full : addr;
  const aid = await insert(db, 'text_addresses', { contact_id: c.id, message_id: messageId, address: full, text: clip(text, 1000), lat: g ? g.lat : null, lng: g ? g.lng : null });
  await db.prepare("UPDATE contacts SET address = COALESCE(NULLIF(address, ''), ?), updated_at = datetime('now') WHERE id = ?").bind(full, c.id).run();
  await db.prepare("INSERT INTO tasks (title, contact_id, due_date) VALUES (?, ?, ?)").bind(clip('Address from ' + (c.name || 'a text') + ': ' + full + '. Check the job tracker', 200), c.id, todayET()).run().catch(() => {});
  await notifyOffice(db, env, { title: 'Address from ' + (c.name || 'a text'), body: clip(full, 140), url: '/crm/#/tracker' }).catch(() => {});
  // Auto ETA text: only when Jaden turned it on in Settings, only to people who can get texts.
  const auto = await db.prepare("SELECT value FROM settings WHERE key = 'eta_auto'").first();
  if (!(auto && auto.value === '1') || !g || canText(c)) return;
  const eta = (await etaOptions(db, env, g))[0];
  if (!eta) return;
  const first = String(c.name || '').startsWith('Text from') ? '' : ' ' + String(c.name || '').split(' ')[0];
  const msg = `Hi${first}, thanks, we got your address (${full}). Our closest tech is about ${eta.min} minutes away. Jaden will confirm your time shortly. - J&J Coastal`;
  await sendSms(db, env, origin, { id: null, name: 'Auto ETA' }, c, msg);
  await db.prepare("UPDATE text_addresses SET eta_sent_at = datetime('now'), eta_min = ? WHERE id = ?").bind(eta.min, aid).run();
}

// ---- Phone alerts (Web Push). Works on iPhone once the CRM is added to the Home Screen (iOS 16.4+). ----
const b64u = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => unb64(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
async function vapidKeys(db, env) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'vapid_key'").first();
  if (row) { const o = JSON.parse(await unseal(db, env, row.value)); return o; }
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  const o = { jwk, pub };
  await setKV(db, 'vapid_key', await seal(db, env, JSON.stringify(o))).run();
  return o;
}
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
const cat = (...arrs) => { const n = arrs.reduce((a, x) => a + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of arrs) { o.set(x, i); i += x.length; } return o; };
// RFC 8291 (aes128gcm) payload encryption.
async function encryptPush(sub, payload) {
  const uaPub = unb64u(sub.p256dh), auth = unb64u(sub.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
async function vapidAuth(endpoint, keys) {
  const aud = new URL(endpoint).origin;
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 3600, sub: 'https://crm.jjcoastalcomplete.pro' })));
  const k = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(h + '.' + c));
  return `vapid t=${h}.${c}.${b64u(sig)}, k=${keys.pub}`;
}
async function pushTo(db, env, sql, binds, msg) {
  const subs = await db.prepare(sql).bind(...binds).all();
  if (!subs.results.length) return 0;
  const keys = await vapidKeys(db, env);
  const payload = JSON.stringify({ title: clip(msg.title, 80), body: clip(msg.body || '', 180), url: msg.url || '/crm/' });
  let sent = 0;
  await Promise.all(subs.results.map(async (sb) => {
    try {
      const r = await fetch(sb.endpoint, { method: 'POST', signal: AbortSignal.timeout(6000), headers: { Authorization: await vapidAuth(sb.endpoint, keys), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' }, body: await encryptPush(sb, payload) });
      if (r.status === 404 || r.status === 410) await db.prepare('DELETE FROM push_subs WHERE id = ?').bind(sb.id).run();
      else if (r.ok) sent++;
    } catch {}
  }));
  return sent;
}
// The office: everyone but techs (customer names stay off techs' phones).
function gmailHelpers(env, context) {
  return { env, seal, unseal, todayET, notify: (msg) => notifyOffice(env.DB, env, msg) };
}
function notifyOffice(db, env, msg) {
  return pushTo(db, env, "SELECT p.* FROM push_subs p JOIN users u ON u.id = p.user_id WHERE u.id = (SELECT MIN(id) FROM users) OR u.role <> 'tech'", [], msg);
}
const SW_JS = `// J&J CRM service worker: opens when offline, and shows phone alerts.
const C = 'jjcrm-v3';
const SHELL = ['/assets/crm/favicon-32.png', '/assets/crm/icon-192.png', '/assets/crm/apple-touch-icon.png'];
const OFFLINE = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>J&J CRM</title><body style="font:16px system-ui;padding:2rem;color:#1f2328"><h1 style="font-size:1.3rem">You are offline</h1><p>The CRM needs a signal to load your leads and jobs. It opens again as soon as you are back online.</p><button onclick="location.reload()" style="padding:.7rem 1.2rem;border-radius:8px;border:0;background:#0b5f6b;color:#fff;font-size:1rem">Try again</button></body>';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/crm/api/')) return;
  // Page loads go straight to the network (sign-in redirects stay with the browser); only with no signal do we answer.
  if (r.mode === 'navigate') { if (self.navigator && self.navigator.onLine === false) e.respondWith(new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })); return; }
  // App files with a version in the address never change: answer from the phone's copy at once.
  if (u.search.indexOf('v=') >= 0 && (u.pathname === '/crm/app.js' || u.pathname === '/crm/app.css' || u.pathname === '/crm/login.js')) {
    e.respondWith(caches.open(C).then((c) => c.match(r).then((hit) => hit || fetch(r).then((res) => { if (res.ok && !res.redirected) c.put(r, res.clone()); return res; }))));
    return;
  }
  if (u.pathname === '/crm/app.js' || u.pathname === '/crm/app.css' || u.pathname.startsWith('/assets/crm/')) {
    e.respondWith(fetch(r).then((res) => { if (res.ok && !res.redirected) { const cp = res.clone(); caches.open(C).then((c) => c.put(r, cp)); } return res; }).catch(() => caches.match(r)));
  }
});
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'J&J CRM', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'J&J CRM', { body: d.body || '', icon: '/assets/crm/icon-192.png', badge: '/assets/crm/icon-192.png', data: { url: d.url || '/crm/' }, tag: d.url || 'jjcrm' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/crm/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => { for (const w of ws) { if (w.url.indexOf('/crm/') >= 0 && 'focus' in w) { w.navigate(url).catch(() => {}); return w.focus(); } } return self.clients.openWindow(url); }));
});
`;
