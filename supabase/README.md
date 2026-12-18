# SMALearn database scripts

Run these in the Supabase SQL Editor. Never edit `setup-new-project.sql` or `apply-to-existing-project.sql` by hand: they are generated from `migrations/` and `seed-domains.sql` by `node supabase/tests/build-apply.mjs`.

## A brand-new project (production)

| Order | File | When |
|---|---|---|
| 1 | `setup-new-project.sql` | Once, on the empty project. Contains migrations 0001 to 0011 and the four course domains, in one transaction. |
| 2 | `set-first-admin.sql` | After the first administrator has signed in once with Google. Replace `<smatech-admin-email>` first. |

## An existing project that already runs SMALearn

Run only the migrations it does not have yet, in number order.

| Migration | Adds |
|---|---|
| `0001_schema.sql` | Tables, row-level security, sign-up trigger |
| `0002_functions.sql` | Helper and guarded functions for every write |
| `0003_storage.sql` | Private storage buckets and their policies |
| `0004_delete_accounts.sql` | Account deletion rules and `begin_delete_user` |
| `0005_seen_and_quiet_announcements.sql` | `section_seen` and `mark_seen` for red counts; announcements no longer emailed |
| `0006_class_schedule.sql` | Weekly class schedule that creates sessions automatically, cancelling one date or a range, Sessions counts; converts older courses' schedule text |
| `0007_attendance.sql` | Attendance from Zoom: `attendance` table, Join-press record, manual marks, threshold setting, server-only roster and sync functions |
| `0008_join_window.sql` | Join window: the Zoom link moves to `course_zoom` (instructor and admins only); `join_session` gives students the link only from 10 minutes before the start (admin setting) to the end, and records the press |
| `0009_reschedule.sql` | A class moved by the instructor keeps its new time when the weekly schedule is saved again (`sessions.planned_at`) |
| `0010_manage_assignments.sql` | Edit (due date included; rubric fixed once graded) and delete assignments |
| `0011_submission_delete_and_upload_size.sql` | Students delete their own submission before the due date (`withdraw_submission`); replacing files is refused after the due date; the largest upload is set per assignment by the instructor (`assignments.max_upload_mb`, new `p_max_upload_mb` on `upsert_assignment`) |

New schema changes go in a new numbered file (0012 and on); then rerun `build-apply.mjs` so the one-paste scripts stay complete.

## Other files

- `apply-to-existing-project.sql`: one-time upgrade for the development project that held the earlier LMS schema. Not for new projects.
- `seed-domains.sql`: the four course domains (already inside `setup-new-project.sql`).
- `backfill-existing-users.sql`, `reset-old-lms.sql`, `legacy-v0/`: development history only.
- `email-templates/`: the Supabase Auth email template.
- `tests/`: `npm run test:db` (local Postgres), `npm run test:zoom` (Zoom client and matching, with Zoom faked) and `npm run test:live` (the configured Supabase project).
