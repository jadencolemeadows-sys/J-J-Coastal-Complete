// Saves a website form request into the private CRM (Cloudflare D1, binding DB).
// Never throws: the public form keeps working exactly as before if the CRM is not set up.
import { queueText } from './texts.js';

export function todayET(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const digits = (s) => String(s || '').replace(/\D/g, '').slice(-10);

export async function saveLead(env, lead) {
  try {
    if (!env || !env.DB) return false;
    const db = env.DB;
    const today = todayET();
    const name = (lead.name || lead.company || 'Website lead').slice(0, 120);
    const ph = digits(lead.phone);
    let existing = null;
    if (ph.length >= 7) {
      const rows = await db.prepare("SELECT id, phone FROM contacts WHERE phone IS NOT NULL AND phone != '' ORDER BY id DESC LIMIT 500").all();
      existing = (rows.results || []).find((r) => digits(r.phone) === ph) || null;
    }
    if (!existing && lead.email) {
      existing = await db.prepare('SELECT id FROM contacts WHERE lower(email) = lower(?) ORDER BY id DESC LIMIT 1').bind(lead.email).first();
    }
    let id;
    if (existing) {
      id = existing.id;
      await db.prepare("UPDATE contacts SET follow_up = ?, urgent = MAX(urgent, ?), status = CASE WHEN kind = 'lead' AND status IN ('lost','won') THEN 'new' ELSE status END, updated_at = datetime('now') WHERE id = ?")
        .bind(today, lead.urgent ? 1 : 0, id).run();
    } else {
      const r = await db.prepare("INSERT INTO contacts (kind, status, name, company, phone, email, address, service, business, source, urgent, follow_up, details) VALUES ('lead','new',?,?,?,?,?,?,?,?,?,?,?)")
        .bind(name, lead.company || null, lead.phone || null, lead.email || null, lead.address || null, lead.service || null, /industrial|millwright|welding/i.test(lead.service || '') ? 'J&J Industrial Worx' : 'J&J Coastal', lead.source || 'Website form', lead.urgent ? 1 : 0, today, (lead.summary || '').slice(0, 500) || null)
        .run();
      id = r.meta.last_row_id;
    }
    await db.prepare('INSERT INTO notes (contact_id, body, author) VALUES (?, ?, ?)')
      .bind(id, (lead.note || '').slice(0, 6000), lead.source || 'Website form').run();
    if (lead.sms_opt_in) {
      await db.prepare("UPDATE contacts SET sms_opt_in = 1, sms_opt_at = datetime('now'), sms_opt_source = ? WHERE id = ? AND (sms_opt_in IS NULL OR sms_opt_in <> 0)")
        .bind(lead.sms_opt_source || 'Website form checkbox', id).run();
    }
    if (!existing && !lead.noText) await queueText(db, 'new_lead', id, null, today);
    return id;
  } catch (e) {
    console.log('crm saveLead failed', e && e.message);
    return false;
  }
}

// Builds a CRM lead from a public website form (request or emergency), as the live site sends it.
const clipT = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);
const lineT = (v, n) => clipT(v, n).replace(/[\r\n]+/g, ' ');
const EMAIL_OK = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[A-Za-z]{2,}$/;
export const REQUEST_FORMS = {
  industrial: { label: 'Industrial job', fields: [['company', 'Company or plant'], ['name', 'Name'], ['role', 'Role'], ['phone', 'Phone'], ['email', 'Email'], ['location', 'Site location'], ['work', 'Type of work'], ['equipment', 'Equipment'], ['when', 'When'], ['what', 'Job details']], need: ['company', 'name', 'phone', 'location', 'what'] },
  mechanic: { label: 'Mobile mechanic job', fields: [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['vehicle_type', 'Type'], ['vehicle', 'Year, make, model'], ['engine', 'Engine or outboard'], ['location', 'Where it is'], ['when', 'When'], ['what', "What's going on"]], need: ['name', 'phone', 'location', 'what'] },
  handyman: { label: 'Handyman job', fields: [['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['location', 'Address or town'], ['work', 'Type of job'], ['property', 'Property'], ['when', 'When'], ['what', 'Job details']], need: ['name', 'phone', 'location', 'what'] },
};
function cleanPhotos(list, max) {
  return (Array.isArray(list) ? list : []).slice(0, max).filter((p) => p && typeof p.content === 'string' && p.content.length > 100 && p.content.length < 1900000 && /^[A-Za-z0-9+/=]+$/.test(p.content))
    .map((p) => ({ content: p.content, caption: lineT(p.filename, 80) }));
}
export function leadFromForm(d) {
  if (!d || typeof d !== 'object') return null;
  const consent = d.sms_consent === true || d.sms_consent === 'Yes' || d.sms_consent === 'yes' || d.sms_consent === 'on';
  if (d.form === 'emergency') {
    const f = { name: lineT(d.name, 80), phone: lineT(d.phone, 30), location: lineT(d.location, 200), kind: ['Vehicle', 'Boat or jet ski', 'Home'].includes(d.kind) ? d.kind : 'Not given', vehicle: lineT(d.vehicle, 100), what: clipT(d.what, 2000), page: lineT(d.page, 100) };
    if (!f.name || !f.phone || !f.location || !f.what) return null;
    const lines = [`Needs help with: ${f.kind}`];
    if (f.vehicle && f.kind !== 'Home') lines.push(`Year, make, model: ${f.vehicle}`);
    lines.push(`Where: ${f.location}`, `What is wrong: ${f.what}`);
    if (consent) lines.push('Agreed to texts: Yes');
    return { name: f.name, phone: f.phone, address: f.location, source: 'Emergency form', urgent: true, sms_opt_in: consent, photos: cleanPhotos(d.photos, 3),
      service: f.kind === 'Home' ? 'Handyman / home' : f.kind === 'Boat or jet ski' ? 'Marine' : 'Mobile mechanic',
      summary: ['EMERGENCY', f.vehicle, f.what].filter(Boolean).join(' - '),
      note: `EMERGENCY request from the website (${f.page || '/emergency/'})\n\n` + lines.join('\n') };
  }
  const S = REQUEST_FORMS[d.service];
  if (d.form !== 'request' || !S) return null;
  const f = {};
  for (const [k] of S.fields) f[k] = k === 'what' ? clipT(d[k], 3000) : lineT(d[k], 200);
  for (const k of S.need) if (!f[k]) return null;
  if (f.email && !EMAIL_OK.test(f.email)) f.email = '';
  const kind = (f.vehicle_type || '').toLowerCase();
  const lines = S.fields.filter(([k]) => f[k]).map(([k, label]) => `${label}: ${f[k]}`);
  const pref = ['Call', 'Text', 'Email'].includes(d.contact_pref) ? d.contact_pref : 'Call';
  lines.push(`Best way to reach: ${pref}`, `Agreed to texts: ${consent ? 'Yes' : 'No'}`);
  const n = cleanPhotos(d.photos, 4).length;
  if (n > 0) lines.push(`Photos: ${n}, shown on this lead`);
  return { name: f.name, company: f.company, phone: f.phone, email: f.email, address: f.location, source: 'Website form',
    service: d.service === 'industrial' ? 'Industrial / Millwright' : d.service === 'handyman' ? 'Handyman / home' : (kind.includes('boat') || kind.includes('jet')) ? 'Marine' : 'Mobile mechanic',
    urgent: f.work === 'Emergency breakdown', sms_opt_in: consent, photos: cleanPhotos(d.photos, 4),
    summary: [f.work, f.vehicle, f.what].filter(Boolean).join(' - '),
    note: `${S.label} request from the website (${lineT(d.page, 100) || '/request/'})\n\n` + lines.join('\n') };
}
