-- APPLIED to production 2026-11-30 after all coach screens were live (Lucas's OK in chat). Irreversible: plaintext PINs wiped.
-- C. Wipe the plaintext. After this, pin_code is a write-only "inbox": a writer may
--    still set it to a 4-digit PIN (the trigger hashes it and stores NULL), so the
--    PHP / React forms that write pin_code keep working unchanged.
--
-- Semantics change vs phase 1 (because pin_code is now always NULL at rest):
--   pin_code = NULL  -> no change (StudentDetail sends `editPinCode || null` on every save)
--   pin_code = ''    -> remove the PIN
--   pin_code = '1234'-> set that PIN
--   Preferred for new code: public.set_student_pin(student_id, pin) from D_*.sql.

CREATE OR REPLACE FUNCTION private.students_sync_pin_hash()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.pin_code IS NULL THEN
    IF TG_OP = 'INSERT' THEN NEW.pin_hash := NULL; END IF;   -- no PIN on a new student
    RETURN NEW;                                                -- UPDATE: leave pin_hash alone
  END IF;

  IF trim(NEW.pin_code) = '' THEN
    NEW.pin_hash := NULL;
  ELSIF trim(NEW.pin_code) !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'PIN moet uit precies 4 cijfers bestaan' USING ERRCODE = '22023';
  ELSE
    NEW.pin_hash := private.student_pin_hash(trim(NEW.pin_code));
  END IF;
  NEW.pin_code   := NULL;
  NEW.pin_set_at := now();
  RETURN NEW;
END;
$function$;

-- Trigger must now fire on every INSERT/UPDATE that mentions pin_code (unchanged
-- definition from A: BEFORE INSERT OR UPDATE OF pin_code).

-- Destroy the leaked plaintext. Irreversible by design.
UPDATE public.students SET pin_code = NULL WHERE pin_code IS NOT NULL AND pin_hash IS NOT NULL;

ALTER TABLE public.students
  ADD CONSTRAINT students_pin_code_never_stored CHECK (pin_code IS NULL) NOT VALID;
ALTER TABLE public.students VALIDATE CONSTRAINT students_pin_code_never_stored;

COMMENT ON COLUMN public.students.pin_code IS
  'WRITE-ONLY. Setting it hashes into pin_hash and stores NULL. Never readable. Use has_pin / set_student_pin().';
