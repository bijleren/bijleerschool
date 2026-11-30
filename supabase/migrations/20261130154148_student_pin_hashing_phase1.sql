-- APPLIED to production 2026-11-30 (Lucas's OK, relayed by the lockdown session). See proposed/2026-12-student-credentials/PLAN.md.
-- A. Student PIN hashing, phase 1 (DB only, no client change needed).
--
-- * New column students.pin_hash = bcrypt(HMAC-SHA256(pin, pepper)). The pepper is a
--   random 32-byte secret in Supabase Vault, so a leaked pin_hash alone is useless:
--   a 4-digit PIN under plain bcrypt falls to 10,000 guesses in minutes.
-- * students.has_pin (generated) replaces "pin_code IS NOT NULL" checks in readers.
-- * A trigger keeps pin_hash in step with pin_code. Phase 1 therefore needs no
--   client change: every existing writer (PHP manage_students / family_dashboard /
--   manage_list / manage_students_supabase / user_profile, bijleer.school
--   SchoolDetail / StudentDetail, tafelvierkant EditStudent) keeps writing pin_code
--   and the hash follows.
-- * Plaintext pin_code is still stored in phase 1, so coach screens keep showing it.
--   Phase 2 (C_student_pin_hashing_phase2.sql) wipes it once coach UIs are updated.
--
-- Depends on: pgcrypto (extensions), supabase_vault. Both present.

-- 1. Pepper in Vault (generated here; never written to git).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'student_pin_pepper') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'student_pin_pepper',
      'HMAC pepper for students.pin_hash and login rate-limit keys. Losing it = every PIN must be reset.'
    );
  END IF;
END $$;

-- 2. Columns
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS pin_hash   text,
  ADD COLUMN IF NOT EXISTS pin_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS has_pin    boolean GENERATED ALWAYS AS (pin_hash IS NOT NULL) STORED;

COMMENT ON COLUMN public.students.pin_hash IS
  'bcrypt(hmac_sha256(pin, vault:student_pin_pepper)). Never compare in clients; use student_code_login().';
COMMENT ON COLUMN public.students.has_pin IS 'True when the student must enter a PIN. Use this instead of pin_code.';

-- 3. Helpers (private schema = not exposed over PostgREST)
CREATE OR REPLACE FUNCTION private.student_secret_digest(p_value text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_pepper text;
BEGIN
  SELECT decrypted_secret INTO v_pepper
  FROM vault.decrypted_secrets WHERE name = 'student_pin_pepper';
  IF v_pepper IS NULL THEN
    RAISE EXCEPTION 'student_pin_pepper missing from vault';   -- fail closed
  END IF;
  RETURN encode(extensions.hmac(coalesce(p_value, ''), v_pepper, 'sha256'), 'hex');
END;
$function$;

CREATE OR REPLACE FUNCTION private.student_pin_hash(p_pin text)
 RETURNS text
 LANGUAGE sql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT extensions.crypt(private.student_secret_digest(p_pin), extensions.gen_salt('bf', 8));
$function$;

-- NULL hash = student has no PIN = any PIN is accepted (same as the old
-- lookup_student_by_code; authenticate_student_by_code demanded a blank PIN,
-- which protected nothing).
CREATE OR REPLACE FUNCTION private.student_pin_matches(p_hash text, p_pin text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_hash IS NULL THEN true
    ELSE extensions.crypt(private.student_secret_digest(trim(coalesce(p_pin, ''))), p_hash) = p_hash
  END;
$function$;

REVOKE ALL ON FUNCTION private.student_secret_digest(text)         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.student_pin_hash(text)              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.student_pin_matches(text, text)     FROM PUBLIC, anon, authenticated;

-- 4. Trigger: pin_code -> pin_hash (phase-1 semantics: pin_hash mirrors pin_code)
CREATE OR REPLACE FUNCTION private.students_sync_pin_hash()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.pin_code IS DISTINCT FROM OLD.pin_code THEN
    IF NEW.pin_code IS NULL OR trim(NEW.pin_code) = '' THEN
      NEW.pin_code := NULL;
      NEW.pin_hash := NULL;
    ELSIF trim(NEW.pin_code) !~ '^[0-9]{4}$' THEN
      RAISE EXCEPTION 'PIN moet uit precies 4 cijfers bestaan' USING ERRCODE = '22023';
    ELSE
      NEW.pin_code := trim(NEW.pin_code);
      NEW.pin_hash := private.student_pin_hash(NEW.pin_code);
    END IF;
    NEW.pin_set_at := now();
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.students_sync_pin_hash() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_students_sync_pin_hash ON public.students;
CREATE TRIGGER trg_students_sync_pin_hash
  BEFORE INSERT OR UPDATE OF pin_code ON public.students
  FOR EACH ROW EXECUTE FUNCTION private.students_sync_pin_hash();
