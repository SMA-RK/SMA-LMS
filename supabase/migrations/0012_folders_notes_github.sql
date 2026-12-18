-- SMELearn: folders in course content, students' own notes, and assignments
-- handed in as a GitHub link.
--
-- 1. course_files.folder: the folder a file sits in, as a relative path
--    ("Week 1/Slides"), so an instructor can upload a whole folder and keep its
--    structure. add_course_file takes it; remove_course_folder removes a folder
--    and everything under it and returns the stored files to delete.
-- 2. student_notes: files a student uploads to a course for themselves. Only
--    that student can read them (no staff access), in a private "notes" bucket
--    under notes/<student>/<course>/. Deleting an account removes them too.
-- 3. assignments.submit_via ('files' or 'github') and submissions.repo_url. A
--    GitHub assignment (a capstone, say) takes a repository link instead of
--    files, so the student keeps pushing to it. submit_link records it with
--    the same rules as an upload (enrolled, open course, late policy, no change
--    after the due date).

-- ---------------------------------------------------------------- 1. folders
alter table public.course_files add column folder text not null default ''
  check (length(folder) <= 300 and folder !~ '(^|/)\.{1,2}(/|$)' and folder !~ '(^/|/$|//|\\)');
comment on column public.course_files.folder is 'Relative folder path inside the course content, e.g. Week 1/Slides. Empty for the top level.';

