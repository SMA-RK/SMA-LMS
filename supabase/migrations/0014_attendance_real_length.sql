-- SMALearn: attendance follows the real class, and classes can be any length from 5 minutes.
-- 1. "Present" is now worked out from how long the class really ran in Zoom (first person in
--    to last person out), never more than the scheduled length. Ending early shortens it;
--    running over doesn't ask students for more. Without Zoom times, the scheduled length is used.
-- 2. A class may be 5 to 300 minutes (was 15 to 300), and one class can have its own length.

drop function if exists public.apply_attendance(uuid, jsonb, jsonb, text);
create function public.apply_attendance(p_session_id uuid, p_rows jsonb, p_unmatched jsonb, p_instance text, p_class_min int default null) returns int
language plpgsql security definer set search_path = '' as $$
declare s public.sessions; v_base int; v_need int; n int;
begin
  select * into s from public.sessions where id = p_session_id;
  if s.id is null then raise exception 'No such session'; end if;
  v_base := case when p_class_min > 0 then least(p_class_min, s.duration_min) else s.duration_min end;
  v_need := greatest(1, ceil(v_base * (select attendance_min_pct from public.app_settings where id = 1) / 100.0));
  insert into public.attendance (session_id, student_id, status, minutes, first_join, source, updated_at)
  select p_session_id, e.student_id,
    case when coalesce((r->>'minutes')::int, 0) >= v_need then 'present' else 'absent' end::public.attendance_status,
    coalesce((r->>'minutes')::int, 0), (r->>'first_join')::timestamptz, 'zoom', now()
  from public.enrollments e
  left join lateral (select x from jsonb_array_elements(coalesce(p_rows, '[]')) x where (x->>'student_id')::uuid = e.student_id limit 1) j(r) on true
  where e.course_id = s.course_id and e.status = 'approved'
  on conflict (session_id, student_id) do update set
    minutes = excluded.minutes, first_join = excluded.first_join, updated_at = now(),
    status = case when public.attendance.source = 'manual' then public.attendance.status else excluded.status end,
    source = case when public.attendance.source = 'manual' then 'manual' else 'zoom' end;
  get diagnostics n = row_count;
  update public.sessions set attendance_synced_at = now(), zoom_instance = p_instance, zoom_unmatched = coalesce(p_unmatched, '[]') where id = p_session_id;
  return n;
end $$;
revoke execute on function public.apply_attendance(uuid, jsonb, jsonb, text, int) from public, anon, authenticated;
grant execute on function public.apply_attendance(uuid, jsonb, jsonb, text, int) to service_role;

create or replace function public.set_course_schedule(p_course_id uuid, p_days smallint[], p_time time, p_duration_min int, p_schedule_text text) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform private.need(public.teaches(p_course_id));
  perform private.need((select status from public.courses where id = p_course_id) <> 'closed', 'This course is closed.');
  perform private.need(coalesce(array_length(p_days, 1), 0) > 0 and p_days <@ array[1,2,3,4,5,6,7]::smallint[], 'Pick at least one day', 'days');
  perform private.need(p_time is not null, 'Pick a start time', 'time');
  perform private.need(p_duration_min between 5 and 300, 'Enter 5 to 300 minutes', 'duration');
  update public.courses set meet_days = (select array_agg(distinct x order by x) from unnest(p_days) x), meet_time = p_time,
    meet_duration_min = p_duration_min, schedule_text = left(trim(p_schedule_text), 120)
  where id = p_course_id;
  select count(*) into n from public.sessions where course_id = p_course_id and from_schedule and starts_at > now();
  return n;
end $$;

create or replace function public.upsert_session(p_course_id uuid, p_starts_at timestamptz, p_topic text, p_id uuid default null, p_duration_min int default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.need(public.teaches(p_course_id));
  perform private.need(length(trim(p_topic)) > 0, 'Give the session a topic', 'topic');
  perform private.need(p_duration_min is null or p_duration_min between 5 and 300, 'Enter 5 to 300 minutes', 'duration');
  if p_id is not null then
    update public.sessions set from_schedule = from_schedule and starts_at = p_starts_at,
      starts_at = p_starts_at, topic = trim(p_topic), duration_min = coalesce(p_duration_min, duration_min), updated_at = now()
    where id = p_id and course_id = p_course_id returning id into v_id;
    perform private.need(v_id is not null);
    return v_id;
  end if;
  insert into public.sessions (course_id, starts_at, topic, duration_min) values (p_course_id, p_starts_at, trim(p_topic), coalesce(p_duration_min, 90)) returning id into v_id;
  return v_id;
end $$;
