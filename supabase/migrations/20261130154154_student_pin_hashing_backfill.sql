-- APPLIED to production 2026-11-30 (Lucas's OK, relayed by the lockdown session). See proposed/2026-12-student-credentials/PLAN.md.
-- 5. Backfill (357 rows x ~18 ms bcrypt = ~7 s). Run this as a SEPARATE statement/
--    migration after steps 1-4 commit: in one transaction the ALTER TABLE lock would
--    block every students read for those 7 s. Direct assignment, so updated_at moves once.
UPDATE public.students
SET pin_hash   = private.student_pin_hash(trim(pin_code)),
    pin_set_at = now()
WHERE coalesce(trim(pin_code), '') <> '' AND pin_hash IS NULL;
