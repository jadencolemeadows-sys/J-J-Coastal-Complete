CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS setup_codes (code_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts (id INTEGER PRIMARY KEY, ip TEXT, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'lead',
  status TEXT NOT NULL DEFAULT 'new',
  name TEXT NOT NULL,
  company TEXT, phone TEXT, email TEXT, address TEXT,
  service TEXT, source TEXT,
  urgent INTEGER NOT NULL DEFAULT 0,
  follow_up TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contacts_kind ON contacts(kind, status);
CREATE INDEX IF NOT EXISTS contacts_follow ON contacts(follow_up);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  service TEXT,
  status TEXT NOT NULL DEFAULT 'quote',
  amount REAL,
  scheduled_for TEXT,
  start_time TEXT,
  hours REAL,
  location TEXT,
  follow_up TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS jobs_contact ON jobs(contact_id);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL,
  job_id INTEGER,
  body TEXT NOT NULL,
  author TEXT,
  kind TEXT,
  ext_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS notes_contact ON notes(contact_id);
CREATE UNIQUE INDEX IF NOT EXISTS notes_ext ON notes(ext_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS automations (key TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, template TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS text_queue (id INTEGER PRIMARY KEY, ext TEXT UNIQUE, automation_key TEXT, contact_id INTEGER NOT NULL, job_id INTEGER, phone TEXT NOT NULL, body TEXT NOT NULL, due_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), done_at TEXT);
CREATE TABLE IF NOT EXISTS brain_messages (id INTEGER PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL, actions TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
-- Team roles, job assignment and invoices (added Dec 19).
-- On a database made before this, run: ALTER TABLE contacts ADD COLUMN business TEXT; ALTER TABLE jobs ADD COLUMN business TEXT; ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'tech'; UPDATE users SET role = 'owner' WHERE id = (SELECT MIN(id) FROM users); ALTER TABLE jobs ADD COLUMN assigned_to INTEGER; ALTER TABLE contacts ADD COLUMN won_at TEXT;
CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY, number TEXT UNIQUE, contact_id INTEGER NOT NULL, job_id INTEGER, status TEXT NOT NULL DEFAULT 'draft', items TEXT NOT NULL DEFAULT '[]', subtotal REAL NOT NULL DEFAULT 0, tax_rate REAL NOT NULL DEFAULT 0, tax REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0, due_date TEXT, notes TEXT, pay_link TEXT, token TEXT UNIQUE NOT NULL, business TEXT, created_by INTEGER, paid_method TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT, paid_at TEXT);
CREATE INDEX IF NOT EXISTS invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS invoices_job ON invoices(job_id);
-- Texting (added Dec 19). On an older database: ALTER TABLE contacts ADD COLUMN sms_opt_in INTEGER; ALTER TABLE contacts ADD COLUMN sms_opt_at TEXT; ALTER TABLE contacts ADD COLUMN sms_opt_source TEXT;
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, channel TEXT NOT NULL DEFAULT 'sms', direction TEXT NOT NULL, status TEXT, body TEXT, subject TEXT, from_num TEXT, to_num TEXT, sid TEXT UNIQUE, campaign_id INTEGER, error TEXT, author TEXT, read_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS messages_contact ON messages(contact_id);
CREATE TABLE IF NOT EXISTS campaigns (id INTEGER PRIMARY KEY, name TEXT NOT NULL, body TEXT NOT NULL, filters TEXT, status TEXT NOT NULL DEFAULT 'draft', total INTEGER DEFAULT 0, sent INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS reset_codes (code_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL);
-- Payments seen in bank emails (Zelle), waiting for Jaden to confirm against an invoice.
CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, source TEXT NOT NULL DEFAULT 'Zelle', amount REAL NOT NULL, sender TEXT, paid_on TEXT, memo TEXT, ext_id TEXT UNIQUE, contact_id INTEGER, invoice_id INTEGER, status TEXT NOT NULL DEFAULT 'unconfirmed', created_at TEXT NOT NULL DEFAULT (datetime('now')));

-- Quotes with up to 3 options; the customer approves or declines at /crm/q/<token>.
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY,
  number TEXT,
  contact_id INTEGER NOT NULL,
  job_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',
  options TEXT NOT NULL DEFAULT '[]',
  tax_rate REAL NOT NULL DEFAULT 0,
  chosen INTEGER,
  deposit_pct REAL NOT NULL DEFAULT 0,
  notes TEXT,
  valid_until TEXT,
  token TEXT UNIQUE,
  business TEXT,
  created_by INTEGER,
  signer TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS quotes_contact ON quotes(contact_id);
CREATE INDEX IF NOT EXISTS quotes_job ON quotes(job_id);
-- Customer page link (added Dec 19): ALTER TABLE contacts ADD COLUMN portal_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS contacts_portal ON contacts(portal_token);

-- Job time clock, job costs, payment reminders, review requests (added Dec 19).
CREATE TABLE IF NOT EXISTS time_entries (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, user_id INTEGER NOT NULL, started_at TEXT NOT NULL DEFAULT (datetime('now')), ended_at TEXT, minutes INTEGER, note TEXT);
CREATE INDEX IF NOT EXISTS time_job ON time_entries(job_id);
CREATE INDEX IF NOT EXISTS time_user ON time_entries(user_id, started_at);
CREATE TABLE IF NOT EXISTS job_costs (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'parts', description TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS costs_job ON job_costs(job_id);
-- ALTER TABLE invoices ADD COLUMN reminded_at TEXT;
-- ALTER TABLE invoices ADD COLUMN remind_count INTEGER NOT NULL DEFAULT 0;
-- ALTER TABLE contacts ADD COLUMN review_asked_at TEXT;
-- ALTER TABLE jobs ADD COLUMN checklist TEXT;  -- job checklist JSON [{t,d}] (Dec 19)

-- Tasks, team location while clocked in, county scans (added Dec 19).
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, due_date TEXT, contact_id INTEGER, job_id INTEGER, done_at TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS user_locations (user_id INTEGER PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, job_id INTEGER, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS scans (id INTEGER PRIMARY KEY, state TEXT, county TEXT, fips TEXT, what TEXT, goal TEXT, found INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
-- ALTER TABLE users ADD COLUMN loc_consent_at TEXT;
CREATE TABLE IF NOT EXISTS job_photos (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL, mime TEXT NOT NULL DEFAULT 'image/jpeg', data TEXT NOT NULL, caption TEXT, ai_text TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS photos_job ON job_photos(job_id);
CREATE TABLE IF NOT EXISTS ad_campaigns (id INTEGER PRIMARY KEY, name TEXT NOT NULL, business TEXT, service TEXT, goal TEXT, area TEXT, budget_day REAL, start_date TEXT, end_date TEXT, audience TEXT, headline TEXT, primary_text TEXT, description TEXT, cta TEXT, status TEXT NOT NULL DEFAULT 'idea', spend REAL, leads INTEGER, notes TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));

-- Photos people attach on the website request forms, shown on the lead.
CREATE TABLE IF NOT EXISTS lead_photos (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, mime TEXT NOT NULL DEFAULT 'image/jpeg', data TEXT NOT NULL, caption TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS lead_photos_contact ON lead_photos(contact_id);

-- Business costs that are not tied to one job (fuel, insurance, tools, phone...). business NULL = shared by both.
CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY, spent_on TEXT NOT NULL, business TEXT, category TEXT NOT NULL DEFAULT 'other', amount REAL NOT NULL, vendor TEXT, note TEXT, ext_id TEXT UNIQUE, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS expenses_month ON expenses(spent_on);
-- ALTER TABLE invoices ADD COLUMN stripe_link TEXT; -- the Stripe pay link id made when the invoice is sent

-- Facebook (Meta): leads and Messenger chats already pulled into the CRM, so each lands once.
CREATE TABLE IF NOT EXISTS meta_links (ext_id TEXT PRIMARY KEY, contact_id INTEGER, last TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

-- Job tracker (Dec 19): ALTER TABLE jobs ADD COLUMN enroute_at TEXT; ALTER TABLE jobs ADD COLUMN enroute_by INTEGER; ALTER TABLE jobs ADD COLUMN arrived_at TEXT; ALTER TABLE jobs ADD COLUMN eta_min INTEGER; ALTER TABLE jobs ADD COLUMN eta_mi REAL; ALTER TABLE jobs ADD COLUMN eta_src TEXT; ALTER TABLE jobs ADD COLUMN eta_calc_at TEXT; ALTER TABLE jobs ADD COLUMN geo_lat REAL; ALTER TABLE jobs ADD COLUMN geo_lng REAL; ALTER TABLE jobs ADD COLUMN geo_for TEXT;
CREATE TABLE IF NOT EXISTS text_addresses (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, message_id INTEGER, address TEXT NOT NULL, text TEXT, lat REAL, lng REAL, job_id INTEGER, eta_min INTEGER, eta_sent_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS textaddr_contact ON text_addresses(contact_id);
CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, ua TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

-- Emails that reach the CRM's own address (the jj-crm-mail Worker saves them; the CRM reads and files them, then drops the copy).
CREATE TABLE IF NOT EXISTS mail_inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, mail_from TEXT, rcpt_to TEXT, raw TEXT, size INTEGER, cut INTEGER DEFAULT 0, received_at TEXT DEFAULT (datetime('now')), done_at TEXT, result TEXT, contact_id INTEGER);
ALTER TABLE payments ADD COLUMN business TEXT;
-- County outlines for the county scan (filled once; reading one row is much cheaper than the whole US map).
CREATE TABLE IF NOT EXISTS geo_counties (fips TEXT PRIMARY KEY, name TEXT, bbox TEXT, rings TEXT);

-- Photos and files people text in (kept at Twilio, shown through the CRM).
CREATE TABLE IF NOT EXISTS msg_media (id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL, url TEXT NOT NULL, mime TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(message_id, url));
CREATE INDEX IF NOT EXISTS msg_media_msg ON msg_media(message_id);
-- Dec 23: email filing, maintenance plans, price book (also created on first use by crm-lib/pro.js)
CREATE TABLE IF NOT EXISTS mail_unfiled (id INTEGER PRIMARY KEY, ext_id TEXT UNIQUE, account TEXT, direction TEXT NOT NULL DEFAULT 'in', addr TEXT, name TEXT, subject TEXT, body TEXT, url TEXT, sent_at TEXT, status TEXT NOT NULL DEFAULT 'new', contact_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS notes_kind ON notes(kind, created_at);
CREATE TABLE IF NOT EXISTS agreements (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, title TEXT NOT NULL, business TEXT, service TEXT, price REAL NOT NULL DEFAULT 0, bill_every TEXT NOT NULL DEFAULT 'month', visit_every TEXT NOT NULL DEFAULT 'month', visit_hours REAL, start_time TEXT, location TEXT, details TEXT, start_date TEXT NOT NULL, end_date TEXT, next_visit TEXT, next_bill TEXT, auto_invoice INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS price_items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'service', unit TEXT, price REAL NOT NULL DEFAULT 0, cost REAL, trade TEXT, details TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
-- ALTER TABLE jobs ADD COLUMN agreement_id INTEGER; ALTER TABLE invoices ADD COLUMN agreement_id INTEGER;
-- Dec 23: Projects and Potential Clients. ALTER TABLE contacts ADD COLUMN project INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS mail_drafts (id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL, draft_id TEXT UNIQUE, account TEXT, to_addr TEXT, subject TEXT, body TEXT, url TEXT, status TEXT NOT NULL DEFAULT 'ready', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
