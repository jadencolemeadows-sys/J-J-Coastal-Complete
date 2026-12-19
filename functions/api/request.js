// Job request forms -> email to J&J Coastal Complete.
// Uses the same Cloudflare Pages settings as the emergency form:
//   RESEND_API_KEY  - an API key from resend.com (free plan is fine)
// Optional:
//   REQUEST_TO      - where requests go (falls back to EMERGENCY_TO, then the owner's Gmail)
//   REQUEST_FROM    - sender, once the domain is verified in Resend (falls back to EMERGENCY_FROM, then Resend's test sender)

const DEFAULT_TO = 'jadencolemeadows@gmail.com';
const DEFAULT_FROM = 'J&J Coastal Website <onboarding@resend.dev>';
const MAX_BODY = 16 * 1024 * 1024;
const MAX_PHOTO_B64 = 4 * 1024 * 1024;

const SERVICES = {
  industrial: { label: 'Industrial job', fields: [['company', 'Company or plant'], ['name', 'Name'], ['role', 'Role'], ['phone', 'Phone'], ['email', 'Email'], ['location', 'Site location'], ['work', 'Type of work'], ['equipment', 'Equipment'], ['when', 'When'], ['what', 'Job details'], ['sms_consent', 'Agreed to texts']], need: ['company', 'name', 'phone', 'email', 'location', 'what'] },
  mechanic: { label: 'Mobile mechanic job', fields: [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['vehicle_type', 'Type'], ['vehicle', 'Year, make, model'], ['engine', 'Engine or outboard'], ['location', 'Where it is'], ['when', 'When'], ['what', "What's going on"], ['sms_consent', 'Agreed to texts']], need: ['name', 'phone', 'vehicle', 'location', 'what'] },
  handyman: { label: 'Handyman job', fields: [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['location', 'Address or town'], ['work', 'Type of job'], ['property', 'Property'], ['when', 'When'], ['what', 'Job details'], ['sms_consent', 'Agreed to texts']], need: ['name', 'phone', 'location', 'what'] },
};

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const oneLine = (v, n) => clip(v, n).replace(/[\r\n]+/g, ' ');
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[A-Za-z]{2,}$/;

export async function onRequestPost({ request, env }) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) return json({ ok: false, error: 'too_large' }, 413);
  let d;
  try { d = await request.json(); } catch { return json({ ok: false, error: 'bad_request' }, 400); }
  if (!d || typeof d !== 'object') return json({ ok: false, error: 'bad_request' }, 400);
  if (clip(d.website, 100)) return json({ ok: true }); // spam trap
  const S = SERVICES[d.service];
  if (!S) return json({ ok: false, error: 'bad_service' }, 400);

  const f = {};
  for (const [k] of S.fields) f[k] = k === 'what' ? clip(d[k], 3000) : oneLine(d[k], 200);
  f.contact_pref = ['Call', 'Text', 'Email'].includes(d.contact_pref) ? d.contact_pref : 'Call';
  for (const k of S.need) if (!f[k]) return json({ ok: false, error: 'missing_fields' }, 400);
  if (f.email && !EMAIL_RE.test(f.email)) return json({ ok: false, error: 'bad_email' }, 400);
  const crmPhotos = (Array.isArray(d.photos) ? d.photos : []).slice(0, 4).filter((p) => p && typeof p.content === 'string' && p.content.length < 1900000 && /^[A-Za-z0-9+/=]+$/.test(p.content)).map((p) => ({ filename: oneLine(p.filename, 60), content: p.content }));
  const inCrm = await toCrm({ ...f, photos: crmPhotos, form: 'request', service: d.service, sms_consent: f.sms_consent, contact_pref: f.contact_pref, page: oneLine(d.page, 100), photos_count: (Array.isArray(d.photos) ? d.photos : []).length });
  if (!env.RESEND_API_KEY) return inCrm ? json({ ok: true }) : json({ ok: false, error: 'not_configured' }, 503);

  const attachments = [];
  for (const p of (Array.isArray(d.photos) ? d.photos : []).slice(0, 4)) {
    if (!p || typeof p.content !== 'string' || p.content.length > MAX_PHOTO_B64 || !/^[A-Za-z0-9+/=]+$/.test(p.content)) continue;
    attachments.push({ filename: (oneLine(p.filename, 60).replace(/[^A-Za-z0-9_.-]/g, '_') || 'photo.jpg'), content: p.content });
  }

  const rows = S.fields.filter(([k]) => f[k]).map(([k, label]) => [label, f[k]]);
  rows.push(['Best way to reach', f.contact_pref], ['Photos attached', String(attachments.length)]);
  const text = `${S.label.toUpperCase()} REQUEST from jjcoastalcomplete.pro\n\n` + rows.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\nPhone: ${f.phone}`;
  const tel = f.phone.replace(/[^0-9+]/g, '');
  const html = `<h2 style="color:#0a5c6b">${esc(S.label)} request</h2><table cellpadding="6" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:15px">` +
    rows.map(([k, v]) => `<tr><td style="font-weight:bold;vertical-align:top">${esc(k)}</td><td>${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('') +
    `</table><p><a href="tel:${esc(tel)}" style="font-size:18px">Call ${esc(f.phone)}</a></p>`;
  const who = [f.company, f.name].filter(Boolean).join(' - ');

  const msg = {
    from: env.REQUEST_FROM || env.EMERGENCY_FROM || DEFAULT_FROM,
    to: [env.REQUEST_TO || env.EMERGENCY_TO || DEFAULT_TO],
    subject: `New ${S.label.toLowerCase()} request: ${who}`.slice(0, 150),
    text, html, attachments,
  };
  if (f.email) msg.reply_to = f.email;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(msg),
  });
  if (!r.ok) return inCrm ? json({ ok: true }) : json({ ok: false, error: 'send_failed' }, 502);
  return json({ ok: true });
}

export async function onRequestGet() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}

// Sends a copy of each request to Jaden's private J&J CRM so it shows up there as a new lead.
// Answers true when the CRM saved it. Waits at most 8 seconds, and the form still works if the CRM is down.
const CRM_INTAKE = 'https://crm.j-j-coastal-complete.pages.dev/crm/intake';
async function toCrm(body) {
  try {
    const r = await fetch(CRM_INTAKE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    if (!r.ok) { console.log('crm intake', r.status); return false; }
    const d = await r.json().catch(() => ({}));
    return !!d.ok;
  } catch (e) {
    console.log('crm intake failed', e && e.message);
    return false;
  }
}
