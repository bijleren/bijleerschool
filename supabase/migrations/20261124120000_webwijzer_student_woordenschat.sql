-- WebWijzer: does this student have anything to practise on woordenschat.be?
--
-- The WebWijzer only shows webwijzer_assignments, so word lists linked on
-- woordenschat.be and tasks assigned there never appeared. Schools scanned the
-- QR card and saw an empty page. StudentWebWijzer calls this to decide whether
-- to show a "Woordenschat" tile that logs the student in on woordenschat.be
-- (student_login.php?next_hash=...).
--
-- Keyed on the access_hash like the other webwijzer_student_* functions.
-- Returns counts only, no list names or other data.

create or replace function public.webwijzer_student_woordenschat(p_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id uuid := public.webwijzer_student_id(p_hash);
begin
  if v_id is null then
    return null;
  end if;

  return jsonb_build_object(
    'lists', (
      select count(*)::int
      from public.student_lists sl
      join public.word_lists wl on wl.id = sl.list_id
      where sl.student_id = v_id
        and sl.is_active
        and coalesce(wl.is_active, true)
    ),
    'tasks', (
      select count(*)::int
      from public.ws_task_students ts
      join public.ws_tasks t on t.id = ts.task_id
      where ts.student_id = v_id
        and t.starts_at <= now()
        and t.deadline > now()
    )
  );
end;
$$;

revoke all on function public.webwijzer_student_woordenschat(text) from public;
grant execute on function public.webwijzer_student_woordenschat(text) to anon, authenticated;
