# J&J CRM test copy on Supabase

A side-by-side TEST COPY of the CRM that keeps its data in Supabase (Postgres) instead of Cloudflare D1.
The real CRM (branch `crm`, crm.jjcoastalcomplete.pro, D1) is not touched by any of this.

- Address: https://crm-supabase.j-j-coastal-complete.pages.dev/crm/ (branch `crm-supabase`).
- The switch only happens on that address, and only when the Cloudflare Pages variables
  `SUPABASE_URL` and `SUPABASE_KEY` (the project's secret / service_role key) are set.
- Do not merge `crm-supabase` into `crm` without Jaden's yes.

## Files
- `d1-schema.sql`: the live D1 tables (copied Dec 21, 2026).
- `compat.sql` + `gen.py` -> `schema.sql`: Postgres tables, SQLite helpers (datetime, julianday, instr, round),
  the `crm_exec` function the CRM calls, and row level security on every table (the public anon key reads nothing).
- `copy.mjs`: turns rows read from D1 into INSERTs. Leaves out sign-in sessions, phone-alert subscriptions,
  the email queue and every saved key (Twilio, Stripe, Facebook, Google, Mercury), so the copy can't text,
  charge, post or buzz anyone.
- `../crm-lib/pg.js`: the adapter (same calls as D1; rewrites SQLite wording; NULL order like SQLite).

## Setup order
1. Jaden connects Supabase and creates a free project.
2. Run `schema.sql` in the project (SQL editor or MCP execute_sql).
3. Copy the data: read each D1 table, `node supabase/copy.mjs dump.json > data.sql`, run data.sql.
4. Jaden adds `SUPABASE_URL` and `SUPABASE_KEY` in Cloudflare Pages > Settings > Variables (Preview).
5. Open the test address and sign in with the same username and password.

Tested Dec 21 against real Postgres (PGlite): every CRM screen and a full write flow give the same
results as D1.
