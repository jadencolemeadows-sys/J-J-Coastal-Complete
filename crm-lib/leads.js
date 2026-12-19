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
    if (!existing) await queueText(db, 'new_lead', id, null, today);
    return true;
  } catch (e) {
    console.log('crm saveLead failed', e && e.message);
    return false;
  }
}
