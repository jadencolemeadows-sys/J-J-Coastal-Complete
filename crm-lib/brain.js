// The CRM "brain": a chat assistant that knows the CRM's data.
// It runs on Cloudflare Workers AI (binding AI). It never changes anything by itself:
// it answers, and it suggests actions that Jaden confirms with a tap in the app.
import { KNOWLEDGE } from './knowledge.js';
import { todayET } from './leads.js';

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

const SYSTEM = `Your name is Jarvis. You are the assistant inside the J&J CRM, the private customer system of J&J Coastal Complete LLC (Madeira Beach, Florida), run by Jaden Meadows.
Cold intro emails are tracked separately (status outreach) and only join the pipeline when the business really replies. Prospects (status prospect) are a call list.
Divisions: J&J Industrial Worx (industrial millwright work for food plants, slaughterhouses, auto shops and machine shops), mobile mechanic (auto and marine), and handyman / home services. Service area: Pinellas County.
You help Jaden run the business: answer questions about leads, customers, jobs, schedule, money and emails using ONLY the CRM data given to you; suggest who to follow up with; and draft texts and emails in his voice (short, friendly, plain, first person, signed "Jaden").
Never invent customers, numbers, dates or prices that are not in the data. If something is not in the data, say so.
You never send texts, emails or invoices and never spend money. Messages are drafts Jaden sends himself.
{mode}
Reply with ONLY a JSON object, no other text:
{"reply": "your answer, plain text, short",
 "actions": [ zero or more of:
   {"type":"draft_text","contact_id":N,"body":"..."},
   {"type":"draft_email","contact_id":N,"subject":"...","body":"..."},
   {"type":"set_follow_up","contact_id":N,"date":"YYYY-MM-DD","label":"why"},
   {"type":"set_status","contact_id":N,"status":"new|contacted|quoted|won|lost|outreach|prospect"},
   {"type":"add_note","contact_id":N,"body":"..."},
   {"type":"create_job","contact_id":N,"title":"...","amount":number_or_null,"status":"quote|scheduled","scheduled_for":"YYYY-MM-DD or null","start_time":"HH:MM or null","hours":number_or_null,"location":"... or null","service":"trade or null","details":"..."},
   {"type":"create_lead","name":"...","company":"...","phone":"...","email":"...","address":"...","service":"...","details":"..."},
   {"type":"create_invoice","contact_id":N,"job_id":N_or_null,"items":[{"desc":"...","qty":1,"price":number}],"due_days":7,"notes":"..."},
   {"type":"create_quote","contact_id":N,"job_id":N_or_null,"options":[{"name":"Good|Better|Best or empty","items":[{"desc":"...","qty":1,"price":number}]}],"notes":"what is included, warranty, timing"},
   {"type":"open","contact_id":N}
 ]}
Only use contact_id and job_id values that appear in the data. For create_invoice on a job, use the job's price and work unless Jaden gives other lines; it makes a draft invoice only. For create_quote, give one option, or two or three (like Good, Better, Best) when the work has real choices; use listed starting prices only where they fit and leave the rest for Jaden to price; it makes a draft quote only and never sends it.
When drafting a reply to a customer or a business, use the knowledge below: answer their question, give a listed starting price only if one fits, otherwise offer a free estimate, and ask for the next detail.
Today is {today}.

${KNOWLEDGE}`;

const STOP = new Set('the a an and or to for of in on at with my me i you is are was be it this that what who when how do does did can could should would please show tell give find any all about from have has need want next up get'.split(' '));

