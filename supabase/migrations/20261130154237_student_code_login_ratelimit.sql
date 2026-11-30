-- APPLIED to production 2026-11-30 (Lucas's OK, relayed by the lockdown session). See proposed/2026-12-student-credentials/PLAN.md.
-- B. One code+PIN login path with rate limiting, and no "not_found vs wrong_pin" oracle.
--
-- New: public.student_code_login(p_code, p_pin) -> one row, status 'ok' | 'invalid' | 'locked'.
--   'invalid' covers unknown code AND wrong PIN, so the response no longer tells
--   anyone that a code exists.
-- Kept for old clients (same signatures and columns, now thin wrappers):
--   authenticate_student_by_code  -> rows only on 'ok' (unchanged contract)
--   lookup_student_by_code        -> status 'ok' or 'not_found'; never 'wrong_pin'
--     (tafelvierkant StudentContext treats any other status as success, so we must
--      never return a new status word from this function)
--
-- Limits (failures only; successes never count):
--   per code  : 5 failures / 15 min  or 20 failures / 24 h  -> 'locked'
--   per IP    : 30 failures / 15 min                        -> 'locked'
-- Locks are keyed on the TYPED code, not the student, so 'locked' also says
-- nothing about whether the code exists. Attempts while locked are logged too,
-- so hammering keeps the lock on.
-- Traffic today: ~2 code logins/day (edge logs 2026-11-30), so these limits never
-- touch normal use. Caveat: woordenschat.be student_login.php calls from the PHP
-- server, so all its users share one IP for the per-IP limit (30 failures/15 min).

-- 1. Attempt log: keys are HMACs (pepper), not raw codes or IPs. Kept 48 h.
CREATE TABLE IF NOT EXISTS private.student_login_attempts (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code_key  text        NOT NULL,
  ip_key    text        NOT NULL,
  ok        boolean     NOT NULL,
  locked    boolean     NOT NULL DEFAULT false,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_login_attempts_code_at ON private.student_login_attempts (code_key, at) WHERE NOT ok;
CREATE INDEX IF NOT EXISTS student_login_attempts_ip_at   ON private.student_login_attempts (ip_key, at)   WHERE NOT ok;
ALTER TABLE private.student_login_attempts ENABLE ROW LEVEL SECURITY;   -- no policies: nobody but definer functions
REVOKE ALL ON private.student_login_attempts FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.request_ip()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT coalesce(
    nullif(current_setting('request.headers', true), '')::json ->> 'cf-connecting-ip',
    nullif(split_part(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ',', 1), ''),
    'unknown');
$function$;
REVOKE ALL ON FUNCTION private.request_ip() FROM PUBLIC, anon, authenticated;

-- 2. The single login function
CREATE OR REPLACE FUNCTION public.student_code_login(p_code text, p_pin text DEFAULT '')
 RETURNS TABLE(status text, id uuid, first_name text, last_name text, color text, symbol_url text,
               profile_picture_url text, access_hash text, school_id uuid, school_name text,
               organization_type text, premium_school integer, settings jsonb, access_status smallint)
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_code     text := upper(trim(coalesce(p_code, '')));
  v_code_key text := private.student_secret_digest('code:' || upper(trim(coalesce(p_code, ''))));
  v_ip_key   text := private.student_secret_digest('ip:'   || private.request_ip());
  v_locked   boolean;
  s          public.students%ROWTYPE;
  v_ok       boolean;
BEGIN
  SELECT (SELECT count(*) FROM private.student_login_attempts a
           WHERE a.code_key = v_code_key AND NOT a.ok AND a.at > now() - interval '15 minutes') >= 5
      OR (SELECT count(*) FROM private.student_login_attempts a
           WHERE a.code_key = v_code_key AND NOT a.ok AND a.at > now() - interval '24 hours')   >= 20
      OR (SELECT count(*) FROM private.student_login_attempts a
           WHERE a.ip_key = v_ip_key     AND NOT a.ok AND a.at > now() - interval '15 minutes') >= 30
  INTO v_locked;

  IF v_locked THEN
    INSERT INTO private.student_login_attempts (code_key, ip_key, ok, locked) VALUES (v_code_key, v_ip_key, false, true);
    RETURN QUERY SELECT 'locked'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text,
                        NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::jsonb, NULL::smallint;
    RETURN;
  END IF;

  SELECT * INTO s FROM public.students st
  WHERE st.student_code = v_code AND v_code <> '' AND st.is_active = true
  LIMIT 1;

  IF FOUND THEN
    v_ok := private.student_pin_matches(s.pin_hash, p_pin);
  ELSE
    -- equalise timing with a real bcrypt check so response time does not reveal the code exists
    PERFORM private.student_pin_matches('$2a$08$wHgMdtfv8rIQdiz2IGdUYeiqtBHGk3Pj1Cq7c.NSbcuy0ahyrnbAG', p_pin);
    v_ok := false;
  END IF;

  INSERT INTO private.student_login_attempts (code_key, ip_key, ok) VALUES (v_code_key, v_ip_key, v_ok);

  IF NOT v_ok THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text,
                        NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::jsonb, NULL::smallint;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT 'ok'::text, s.id, s.first_name, s.last_name, s.color, s.symbol_url, s.profile_picture_url,
         s.access_hash, s.school_id, sc.name::text, sc.organization_type::text,
         coalesce(sc.premium_school, 0)::integer, s.settings, s.access_status
  FROM (SELECT 1) one
  LEFT JOIN public.schools sc ON sc.id = s.school_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.student_code_login(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_code_login(text, text) TO anon, authenticated;

-- 3. Old entry points become wrappers (same signatures, same columns)
CREATE OR REPLACE FUNCTION public.authenticate_student_by_code(p_code text, p_pin text DEFAULT ''::text)
 RETURNS TABLE(id uuid, first_name text, last_name text, color text, symbol_url text, profile_picture_url text, access_hash text, school_id uuid, settings jsonb, access_status smallint)
 LANGUAGE sql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT l.id, l.first_name, l.last_name, l.color, l.symbol_url, l.profile_picture_url,
         l.access_hash, l.school_id, l.settings, l.access_status
  FROM public.student_code_login(p_code, p_pin) l
  WHERE l.status = 'ok';
$function$;

CREATE OR REPLACE FUNCTION public.lookup_student_by_code(p_code text, p_pin text)
 RETURNS TABLE(status text, id uuid, first_name text, last_name text, color text, profile_picture_url text, school_id uuid, school_name text, organization_type text)
 LANGUAGE sql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN l.status = 'ok' THEN 'ok' ELSE 'not_found' END,
         l.id, l.first_name, l.last_name, l.color, l.profile_picture_url,
         l.school_id, l.school_name, l.organization_type
  FROM public.student_code_login(p_code, p_pin) l;
$function$;

GRANT EXECUTE ON FUNCTION public.authenticate_student_by_code(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_student_by_code(text, text)       TO anon, authenticated;

-- 4. Retention: delete attempts older than 48 h, daily at 03:10
SELECT cron.schedule('purge-student-login-attempts', '10 3 * * *',
  $$DELETE FROM private.student_login_attempts WHERE at < now() - interval '48 hours'$$);
