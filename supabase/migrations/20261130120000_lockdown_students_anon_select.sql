-- Close the anon enumeration hole on public.students (open since before 2026-06-29).
--
-- The policy "Anon can lookup student by access hash" had
--   USING (access_hash IS NOT NULL AND is_active = true)
-- which is a ROW FILTER, not a secret check: anyone with the publishable key
-- could GET /rest/v1/students?select=* and receive every active child's name,
-- date of birth, photo URL, access_hash and plaintext pin_code.
--
-- Anon student login now goes only through the SECURITY DEFINER RPCs
-- (authenticate_student_by_hash / _by_code, lookup_student_by_access_hash,
-- webwijzer_* — see 20261130115900_capture_student_login_rpcs.sql).
--
-- Nine OTHER anon policies subquery `students` and so silently relied on the
-- leaky policy (RLS on students also applies inside policy subqueries). Dropping
-- it alone would make them return nothing and break, among others, the public
-- WebWijzer (student_groups read) and the tafelvierkant kiosk insert. They are
-- rewritten here to call SECURITY DEFINER helpers with IDENTICAL semantics, so
-- this migration changes nothing except closing direct anon reads of students.
-- (Those nine policies are themselves broad — e.g. anon can read student_groups
--  rows of any active student — tightening them is a separate follow-up.)

BEGIN;

-- ── helpers ────────────────────────────────────────────────────────────────
-- Return only a boolean about one given id; no student data leaves the function.
CREATE OR REPLACE FUNCTION public.student_is_active(p_student_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = p_student_id AND s.is_active = true
  );
$$;

-- "kiosk student": active and has an access hash; optional strict school match.
CREATE OR REPLACE FUNCTION public.student_is_active_kiosk(p_student_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = p_student_id AND s.is_active = true AND s.access_hash IS NOT NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.student_is_active_kiosk_in_school(p_student_id uuid, p_school_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = p_student_id AND s.school_id = p_school_id
      AND s.is_active = true AND s.access_hash IS NOT NULL
  );
$$;

REVOKE ALL ON FUNCTION public.student_is_active(uuid)                      FROM PUBLIC;
REVOKE ALL ON FUNCTION public.student_is_active_kiosk(uuid)                FROM PUBLIC;
REVOKE ALL ON FUNCTION public.student_is_active_kiosk_in_school(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_is_active(uuid)                      TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_is_active_kiosk(uuid)                TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_is_active_kiosk_in_school(uuid, uuid) TO anon, authenticated;

-- ── rewrite the dependent anon policies (same meaning, no students subquery) ──
-- student_groups (public WebWijzer: checkActiveBoard, fetchStudentFiches, assignments)
DROP POLICY "Anon can read student_groups for active students" ON public.student_groups;
CREATE POLICY "Anon can read student_groups for active students" ON public.student_groups
  FOR SELECT TO anon USING (public.student_is_active(student_id));

-- zoeker (StudentZoekerModal)
DROP POLICY "Anon students can read own zoeker search requests" ON public.zoeker_search_requests;
CREATE POLICY "Anon students can read own zoeker search requests" ON public.zoeker_search_requests
  FOR SELECT TO anon USING (public.student_is_active(student_id));

DROP POLICY "Anon students can view own zoeker search history" ON public.zoeker_search_history;
CREATE POLICY "Anon students can view own zoeker search history" ON public.zoeker_search_history
  FOR SELECT TO anon USING (public.student_is_active(student_id));

DROP POLICY "Anon students can read own zoeker notifications" ON public.zoeker_notifications;
CREATE POLICY "Anon students can read own zoeker notifications" ON public.zoeker_notifications
  FOR SELECT TO anon USING (public.student_is_active(student_id));

-- tafelvierkant / tafeltest / deeltest kiosk sessions
DROP POLICY anon_kiosk_insert_tablesquare_sessions ON public.exercise_tablesquare_sessions;
CREATE POLICY anon_kiosk_insert_tablesquare_sessions ON public.exercise_tablesquare_sessions
  FOR INSERT TO anon WITH CHECK (public.student_is_active_kiosk_in_school(student_id, school_id));
DROP POLICY anon_kiosk_select_tablesquare_sessions ON public.exercise_tablesquare_sessions;
CREATE POLICY anon_kiosk_select_tablesquare_sessions ON public.exercise_tablesquare_sessions
  FOR SELECT TO anon USING (public.student_is_active_kiosk(student_id));

DROP POLICY anon_kiosk_insert_tafeltest_sessions ON public.tafeltest_sessions;
CREATE POLICY anon_kiosk_insert_tafeltest_sessions ON public.tafeltest_sessions
  FOR INSERT TO anon WITH CHECK (public.student_is_active_kiosk_in_school(student_id, school_id));
DROP POLICY anon_kiosk_select_tafeltest_sessions ON public.tafeltest_sessions;
CREATE POLICY anon_kiosk_select_tafeltest_sessions ON public.tafeltest_sessions
  FOR SELECT TO anon USING (public.student_is_active_kiosk(student_id));

DROP POLICY anon_kiosk_insert_deeltest_sessions ON public.deeltest_sessions;
CREATE POLICY anon_kiosk_insert_deeltest_sessions ON public.deeltest_sessions
  FOR INSERT TO anon WITH CHECK (public.student_is_active_kiosk_in_school(student_id, school_id));
DROP POLICY anon_kiosk_select_deeltest_sessions ON public.deeltest_sessions;
CREATE POLICY anon_kiosk_select_deeltest_sessions ON public.deeltest_sessions
  FOR SELECT TO anon USING (public.student_is_active_kiosk(student_id));

-- ── THE FIX ────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Anon can lookup student by access hash" ON public.students;

-- Dead policy: compares students.school_id = students.id (same row) → never true.
DROP POLICY IF EXISTS anon_read_school_if_has_kiosk_students ON public.schools;

COMMIT;
