-- Capture of the LIVE student-login RPCs as of 2026-11-30 (project xtvmshymjewtfrtydtmc).
--
-- Why this file exists: 20260511*_convert_*_to_security_invoker.sql in this folder
-- redefine lookup_student_by_access_hash as SECURITY INVOKER. Replaying those on a
-- fresh database would leave anon unable to log in once the anon SELECT policy on
-- students is gone (20261130120000_lockdown_students_anon_select.sql). Production
-- was changed later by hand (June 2026 audit) — this records what is actually live.
--
-- All four are SECURITY DEFINER with a pinned search_path and only return a row
-- for an exact secret (hash, or code + pin). They never return pin_code.
-- Re-applying is a no-op on production.

-- QR / card login (web WebWijzer, woordenschat.be next_hash)
CREATE OR REPLACE FUNCTION public.authenticate_student_by_hash(p_hash text)
 RETURNS TABLE(id uuid, first_name text, last_name text, color text, symbol_url text, profile_picture_url text, access_hash text, school_id uuid, settings jsonb, access_status smallint)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT s.id, s.first_name, s.last_name, s.color, s.symbol_url,
         s.profile_picture_url, s.access_hash, s.school_id, s.settings,
         s.access_status
  FROM public.students s
  WHERE s.access_hash = trim(p_hash)
    AND s.access_hash IS NOT NULL
    AND s.access_hash <> ''
    AND s.is_active = true
  LIMIT 1;
$function$;

-- QR / kiosk lookup (iOS apps); also returns premium_school
DROP FUNCTION IF EXISTS public.lookup_student_by_access_hash(text);
CREATE FUNCTION public.lookup_student_by_access_hash(p_hash text)
 RETURNS TABLE(id uuid, first_name text, last_name text, color text, symbol_url text, profile_picture_url text, access_hash text, school_id uuid, premium_school integer, settings jsonb, access_status smallint)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT s.id, s.first_name, s.last_name, s.color, s.symbol_url,
           s.profile_picture_url, s.access_hash, s.school_id,
           coalesce(sch.premium_school, 0) AS premium_school,
           s.settings, s.access_status
    FROM students s
    LEFT JOIN schools sch ON sch.id = s.school_id
    WHERE s.access_hash = p_hash
      AND s.is_active = true;
$function$;

-- Code + PIN login (web WebWijzer, woordenschat.be student_login.php, iOS)
CREATE OR REPLACE FUNCTION public.authenticate_student_by_code(p_code text, p_pin text DEFAULT ''::text)
 RETURNS TABLE(id uuid, first_name text, last_name text, color text, symbol_url text, profile_picture_url text, access_hash text, school_id uuid, settings jsonb, access_status smallint)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT s.id, s.first_name, s.last_name, s.color, s.symbol_url,
         s.profile_picture_url, s.access_hash, s.school_id, s.settings,
         s.access_status
  FROM public.students s
  WHERE s.student_code = p_code
    AND s.is_active = true
    AND coalesce(s.pin_code, '') = coalesce(p_pin, '')
  LIMIT 1;
$function$;

-- Used by the web form only to tell "wrong pin" from "unknown code" after a failed login.
CREATE OR REPLACE FUNCTION public.lookup_student_by_code(p_code text, p_pin text)
 RETURNS TABLE(status text, id uuid, first_name text, last_name text, color text, profile_picture_url text, school_id uuid, school_name text, organization_type text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
v_student_id            uuid;
v_student_first_name    text;
v_student_last_name     text;
v_student_color         text;
v_student_pic           text;
v_student_school_id     uuid;
v_student_pin_code      text;
v_student_is_active     boolean;
v_school_name           text;
v_school_org_type       text;
BEGIN
SELECT
s.id, s.first_name, s.last_name, s.color, s.profile_picture_url,
s.school_id, s.pin_code, s.is_active
INTO
v_student_id, v_student_first_name, v_student_last_name, v_student_color,
v_student_pic, v_student_school_id, v_student_pin_code, v_student_is_active
FROM students s
WHERE s.student_code = upper(p_code)
AND s.is_active = true
LIMIT 1;

IF NOT FOUND THEN
RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text, NULL::text;
RETURN;
END IF;

IF v_student_pin_code IS NOT NULL AND v_student_pin_code IS DISTINCT FROM p_pin THEN
RETURN QUERY SELECT 'wrong_pin'::text, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text, NULL::text;
RETURN;
END IF;

SELECT sc.name::text, sc.organization_type::text
INTO v_school_name, v_school_org_type
FROM schools sc
WHERE sc.id = v_student_school_id;

RETURN QUERY SELECT
'ok'::text,
v_student_id,
v_student_first_name,
v_student_last_name,
v_student_color,
v_student_pic,
v_student_school_id,
v_school_name,
v_school_org_type;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.authenticate_student_by_hash(text)       TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_student_by_access_hash(text)      TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authenticate_student_by_code(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_student_by_code(text, text)       TO anon, authenticated;
