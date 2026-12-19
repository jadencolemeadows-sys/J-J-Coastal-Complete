// Emergency intake form -> email to J&J Coastal Complete.
// Needs one setting in Cloudflare Pages (Settings > Variables and Secrets):
//   RESEND_API_KEY  - an API key from resend.com (free plan is fine)
// Optional:
//   EMERGENCY_TO    - where requests go (default: the business email on the site)
//   EMERGENCY_FROM  - sender, once a domain is verified in Resend (default: Resend's test sender)

const DEFAULT_TO = 'jadencolemeadows@gmail.com';
const DEFAULT_FROM = 'J&J Coastal Website <onboarding@resend.dev>';
const MAX_BODY = 12 * 1024 * 1024;
const MAX_PHOTO_B64 = 4 * 1024 * 1024;

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const oneLine = (v, n) => clip(v, n).replace(/[\r\n]+/g, ' ');
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function onRequestPost({ request, env }) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) return json({ ok: false, error: 'too_large' }, 413);
  let d;
  try { d = await request.json(); } catch { return json({ ok: false, error: 'bad_request' }, 400); }
  if (!d || typeof d !== 'object') return json({ ok: false, error: 'bad_request' }, 400);
  if (clip(d.company, 100)) return json({ ok: true }); // spam trap

  const f = {
    name: oneLine(d.name, 80), phone: oneLine(d.phone, 30), location: oneLine(d.location, 200),
    kind: ['Vehicle', 'Boat or jet ski', 'Home'].includes(d.kind) ? d.kind : 'Not given',
    vehicle: oneLine(d.vehicle, 100), what: clip(d.what, 2000), page: oneLine(d.page, 100),
  };
  if (!f.name || !f.phone || !f.location || !f.what) return json({ ok: false, error: 'missing_fields' }, 400);
  const crmPhotos = (Array.isArray(d.photos) ? d.photos : []).slice(0, 3).filter((p) => p && typeof p.content === 'string' && p.content.length < 1900000 && /^[A-Za-z0-9+/=]+$/.test(p.content)).map((p) => ({ filename: oneLine(p.filename, 60), content: p.content }));
  const inCrm = await toCrm({ ...f, photos: crmPhotos, form: 'emergency', sms_consent: oneLine(d.sms_consent, 10) });
  if (!env.RESEND_API_KEY) return inCrm ? json({ ok: true }) : json({ ok: false, error: 'not_configured' }, 503);

  const attachments = [];
  for (const p of (Array.isArray(d.photos) ? d.photos : []).slice(0, 3)) {
    if (!p || typeof p.content !== 'string' || p.content.length > MAX_PHOTO_B64 || !/^[A-Za-z0-9+/=]+$/.test(p.content)) continue;
    attachments.push({ filename: (oneLine(p.filename, 60).replace(/[^A-Za-z0-9_.-]/g, '_') || 'photo.jpg'), content: p.content });
  }

  const rows = [['Name', f.name], ['Phone', f.phone], ['Where', f.location], ['Needs help with', f.kind]];
  if (f.vehicle && f.kind !== 'Home') rows.push(['Year, make, model', f.vehicle]);
  rows.push(['What is wrong', f.what], ['Photos attached', String(attachments.length)]);
  const text = 'EMERGENCY REQUEST from jjcoastalcomplete.pro\n\n' + rows.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\nCall them back: ${f.phone}`;
  const tel = f.phone.replace(/[^0-9+]/g, '');
  const loc = /^https:\/\/maps\.google\.com\/\?q=[-0-9.,]+$/.test(f.location)
    ? `<a href="${esc(f.location)}">Open in Google Maps</a>` : esc(f.location);
  const html = `<h2 style="color:#b3261e">Emergency request</h2><table cellpadding="6" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:15px">` +
    rows.map(([k, v]) => `<tr><td style="font-weight:bold;vertical-align:top">${esc(k)}</td><td>${k === 'Where' ? loc : esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('') +
    `</table><p><a href="tel:${esc(tel)}" style="font-size:18px">Call ${esc(f.phone)}</a></p>`;

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.EMERGENCY_FROM || DEFAULT_FROM,
      to: [env.EMERGENCY_TO || DEFAULT_TO],
      subject: `EMERGENCY: ${f.kind} - ${f.name} - ${f.phone}`,
      text, html, attachments,
    }),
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
