-- SMALearn: students hand in a whole folder.
-- A file's name may now carry the folder it sits in ("src/model.py"), and up to 50
-- files go in one submission (was 10). Names that climb out of the folder ("..") are refused.
-- Notes need no change: a note's title carries its folder the same way.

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
  perform private.need(jsonb_array_length(p_files) between 1 and 50, 'Add between 1 and 50 files.');
  select coalesce(a.max_upload_mb, max_upload_mb)::bigint * 1048576 into v_max from public.app_settings where id = 1;
  for f in select * from jsonb_array_elements(p_files) loop
    v_ext := lower(regexp_replace(f->>'name', '^.*\.', ''));
    perform private.need(cardinality(a.allowed_types) = 0 or v_ext = any(a.allowed_types),
      (f->>'name') || ': this assignment takes ' || array_to_string(array(select '.' || t from unnest(a.allowed_types) t), ', '));
    perform private.need(v_ext <> all (array['exe','msi','bat','cmd','com','scr','dll','app','dmg','pkg','apk','jar','vbs','ps1']), (f->>'name') || ': programs can’t be uploaded');
    perform private.need(length(f->>'name') <= 300 and (f->>'name') !~ '(^|/)\.\.?(/|$)', 'That file or folder name can’t be used.');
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
