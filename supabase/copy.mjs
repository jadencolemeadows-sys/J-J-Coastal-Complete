// Turns rows read from the live D1 database into Postgres INSERT statements for the Supabase TEST COPY.
// Left out on purpose: sign-in sessions and codes, phone-alert subscriptions, the email queue,
// and every saved key (Twilio, Stripe, Facebook, Google, Mercury), so the test copy cannot text,
// charge, post or buzz anyone. Usage: node supabase/copy.mjs dump.json > data.sql
//   dump.json = { "table": [ {row}, ... ], ... }
import { readFileSync } from 'node:fs';
import { literal } from '../crm-lib/pg.js';

export const SKIP_TABLES = new Set(['sessions', 'reset_codes', 'setup_codes', 'login_attempts', 'push_subs', 'mail_inbox']);
export const SKIP_SETTINGS = /^(tw_|stripe_key|stripe_wh|stripe_whsec|meta_token|meta_page_token|google_key|mercury_token|vapid_key|enc_key|import_|mail_confirm)/;
const ID_TABLES = ['ad_campaigns', 'brain_messages', 'campaigns', 'contacts', 'expenses', 'invoices', 'job_costs', 'job_photos', 'jobs', 'lead_photos', 'messages', 'notes', 'payments', 'quotes', 'scans', 'tasks', 'text_addresses', 'text_queue', 'time_entries', 'users'];

export function dumpToSql(dump, perInsert = 50) {
  const out = ['BEGIN;'];
  for (const [table, rows0] of Object.entries(dump)) {
    if (SKIP_TABLES.has(table) || !/^[a-z_]+$/.test(table)) continue;
    const rows = table === 'settings' ? rows0.filter((r) => !SKIP_SETTINGS.test(r.key)) : rows0;
    out.push(`DELETE FROM ${table};`);
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]).filter((c) => /^[a-z_0-9]+$/.test(c));
    for (let i = 0; i < rows.length; i += perInsert) {
      const vals = rows.slice(i, i + perInsert).map((r) => '(' + cols.map((c) => literal(r[c])).join(', ') + ')');
      out.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES\n${vals.join(',\n')};`);
    }
  }
  for (const t of ID_TABLES) if (t in dump) out.push(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), coalesce((SELECT max(id) FROM ${t}), 0) + 1, false);`);
  out.push('COMMIT;');
  return out.join('\n');
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()) && process.argv[2]) process.stdout.write(dumpToSql(JSON.parse(readFileSync(process.argv[2], 'utf8'))) + '\n');
