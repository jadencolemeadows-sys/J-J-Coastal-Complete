// Text automations: templates plus a queue of texts that are ready to send.
// Texts go out from Jaden's own phone: the CRM fills in the text and opens his messages app.
// Nothing is sent automatically, and leads that came from cold intro emails never get automated texts.
import { todayET } from './leads.js';

export const DEFAULT_AUTOMATIONS = [
  ['new_lead', 'New lead: thank you', "Hi {first_name}, this is Jaden with J&J Coastal Complete. Thanks for reaching out. I got your request and will call you shortly. You can reply here anytime.", 1],
  ['job_scheduled', 'Job booked: confirmation', "Hi {first_name}, you're booked with J&J Coastal Complete for {date}{at_time}{at_location}. Reply here if anything changes. - Jaden", 2],
  ['day_before', 'Day before: reminder', "Hi {first_name}, a reminder that J&J Coastal Complete is coming tomorrow, {date}{at_time}. Reply here if you need to change it. - Jaden", 3],
  ['on_my_way', 'On my way', "Hi {first_name}, Jaden with J&J Coastal Complete here. I'm on my way to you now.", 4],
  ['job_done', 'Job done: thank you', "Hi {first_name}, thanks for choosing J&J Coastal Complete. Your job is done. Reply here with any questions. A Google review would mean a lot to us. - Jaden", 5],
];

export async function ensureAutomations(db) {
  const n = await db.prepare('SELECT COUNT(*) AS n FROM automations').first();
  if (n && n.n >= DEFAULT_AUTOMATIONS.length) return;
  await db.batch(DEFAULT_AUTOMATIONS.map(([k, name, t, sort]) => db.prepare('INSERT OR IGNORE INTO automations (key, name, enabled, template, sort) VALUES (?, ?, 1, ?, ?)').bind(k, name, t, sort)));
}

function niceDate(d) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day, 12)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
function niceTime(t) {
  if (!t) return '';
  const h = +t.slice(0, 2);
  return `${h % 12 || 12}:${t.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}
export function fill(template, c, j) {
  const first = String((c && c.name) || '').trim().split(/\s+/)[0] || 'there';
  const loc = j ? (j.location || (c && c.address) || '') : '';
  const vars = {
    first_name: first, name: (c && c.name) || '',
    date: j ? niceDate(j.scheduled_for) : '', time: j ? niceTime(j.start_time) : '',
    at_time: j && j.start_time ? ` at ${niceTime(j.start_time)}` : '',
    location: loc, at_location: loc ? `, at ${loc}` : '',
    price: j && j.amount != null ? `$${Number(j.amount).toFixed(Number(j.amount) % 1 ? 2 : 0)}` : '',
    work: j ? j.title || '' : '',
  };
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/\s+/g, ' ').trim();
}

// Adds one text to the queue if its automation is on and the person can get texts. Never throws.
export async function queueText(db, key, contactId, jobId, dueDate) {
  try {
    await ensureAutomations(db);
    const a = await db.prepare('SELECT enabled, template FROM automations WHERE key = ?').bind(key).first();
    if (!a || !a.enabled) return false;
    const c = await db.prepare('SELECT id, name, phone, address, source, kind FROM contacts WHERE id = ?').bind(contactId).first();
    if (!c || !c.phone || String(c.phone).replace(/\D/g, '').length < 10) return false;
    if (c.source === 'Intro email' && c.kind !== 'customer') return false; // no automated texts to cold outreach
    const j = jobId ? await db.prepare('SELECT id, title, amount, scheduled_for, start_time, location FROM jobs WHERE id = ?').bind(jobId).first() : null;
    const due = dueDate || todayET();
    const ext = `${key}:${contactId}:${jobId || 0}:${key === 'new_lead' ? '' : (j && j.scheduled_for) || due}`;
    await db.prepare('INSERT OR IGNORE INTO text_queue (ext, automation_key, contact_id, job_id, phone, body, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(ext, key, contactId, jobId || null, c.phone, fill(a.template, c, j), due).run();
    return true;
  } catch (e) {
    console.log('queueText failed', e && e.message);
    return false;
  }
}

// Day-before reminders for jobs scheduled tomorrow (called when the dashboard loads).
export async function queueDayBefore(db, today) {
  const [y, m, d] = today.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const rows = await db.prepare("SELECT id, contact_id FROM jobs WHERE scheduled_for = ? AND status IN ('scheduled','quote')").bind(t).all();
  for (const r of rows.results || []) await queueText(db, 'day_before', r.contact_id, r.id, today);
}
