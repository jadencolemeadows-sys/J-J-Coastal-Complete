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