drop function public.add_course_file(uuid, public.file_kind, text, text, text, bigint);
create function public.add_course_file(p_course_id uuid, p_kind public.file_kind, p_title text, p_url text default null,
  p_storage_path text default null, p_size_bytes bigint default null, p_folder text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_folder text := trim(both '/' from coalesce(p_folder, ''));
begin
  perform private.need(public.teaches(p_course_id));
  if p_kind = 'recording' then perform private.need(p_url ~ '^https://', 'Paste a Google Drive or YouTube link', 'url'); end if;
  if p_kind = 'note' then perform private.need(p_storage_path like p_course_id::text || '/%'); end if;
  perform private.need(length(v_folder) <= 300 and v_folder !~ '(^|/)\.{1,2}(/|$)' and v_folder !~ '(//|\\)', 'That folder name can’t be used.');
  insert into public.course_files (course_id, kind, title, url, storage_path, size_bytes, uploaded_by, folder)
  values (p_course_id, p_kind, p_title, p_url, p_storage_path, p_size_bytes, auth.uid(), v_folder) returning id into v_id;
  return v_id;
end $$;

-- Removes a folder and every file under it. Returns the stored files to delete.
create function public.remove_course_folder(p_course_id uuid, p_folder text) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v_paths text[];
begin
  perform private.need(public.teaches(p_course_id));
  perform private.need(length(coalesce(p_folder, '')) > 0, 'Pick a folder.');
  with gone as (
    delete from public.course_files where course_id = p_course_id and (folder = p_folder or left(folder, length(p_folder) + 1) = p_folder || '/')
    returning storage_path)
  select coalesce(array_agg(storage_path) filter (where storage_path is not null), '{}') into v_paths from gone;
  return v_paths;
end $$;

-- ---------------------------------------------------------------- 2. students' own notes
create table public.student_notes (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses on delete cascade,
  student_id uuid not null references public.profiles on delete cascade,
  title text not null,
  storage_path text not null unique,
  size_bytes bigint not null,
  created_at timestamptz not null default now()
);
create index on public.student_notes (student_id, course_id);
alter table public.student_notes enable row level security;
create policy "student_notes: own" on public.student_notes for select to authenticated using (public.is_active() and student_id = auth.uid());
revoke all on public.student_notes from anon, authenticated;
grant select on public.student_notes to authenticated;
grant all on public.student_notes to service_role;

insert into storage.buckets (id, name, public, file_size_limit) values ('notes', 'notes', false, 52428800) on conflict (id) do nothing;
-- notes/<student>/<course>/<random>-<name>
create policy "notes: student uploads to own course folder" on storage.objects for insert to authenticated with check (
  bucket_id = 'notes' and (storage.foldername(name))[1] = auth.uid()::text and public.enrolled(((storage.foldername(name))[2])::uuid));
create policy "notes: student reads own" on storage.objects for select to authenticated using (
  bucket_id = 'notes' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "notes: student removes own" on storage.objects for delete to authenticated using (
  bucket_id = 'notes' and (storage.foldername(name))[1] = auth.uid()::text);

create function public.add_student_note(p_course_id uuid, p_title text, p_storage_path text, p_size_bytes bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_ext text := lower(regexp_replace(p_title, '^.*\.', ''));
begin
  perform private.need(public.enrolled(p_course_id), 'You’re not enrolled in this course.');
  perform private.need((select status from public.courses where id = p_course_id) <> 'closed', 'This course is closed.');
  perform private.need(p_storage_path like auth.uid()::text || '/' || p_course_id::text || '/%');
  perform private.need(length(trim(p_title)) > 0 and p_size_bytes > 0, 'That file is empty.');
  perform private.need(p_size_bytes <= 52428800, p_title || ' is over 50 MB');
  perform private.need(v_ext <> all (array['exe','msi','bat','cmd','com','scr','dll','app','dmg','pkg','apk','jar','vbs','ps1']), p_title || ': programs can’t be uploaded');
  insert into public.student_notes (course_id, student_id, title, storage_path, size_bytes)
  values (p_course_id, auth.uid(), trim(p_title), p_storage_path, p_size_bytes) returning id into v_id;
  return v_id;
end $$;

-- Returns the stored file to delete.
create function public.remove_student_note(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_path text;
begin
  perform private.need(public.is_active());
  delete from public.student_notes where id = p_id and student_id = auth.uid() returning storage_path into v_path;
  perform private.need(v_path is not null, 'That note is already gone.');
  return v_path;
end $$;

-- Deleting an account also returns the person's notes, under note_paths.
create or replace function public.begin_delete_user(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.profiles; v_email text; v_self boolean := p_user_id = auth.uid(); v_courses int; v_paths text[]; v_notes text[];
begin
  perform private.need(public.is_active() and (v_self or public.is_admin()));
  select * into p from public.profiles where id = p_user_id;
  perform private.need(p.id is not null, 'That account is already gone.');
  if p.role = 'admin' then
    perform private.need((select count(*) from public.profiles where role = 'admin' and status = 'active' and id <> p.id) > 0,
      'This is the only admin. Make someone else an admin first.');
  end if;
  select count(*) into v_courses from public.courses where instructor_id = p.id;
  perform private.need(v_courses = 0, case when v_self
    then 'You teach ' || v_courses || ' course' || case when v_courses > 1 then 's' else '' end || '. Ask your admin to delete or hand them over first.'
    else p.full_name || ' teaches ' || v_courses || ' course' || case when v_courses > 1 then 's' else '' end || '. Deactivate them instead, or remove those courses first.' end);
  select email into v_email from private.contacts where user_id = p.id;
  select coalesce(array_agg(f.storage_path), '{}') into v_paths
    from public.submission_files f join public.submissions s on s.id = f.submission_id where s.student_id = p.id;
  select coalesce(array_agg(storage_path), '{}') into v_notes from public.student_notes where student_id = p.id;
  delete from public.staff_invites where lower(email) = lower(v_email);
  perform private.audit('roles', 'users.delete',
    case when v_self then p.full_name || ' deleted their account' else private.name_of(auth.uid()) || ' deleted ' || p.full_name || '’s account' end,
    initcap(p.role::text));
  return jsonb_build_object('paths', to_jsonb(v_paths), 'note_paths', to_jsonb(v_notes), 'name', p.full_name);
end $$;

-- ---------------------------------------------------------------- 3. GitHub link assignments
alter table public.assignments add column submit_via text not null default 'files' check (submit_via in ('files', 'github'));
comment on column public.assignments.submit_via is 'files: students upload files. github: students hand in a GitHub repository link and keep pushing to it.';
alter table public.submissions add column repo_url text check (repo_url is null or repo_url ~ '^https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$');

create function public.submit_link(p_assignment_id uuid, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.assignments; v_url text := regexp_replace(regexp_replace(trim(coalesce(p_url, '')), '/+$', ''), '\.git$', '');
begin
  select * into a from public.assignments where id = p_assignment_id;
  perform private.need(a.published_at is not null and public.enrolled(a.course_id), 'You’re not enrolled in this course.');
  perform private.need(a.submit_via = 'github', 'This assignment takes files, not a link.');
  perform private.need((select status from public.courses where id = a.course_id) <> 'closed', 'This course is closed.');
  perform private.need(not (now() > a.due_at and a.late_policy = 'block'), 'Submissions are closed for this assignment.');
  perform private.need(not (now() > a.due_at and exists (
    select 1 from public.submissions x where x.assignment_id = a.id and x.student_id = auth.uid() and x.current_version > 0)),
    'The due date has passed, so your link can’t be changed.');
  perform private.need(v_url ~ '^https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$', 'Paste your repository’s link, like https://github.com/you/project', 'url');
  insert into public.submissions (assignment_id, student_id, current_version, submitted_at, is_late, status, repo_url)
  values (a.id, auth.uid(), 1, now(), now() > a.due_at, 'submitted', v_url)
  on conflict (assignment_id, student_id) do update set current_version = greatest(public.submissions.current_version, 1),
    submitted_at = now(), is_late = now() > a.due_at, status = 'submitted', repo_url = v_url;
  delete from public.grades where submission_id = (select id from public.submissions where assignment_id = a.id and student_id = auth.uid()) and status = 'draft';
end $$;

-- begin_submission (from 0011) refuses files on a GitHub assignment.
create or replace function public.begin_submission(p_assignment_id uuid, p_files jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a public.assignments; s public.submissions; v_version int; v_max bigint; f jsonb; v_ext text; v_id uuid; v_path text; v_out jsonb := '[]';
begin
  select * into a from public.assignments where id = p_assignment_id;
  perform private.need(a.published_at is not null and public.enrolled(a.course_id), 'You’re not enrolled in this course.');
  perform private.need(a.submit_via = 'files', 'This assignment takes a GitHub link, not files.');
  perform private.need((select status from public.courses where id = a.course_id) <> 'closed', 'This course is closed.');
  perform private.need(not (now() > a.due_at and a.late_policy = 'block'), 'Submissions are closed for this assignment.');
  perform private.need(not (now() > a.due_at and exists (
    select 1 from public.submissions x where x.assignment_id = a.id and x.student_id = auth.uid() and x.current_version > 0)),
    'The due date has passed, so your submission can’t be changed.');
  perform private.need(jsonb_array_length(p_files) between 1 and 10, 'Add between 1 and 10 files.');
  select coalesce(a.max_upload_mb, max_upload_mb)::bigint * 1048576 into v_max from public.app_settings where id = 1;
  for f in select * from jsonb_array_elements(p_files) loop
    v_ext := lower(regexp_replace(f->>'name', '^.*\.', ''));
    perform private.need(cardinality(a.allowed_types) = 0 or v_ext = any(a.allowed_types),
      (f->>'name') || ': this assignment takes ' || array_to_string(array(select '.' || t from unnest(a.allowed_types) t), ', '));
    perform private.need(v_ext <> all (array['exe','msi','bat','cmd','com','scr','dll','app','dmg','pkg','apk','jar','vbs','ps1']), (f->>'name') || ': programs can’t be uploaded');
    perform private.need((f->>'size')::bigint > 0, (f->>'name') || ' is empty');
    perform private.need((f->>'size')::bigint <= v_max, (f->>'name') || ' is over ' || (v_max / 1048576) || ' MB');
  end loop;
  insert into public.submissions (assignment_id, student_id) values (a.id, auth.uid()) on conflict (assignment_id, student_id) do nothing;
  select * into s from public.submissions where assignment_id = a.id and student_id = auth.uid() for update;
  select greatest(s.current_version, coalesce(max(version), 0)) + 1 into v_version from public.submission_files where submission_id = s.id;
  for f in select * from jsonb_array_elements(p_files) loop
    v_id := gen_random_uuid();
    v_path := a.course_id || '/' || a.id || '/' || auth.uid() || '/v' || v_version || '/' || v_id || '-' || right(regexp_replace(f->>'name', '[^\w.\-]+', '_', 'g'), 120);
    insert into public.submission_files (id, submission_id, version, storage_path, file_name, file_type, size_bytes)
    values (v_id, s.id, v_version, v_path, f->>'name', lower(regexp_replace(f->>'name', '^.*\.', '')), (f->>'size')::bigint);
    v_out := v_out || jsonb_build_object('id', v_id, 'storage_path', v_path, 'name', f->>'name');
  end loop;
  return jsonb_build_object('submission_id', s.id, 'version', v_version, 'files', v_out);
end $$;

-- upsert_assignment gains submit_via. The old signature is dropped so there is one function by this name.
drop function public.upsert_assignment(uuid, text, text, timestamptz, text[], public.late_policy, uuid[], jsonb, boolean, uuid, int);
create function public.upsert_assignment(p_course_id uuid, p_title text, p_instructions text, p_due_at timestamptz, p_allowed_types text[],
  p_late_policy public.late_policy, p_graders uuid[], p_rubric jsonb, p_publish boolean, p_id uuid default null, p_max_upload_mb int default null,
  p_submit_via text default 'files') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_points numeric; r record; i int := 0; v_same boolean := false;
begin
  perform private.need(public.teaches(p_course_id));
  perform private.need(length(trim(p_title)) > 0, 'Give it a title', 'title');
  perform private.need(p_due_at is not null, 'Pick a due date', 'due');
  perform private.need(p_max_upload_mb is null or p_max_upload_mb in (10, 20, 50), 'Pick 10, 20 or 50 MB', 'max_mb');
  perform private.need(p_submit_via in ('files', 'github'), 'Pick how students hand it in', 'submit_via');
  perform private.need(jsonb_array_length(p_rubric) > 0 and not exists (
    select 1 from jsonb_array_elements(p_rubric) e where length(trim(e->>'label')) = 0 or (e->>'max_points')::numeric <= 0),
    'Each rubric line needs a name and points', 'rubric');
  perform private.need(not exists (
    select 1 from unnest(coalesce(p_graders, '{}')) gid
    where not exists (select 1 from public.course_graders where course_id = p_course_id and grader_id = gid) or not private.is_staff_grader(gid)),
    'Pick graders who are on this course.');
  select sum((e->>'max_points')::numeric) into v_points from jsonb_array_elements(p_rubric) e;
  if p_id is not null then
    perform private.need((select status from public.courses where id = p_course_id) <> 'closed', 'This course is closed.');
    perform 1 from public.assignments where id = p_id and course_id = p_course_id for update;
    perform private.need(found);
    perform private.need(p_submit_via = (select submit_via from public.assignments where id = p_id)
      or not exists (select 1 from public.submissions where assignment_id = p_id and current_version > 0),
      'Students have already handed it in, so how they hand it in can’t change.', 'submit_via');
    v_same := (select array_agg(trim(e->>'label') || '|' || (e->>'max_points')::numeric::float8 order by o) from jsonb_array_elements(p_rubric) with ordinality x(e, o))
      is not distinct from (select array_agg(label || '|' || max_points::float8 order by position) from public.rubric_criteria where assignment_id = p_id);
    perform private.need(v_same or not exists (
      select 1 from public.grades g join public.submissions s on s.id = g.submission_id where s.assignment_id = p_id),
      'The rubric can’t change once work has been graded.', 'rubric');
    update public.assignments set title = trim(p_title), instructions = p_instructions, due_at = p_due_at, points = v_points, allowed_types = p_allowed_types,
      late_policy = p_late_policy, max_upload_mb = p_max_upload_mb, submit_via = p_submit_via,
      published_at = coalesce(published_at, case when p_publish then now() end)
    where id = p_id returning id into v_id;
    perform private.due_changed(v_id, p_due_at);
    if not v_same then delete from public.rubric_criteria where assignment_id = v_id; end if;
  else
    insert into public.assignments (course_id, title, instructions, due_at, points, allowed_types, late_policy, max_upload_mb, submit_via, published_at)
    values (p_course_id, trim(p_title), p_instructions, p_due_at, v_points, p_allowed_types, p_late_policy, p_max_upload_mb, p_submit_via, case when p_publish then now() end)
    returning id into v_id;
  end if;
  if not v_same then
    for r in select e from jsonb_array_elements(p_rubric) e loop
      insert into public.rubric_criteria (assignment_id, label, max_points, position) values (v_id, trim(r.e->>'label'), (r.e->>'max_points')::numeric, i);
      i := i + 1;
    end loop;
  end if;
  delete from public.assignment_graders where assignment_id = v_id;
  insert into public.assignment_graders select v_id, gid from unnest(coalesce(p_graders, '{}')) gid;
  if p_id is not null then
    perform private.audit('courses', 'assignments.update', private.name_of(auth.uid()) || ' edited ' || trim(p_title), (select name from public.courses where id = p_course_id));
  elsif p_publish then
    perform private.audit('courses', 'assignments.publish', private.name_of(auth.uid()) || ' published ' || trim(p_title), (select name from public.courses where id = p_course_id));
    perform private.queue_email(e.student_id, null, 'assignment-published', jsonb_build_object('title', trim(p_title), 'assignment_id', v_id, 'due_at', p_due_at),
      'assignment:' || v_id || ':' || e.student_id)
    from public.enrollments e where e.course_id = p_course_id and e.status = 'approved';
  end if;
  return v_id;
end $$;

revoke execute on function public.add_course_file(uuid, public.file_kind, text, text, text, bigint, text), public.remove_course_folder(uuid, text),
  public.add_student_note(uuid, text, text, bigint), public.remove_student_note(uuid), public.submit_link(uuid, text), public.begin_submission(uuid, jsonb),
  public.upsert_assignment(uuid, text, text, timestamptz, text[], public.late_policy, uuid[], jsonb, boolean, uuid, int, text) from public, anon;
grant execute on function public.add_course_file(uuid, public.file_kind, text, text, text, bigint, text), public.remove_course_folder(uuid, text),
  public.add_student_note(uuid, text, text, bigint), public.remove_student_note(uuid), public.submit_link(uuid, text), public.begin_submission(uuid, jsonb),
  public.upsert_assignment(uuid, text, text, timestamptz, text[], public.late_policy, uuid[], jsonb, boolean, uuid, int, text) to authenticated;
