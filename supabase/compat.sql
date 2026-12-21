-- Times are kept as text 'YYYY-MM-DD HH:MM:SS' in UTC, exactly like the live CRM.
CREATE OR REPLACE FUNCTION sqlite_ts(t text, mods text[]) RETURNS timestamp LANGUAGE plpgsql STABLE AS $f$
DECLARE ts timestamp; m text;
BEGIN
  IF t IS NULL THEN RETURN NULL; END IF;
  IF lower(t) = 'now' THEN ts := (now() AT TIME ZONE 'utc');
  ELSE BEGIN ts := t::timestamp; EXCEPTION WHEN others THEN RETURN NULL; END; END IF;
  FOREACH m IN ARRAY coalesce(mods, '{}') LOOP
    m := lower(trim(m));
    IF m ~ '^[+-]?\s*[0-9.]+\s+(second|minute|hour|day|month|year)s?$' THEN ts := ts + replace(m, '+', '')::interval;
    ELSIF m = 'start of day' THEN ts := date_trunc('day', ts);
    ELSIF m = 'start of month' THEN ts := date_trunc('month', ts);
    ELSIF m = 'start of year' THEN ts := date_trunc('year', ts);
    ELSIF m IN ('utc', 'localtime') THEN NULL;
    ELSE RETURN NULL; END IF;
  END LOOP;
  RETURN ts;
END $f$;
CREATE OR REPLACE FUNCTION sqlite_datetime(t text, VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS $f$ SELECT to_char(sqlite_ts(t, mods), 'YYYY-MM-DD HH24:MI:SS') $f$;
CREATE OR REPLACE FUNCTION sqlite_date(t text, VARIADIC mods text[] DEFAULT '{}') RETURNS text LANGUAGE sql STABLE AS $f$ SELECT to_char(sqlite_ts(t, mods), 'YYYY-MM-DD') $f$;
CREATE OR REPLACE FUNCTION julianday(t text) RETURNS double precision LANGUAGE sql STABLE AS $f$ SELECT extract(epoch FROM sqlite_ts(t, '{}'))::double precision / 86400 + 2440587.5 $f$;
CREATE OR REPLACE FUNCTION instr(a text, b text) RETURNS integer LANGUAGE sql IMMUTABLE AS $f$ SELECT strpos(a, b) $f$;
CREATE OR REPLACE FUNCTION round(x double precision, n integer) RETURNS double precision LANGUAGE sql IMMUTABLE AS $f$ SELECT round(x::numeric, n)::double precision $f$;
-- Column defaults use datetime('now').
CREATE OR REPLACE FUNCTION datetime(t text) RETURNS text LANGUAGE sql STABLE AS $f$ SELECT sqlite_datetime(t) $f$;

-- The one door the CRM uses: runs its statements in one transaction and returns rows as JSON.
-- Writes come in with RETURNING * already added by the CRM, so the answer can say how many rows changed.
CREATE OR REPLACE FUNCTION crm_exec(q text[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
DECLARE res jsonb := '[]'::jsonb; s text; r jsonb; k text; want boolean;
BEGIN
  PERFORM set_config('standard_conforming_strings', 'on', true);
  FOREACH s IN ARRAY q LOOP
    want := s LIKE '/*rows*/%';
    k := lower(substring(regexp_replace(s, '^\s*(/\*rows\*/)?\s*', '') FROM '^[A-Za-z]+'));
    IF k IN ('select', 'with', 'values') THEN
      EXECUTE 'SELECT coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) FROM (' || s || ') t' INTO r;
      res := res || jsonb_build_array(jsonb_build_object('rows', r, 'changes', 0));
    ELSIF k IN ('insert', 'update', 'delete') THEN
      EXECUTE 'WITH t AS (' || s || ') SELECT jsonb_build_object(''changes'', count(*), ''last_row_id'', (array_agg(to_jsonb(t) -> ''id''))[count(*)::int], ''rows'', CASE WHEN ' || want::text || ' THEN coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) ELSE ''[]''::jsonb END) FROM t' INTO r;
      res := res || jsonb_build_array(r);
    ELSE
      EXECUTE s;
      res := res || jsonb_build_array(jsonb_build_object('rows', '[]'::jsonb, 'changes', 0));
    END IF;
  END LOOP;
  RETURN res;
END $f$;