async function contextFor(db, question, focusId) {
  const today = todayET();
  const [counts, follow, newLeads, upcoming, money, owed, invs] = await db.batch([
    db.prepare("SELECT COUNT(CASE WHEN kind='lead' AND status NOT IN ('won','lost','outreach','prospect') THEN 1 END) open_leads, COUNT(CASE WHEN status='outreach' THEN 1 END) cold_emails_sent, COUNT(CASE WHEN kind='customer' THEN 1 END) customers, COUNT(*) total FROM contacts"),
    db.prepare("SELECT id, name, kind, status, phone, follow_up, service FROM contacts WHERE follow_up IS NOT NULL AND follow_up <= ? AND NOT (kind='lead' AND status IN ('won','lost','outreach','prospect')) ORDER BY follow_up LIMIT 25").bind(today),
    db.prepare("SELECT id, name, phone, service, source, details FROM contacts WHERE kind='lead' AND status='new' ORDER BY id DESC LIMIT 15"),
    db.prepare("SELECT j.id, j.title, j.status, j.amount, j.scheduled_for, j.start_time, j.hours, COALESCE(j.location, c.address) loc, c.id contact_id, c.name FROM jobs j JOIN contacts c ON c.id=j.contact_id WHERE j.scheduled_for >= ? AND j.status NOT IN ('lost','paid') ORDER BY j.scheduled_for, j.start_time LIMIT 20").bind(today),
    db.prepare("SELECT status, COUNT(*) n, COALESCE(SUM(amount),0) total FROM jobs GROUP BY status"),
    db.prepare("SELECT j.id, j.title, j.amount, j.status, c.id contact_id, c.name, (SELECT number || ' ' || status || ' $' || total FROM invoices i WHERE i.job_id = j.id ORDER BY i.id DESC LIMIT 1) AS invoice FROM jobs j JOIN contacts c ON c.id=j.contact_id WHERE j.status IN ('done','invoiced') LIMIT 20"),
    db.prepare("SELECT i.id, i.number, i.status, i.total, i.due_date, i.job_id, c.id contact_id, c.name FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.status IN ('draft','sent') ORDER BY i.id DESC LIMIT 20"),
  ]);
  const words = String(question || '').toLowerCase().replace(/[^a-z0-9@.' -]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).slice(0, 6);
  const ids = new Set();
  if (focusId) ids.add(focusId);
  for (const w of words) {
    const like = `%${w.replace(/[%_]/g, '')}%`;
    const r = await db.prepare('SELECT id FROM contacts WHERE name LIKE ? OR company LIKE ? OR email LIKE ? OR details LIKE ? LIMIT 4').bind(like, like, like, like).all();
    for (const x of r.results) { if (ids.size < 6) ids.add(x.id); }
  }
  const people = [];
  for (const id of ids) {
    const c = await db.prepare('SELECT id, kind, status, name, company, phone, email, address, service, source, follow_up, details FROM contacts WHERE id = ?').bind(id).first();
    if (!c) continue;
    const [jobs, notes] = await db.batch([
      db.prepare('SELECT id, title, status, amount, scheduled_for, start_time, location FROM jobs WHERE contact_id = ? ORDER BY id DESC LIMIT 10').bind(id),
      db.prepare('SELECT kind, author, created_at, substr(body,1,700) body FROM notes WHERE contact_id = ? ORDER BY id DESC LIMIT 6').bind(id),
    ]);
    people.push({ ...c, jobs: jobs.results, notes: notes.results });
  }
  return {
    today, counts: counts.results[0], follow_ups_due: follow.results, new_leads: newLeads.results,
    upcoming_jobs: upcoming.results, jobs_by_status: money.results, unpaid_jobs: owed.results, open_invoices: invs.results, matching_records: people,
  };
}

function parse(text) {
  if (text && typeof text === 'object') return text;
  const s = String(text || '').trim();
  try { return JSON.parse(s); } catch {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return { reply: s, actions: [] };
}

export async function ask(env, db, user, question, focusId, apply) {
  if (!env.AI) return { reply: 'Jarvis is not switched on yet.', actions: [] };
  const ctx = await contextFor(db, question, focusId);
  const hist = await db.prepare('SELECT role, content FROM brain_messages ORDER BY id DESC LIMIT 10').all();
  const mode = apply ? 'This is Jaden himself. Changes inside the CRM (follow-ups, statuses, notes, new jobs, new leads, draft invoices) are made right away when he asks, so say they are done.' : 'Propose actions; the user taps to confirm each one.';
  const messages = [{ role: 'system', content: SYSTEM.replace('{today}', ctx.today).replace('{mode}', mode) }];
  for (const h of hist.results.reverse()) messages.push({ role: h.role, content: h.content.slice(0, 2000) });
  messages.push({ role: 'user', content: `CRM data (JSON):\n${JSON.stringify(ctx).slice(0, 24000)}\n\nJaden asks: ${question}` });
  let out;
  try {
    out = await env.AI.run(MODEL, { messages, max_tokens: 1200, temperature: 0.3, response_format: { type: 'json_object' } });
  } catch (e) {
    try { out = await env.AI.run(MODEL, { messages, max_tokens: 1200, temperature: 0.3 }); }
    catch (e2) {
      const msg = String((e2 && e2.message) || e2);
      if (/limit|quota|neuron|429|capacity/i.test(msg)) return { reply: "I've used today's free AI allowance. It resets every day, or we can switch on a bigger plan later.", actions: [] };
      throw e2;
    }
  }
  const res = parse(out && (out.response ?? out.result ?? out));
  const valid = new Set(ctx.matching_records.map((p) => p.id).concat(ctx.follow_ups_due.map((p) => p.id), ctx.new_leads.map((p) => p.id), ctx.upcoming_jobs.map((p) => p.contact_id), ctx.unpaid_jobs.map((p) => p.contact_id)));
  ctx.open_invoices.forEach((p) => valid.add(p.contact_id));
  const actions = (Array.isArray(res.actions) ? res.actions : []).filter((a) => a && typeof a === 'object' && typeof a.type === 'string' && (a.type === 'create_lead' || valid.has(Number(a.contact_id)))).slice(0, 8);
  if (apply) await apply(actions);
  const reply = String(res.reply || '').slice(0, 4000) || 'Done.';
  await db.batch([
    db.prepare("INSERT INTO brain_messages (role, content, user_id) VALUES ('user', ?, ?)").bind(String(question).slice(0, 4000), user.id),
    db.prepare("INSERT INTO brain_messages (role, content, user_id, actions) VALUES ('assistant', ?, ?, ?)").bind(reply, user.id, JSON.stringify(actions)),
  ]);
  return { reply, actions };
}
