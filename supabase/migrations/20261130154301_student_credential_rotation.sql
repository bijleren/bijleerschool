-- APPLIED to production 2026-11-30 (Lucas's OK, relayed by the lockdown session). See proposed/2026-12-student-credentials/PLAN.md.
-- D. Opt-in credential rotation ("Nieuwe kaart") + coach PIN management.
--
-- No global rotation. A coach picks students (one child, a group, or the whole
-- school) and gets new credentials for exactly those, then reprints their cards.
-- Rotating = new access_hash (QR) + new student_code (typed code), and
-- optionally a new or removed PIN. Old QR cards and remembered app logins for
-- those children stop working at once; there is no grace period, because a grace
-- period would keep the leaked secret valid.
--
-- Everything is SECURITY INVOKER: the existing coach RLS on students
-- ("coach updates school students") decides which rows a coach may touch, so
-- these functions cannot reach other schools' children.

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS credentials_rotated_at timestamptz;
COMMENT ON COLUMN public.students.credentials_rotated_at IS
  'Last "Nieuwe kaart" rotation. NULL or < 2026-11-30 = card printed while hashes/PINs were publicly readable.';

-- 1. Crypto-random login code: 6 chars from a 32-char alphabet without 0/O/1/I
--    (32^6 = 1.07 billion vs 16.7 million for today's 6 hex chars from md5(random())).
--    Fits every client's maxLength=8 code field.
-- SECURITY DEFINER so the uniqueness check sees every school's codes (an invoker
-- coach only sees their own school under RLS; the unique index would then throw).
CREATE OR REPLACE FUNCTION public.generate_student_login_code()
 RETURNS text
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_alpha constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_code  text;
BEGIN
  LOOP
    v_bytes := extensions.gen_random_bytes(6);
    v_code := '';
    FOR i IN 0..5 LOOP
      v_code := v_code || substr(v_alpha, (get_byte(v_bytes, i) % 32) + 1, 1);   -- 256 % 32 = 0: no bias
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.students WHERE student_code = v_code);
  END LOOP;
  RETURN v_code;
END;
$function$;
REVOKE ALL ON FUNCTION public.generate_student_login_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_student_login_code() TO authenticated;

-- New students get the stronger code too.
CREATE OR REPLACE FUNCTION public.auto_generate_student_code()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.color IS NULL OR NEW.color = '' THEN
    NEW.color := '#3B82F6';
  END IF;
  IF NEW.access_hash IS NULL OR NEW.access_hash = '' THEN
    NEW.access_hash := public.generate_access_hash();
  END IF;
  IF NEW.student_code IS NULL OR NEW.student_code = '' THEN
    NEW.student_code := public.generate_student_login_code();
  END IF;
  RETURN NEW;
END;
$function$;

-- 2. Random 4-digit PIN (crypto RNG; 2^32 % 10000 bias is < 1e-6)
CREATE OR REPLACE FUNCTION public.generate_student_pin()
 RETURNS text
 LANGUAGE sql
 VOLATILE
 SET search_path TO ''
AS $function$
  SELECT lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint & 4294967295) % 10000)::text, 4, '0');
$function$;
REVOKE ALL ON FUNCTION public.generate_student_pin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_student_pin() TO authenticated;

-- 3. Rotate selected students.
--    p_pin_mode: 'keep'   = PIN unchanged
--                'renew'  = children who HAVE a PIN get a new random one (returned once)
--                'all'    = every selected child gets a new random PIN (returned once)
--                'remove' = PINs removed
--    Returns one row per rotated child. new_pin is the only time a PIN is ever shown.
CREATE OR REPLACE FUNCTION public.rotate_student_credentials(p_student_ids uuid[], p_pin_mode text DEFAULT 'keep')
 RETURNS TABLE(id uuid, first_name text, last_name text, student_code text, access_hash text, has_pin boolean, new_pin text)
 LANGUAGE plpgsql
 VOLATILE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  r      record;
  v_pin  text;
BEGIN
  IF p_pin_mode NOT IN ('keep', 'renew', 'all', 'remove') THEN
    RAISE EXCEPTION 'p_pin_mode must be keep|renew|all|remove' USING ERRCODE = '22023';
  END IF;
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT s.id, s.has_pin FROM public.students s
    WHERE s.id = ANY(p_student_ids) AND s.is_active = true
    FOR UPDATE
  LOOP
    v_pin := CASE
      WHEN p_pin_mode = 'all'                    THEN public.generate_student_pin()
      WHEN p_pin_mode = 'renew' AND r.has_pin    THEN public.generate_student_pin()
      WHEN p_pin_mode = 'remove'                 THEN ''
      ELSE NULL END;                                  -- NULL = keep (phase 2) / unchanged

    UPDATE public.students s SET
      access_hash            = public.generate_access_hash(),
      student_code           = public.generate_student_login_code(),
      pin_code               = CASE WHEN v_pin IS NULL THEN s.pin_code ELSE v_pin END,
      credentials_rotated_at = now()
    WHERE s.id = r.id;

    RETURN QUERY
      SELECT s.id, s.first_name, s.last_name, s.student_code, s.access_hash, s.has_pin,
             nullif(v_pin, '')
      FROM public.students s WHERE s.id = r.id;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.rotate_student_credentials(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rotate_student_credentials(uuid[], text) TO authenticated;

-- 4. Set / generate / remove one PIN. p_pin: '1234' = set, 'random' = generate
--    (returned once), NULL or '' = remove.
CREATE OR REPLACE FUNCTION public.set_student_pin(p_student_id uuid, p_pin text)
 RETURNS TABLE(id uuid, has_pin boolean, new_pin text)
 LANGUAGE plpgsql
 VOLATILE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_pin text := CASE WHEN p_pin = 'random' THEN public.generate_student_pin() ELSE coalesce(trim(p_pin), '') END;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  UPDATE public.students s SET pin_code = v_pin WHERE s.id = p_student_id AND s.is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'leerling niet gevonden of geen toegang' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT s.id, s.has_pin, CASE WHEN p_pin = 'random' THEN v_pin END
               FROM public.students s WHERE s.id = p_student_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_student_pin(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_student_pin(uuid, text) TO authenticated;
