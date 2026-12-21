// TEST COPY ONLY: lets the CRM's code run on a Supabase (Postgres) database instead of Cloudflare D1.
// It offers the same calls the CRM already uses (prepare, bind, first, all, run, batch), turns the
// SQLite wording into Postgres wording, and sends the statements to the crm_exec function in Supabase.
// Values are written into the statement as quoted literals here, after the SQL has been rewritten,
// so nothing a user typed is ever rewritten or treated as SQL.

const REWRITES = [
  [/\bdatetime\(/g, 'sqlite_datetime('],
  [/\bdate\(/g, 'sqlite_date('],
  [/\bchar\((\d+)\)/g, 'chr($1)'],
  [/\bNOT LIKE\b/g, 'NOT ILIKE'],
  [/(?<!NOT I|I)\bLIKE\b/g, 'ILIKE'],
  [/((?:\b\w+\.)?username) = (\?\d*)/g, 'lower($1) = lower($2)'],
  [/\bMAX\((1|urgent), /g, 'GREATEST($1, '],
  [/((?:\b\w+\.)?\w+) COLLATE NOCASE/g, 'lower($1)'],
];

// SQLite sorts empty (NULL) values first going up and last going down; Postgres does the opposite.
// Add NULLS FIRST / NULLS LAST to every ORDER BY item so lists come out in the same order as before.
export function sqliteNullOrder(s) {
  let out = '', i = 0;
  const up = s.toUpperCase();
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'" || ch === '"') { let j = i + 1; for (; j < s.length; j++) { if (s[j] === ch) { if (s[j + 1] === ch) { j++; continue; } break; } } out += s.slice(i, j + 1); i = j + 1; continue; }
    if (up.startsWith('ORDER BY', i) && !/\w/.test(s[i - 1] || '')) {
      out += s.slice(i, i + 8); i += 8;
      let depth = 0, item = '';
      const flush = () => { const t = item.trimEnd(); if (t.trim() && !/\bNULLS\s+(FIRST|LAST)\s*$/i.test(t)) item = t + (/\bDESC$/i.test(t) ? ' NULLS LAST' : ' NULLS FIRST') + item.slice(t.length); out += item; item = ''; };
      while (i < s.length) {
        const c = s[i];
        if (c === "'" || c === '"') { let j = i + 1; for (; j < s.length; j++) { if (s[j] === c) { if (s[j + 1] === c) { j++; continue; } break; } } item += s.slice(i, j + 1); i = j + 1; continue; }
        if (c === '(') depth++;
        if (c === ')') { if (depth === 0) break; depth--; }
        if (depth === 0 && c === ',') { flush(); out += ','; i++; continue; }
        if (depth === 0 && /^(LIMIT|OFFSET)\b/i.test(s.slice(i)) && /\s/.test(s[i - 1] || '')) break;
        item += c; i++;
      }
      flush();
      continue;
    }
    out += ch; i++;
  }
  return out;
}

export function toPostgres(sql) {
  let s = String(sql).trim().replace(/;\s*$/, '');
  for (const [re, to] of REWRITES) s = s.replace(re, to);
  s = sqliteNullOrder(s);
  let conflict = '';
  if (/^INSERT OR IGNORE INTO/i.test(s)) { s = s.replace(/^INSERT OR IGNORE INTO/i, 'INSERT INTO'); conflict = ' ON CONFLICT DO NOTHING'; }
  else if (/^INSERT OR REPLACE INTO settings/i.test(s)) { s = s.replace(/^INSERT OR REPLACE INTO/i, 'INSERT INTO'); conflict = ' ON CONFLICT (key) DO UPDATE SET value = excluded.value'; }
  if (conflict) { const i = s.search(/\sRETURNING\s/i); s = i >= 0 ? s.slice(0, i) + conflict + s.slice(i) : s + conflict; }
  const write = /^(INSERT|UPDATE|DELETE)\b/i.test(s);
  if (write) {
    if (/\sRETURNING\s/i.test(s)) s = '/*rows*/' + s;
    else s += ' RETURNING *';
  }
  return s;
}

export function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) throw new Error('Binary values are not supported on the test copy');
  if (typeof v === 'object') v = JSON.stringify(v);
  return "'" + String(v).replace(/\u0000/g, '').replace(/'/g, "''") + "'";
}

// Puts the bound values in place of ?, ?1, ?2 ... (skipping quoted text in the SQL itself).
export function inline(sql, binds) {
  let out = '', i = 0, seq = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      for (; j < sql.length; j++) { if (sql[j] === ch) { if (sql[j + 1] === ch) { j++; continue; } break; } }
      out += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (ch === '?') {
      let j = i + 1; while (j < sql.length && sql[j] >= '0' && sql[j] <= '9') j++;
      const n = j > i + 1 ? Number(sql.slice(i + 1, j)) - 1 : seq++;
      if (n < 0 || n >= binds.length) throw new Error('Missing value for ' + sql.slice(i, j));
      out += literal(binds[n]); i = j; continue;
    }
    out += ch; i++;
  }
  return out;
}

function shape(r) {
  const rows = r.rows || [];
  return { success: true, results: rows, meta: { changes: Number(r.changes || 0), last_row_id: r.last_row_id == null ? 0 : Number(r.last_row_id), rows_read: rows.length } };
}

// exec(statements) -> array of { rows, changes, last_row_id }. Default: Supabase over HTTPS.
export function supabaseExec(url, key) {
  const base = String(url).replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json', apikey: key };
  if (!/^sb_/.test(key)) headers.Authorization = 'Bearer ' + key;
  return async (q) => {
    const r = await fetch(base + '/rest/v1/rpc/crm_exec', { method: 'POST', headers, body: JSON.stringify({ q }) });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch (e) { j = null; }
    if (!r.ok) throw new Error('Database error: ' + ((j && (j.message || j.hint)) || t.slice(0, 200) || r.status));
    return j;
  };
}

export function pgDb(exec) {
  const stmt = (sql) => {
    const st = {
      sql, args: [],
      bind(...a) { const n = stmt(sql); n.args = a; return n; },
      text() { return inline(toPostgres(sql), st.args); },
      async all() { return shape((await exec([st.text()]))[0]); },
      async first(col) { const r = (await exec([st.text()]))[0]; const row = (r.rows || [])[0]; return row === undefined ? null : col ? row[col] ?? null : row; },
      async run() { return shape((await exec([st.text()]))[0]); },
      async raw() { const r = (await exec([st.text()]))[0]; return (r.rows || []).map((x) => Object.values(x)); },
    };
    return st;
  };
  return {
    prepare: stmt,
    async batch(list) { if (!list.length) return []; const r = await exec(list.map((s) => s.text())); return r.map(shape); },
    async exec(sql) { await exec([toPostgres(sql)]); return { count: 1 }; },
  };
}
