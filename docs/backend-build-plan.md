# SMALearn Backend Build Plan

<div class="meta">SMATech · Version 2.0 · 14 December 2026 · Supersedes version 1.0 (13 December 2026)</div>

## Document control

| Item | Detail |
|---|---|
| System | SMALearn, the SMATech learning portal |
| Version | 2.0, updated to record what was built and what remains |
| Status | Phase 1 backend implemented and verified against the SMATech Supabase project |
| Companion document | SMALearn Architecture Design, version 2.0 |

### Changes from version 1.0

- Twenty-three tables instead of eighteen: `course_graders`, `app_settings` and `section_seen` were added (section 5).
- Announcements are shown only in the portal and are no longer emailed (section 10).
- Red counts on course sections show what is new or waiting (section 7).
- Attendance is read from Zoom after each class and matched to students by email, with manual override (migration 0007).
- Courses have a weekly class schedule that creates every session automatically; instructors cancel one date or a range; students get a Join session card and a Needs your attention list on Home (section 7).
- The course "Files" tab is named "Course content"; submitted files have download buttons for students and staff (section 7).
- Account deletion was added for administrators and for every user (section 8).
- Only administrators invite staff; instructors add existing graders to their courses (section 8).
- Executable files are refused on every assignment (section 9).
- One daily scheduled job replaces the three planned schedules (section 10).
- Several Phase 2 items were delivered early: announcements, the gradebook, reports with Excel export, the audit log screen, the administrator overview and file previews (section 13).
- The build order is replaced by an implementation status and a list of remaining work (section 13).
- All open decisions from version 1.0 are closed (section 14).

## 1. Summary

SMALearn uses a fresh Supabase schema built around four roles, with every access rule in the database. The Next.js pages were ported from the approved prototype screen by screen, and file uploads go directly from the browser to Supabase Storage. The backend lives in the same Next.js application as the interface: Server Actions and route handlers in `src`, and the database in `supabase/migrations`.

## 2. Constraints addressed in the design

1. **Upload size.** A Vercel function accepts a request body of about 4.5 MB on every plan. Uploads therefore go from the browser straight to Supabase Storage on a short-lived signed link, and the server checks the stored file afterwards.
2. **Account ownership.** Paid plans remove capacity limits but do not decide whose name the accounts are in. SMATech should own the Supabase organization, Vercel team, Google Cloud project and Resend account from the start, with developers added as members.
3. **Usage billing.** Supabase Pro's spend cap should stay on. Vercel spend management should be set with a monthly limit and an alert.
4. **Row rules hide rows, not columns.** Row-level security cannot hide a column, so draft grades and personal contact details are kept in their own tables.
5. **Dashboard access.** The rule that staff cannot see student emails applies inside the portal. The Supabase account owner can see all data in the dashboard.
6. **Email replies expose addresses.** Instructor messages are sent one way, with no reply-to address.
7. **Grading holds expire by age.** A hold counts only while it is under 30 minutes old, so no cleanup job is needed to release it.
8. **Right to deletion.** A person's account and personal data must be removable without breaking other students' grades.

## 3. Terms used in this plan

| Term | Meaning |
|---|---|
| Backend | The database, sign-in system, file storage and server code that checks every request |
| Postgres | The database. Data lives in tables whose rows link to each other by identifiers |
| Foreign key | A column that points at a row in another table; the database refuses identifiers that do not exist and applies a rule when the target is deleted |
| Migration | A numbered SQL file that changes the database's shape; running them in order rebuilds the same database anywhere |
| Row-level security (RLS) | Rules stored in Postgres that filter every query by who is asking |
| Policy | One row-level security rule |
| Postgres function (RPC) | A program stored in the database, used for steps that must happen together |
| Security definer | A function that runs with its owner's privileges and therefore checks permissions itself |
| Anon key, service role key | The public Supabase key, which always obeys row-level security, and the secret server key, which bypasses it |
| Server Component, Server Action | Server-side page rendering, and a server function called directly by a form or button |
| Route handler | A server address that is not a page, such as the sign-in callback or the daily job |
| Bucket, signed URL | A top-level private folder in Storage, and a link to one file that works for a short time |
| Cron job | A task that runs on a schedule |
| Idempotent | Safe to run twice; a retried email is never sent twice |

## 4. How the interface talks to the backend

Every read and write goes to Postgres as the signed-in user, so the database rules decide what comes back. File content is the single exception: the server checks the request and issues a signed upload link, the browser sends the file to Storage, and the server checks the stored file afterwards.

| Client | Key | Obeys RLS | Used for |
|---|---|---|---|
| Server client (per request) | Anon key and the user's session cookie | Yes | Every page read and every Server Action. This is the default. |
| Browser client | Anon key and the user's session | Yes | Google sign-in and sending a file on a signed link only. No table queries from the browser. |
| Administrative client | Service role key | No | Sending emails, checking uploaded files, accepting invitations, deleting accounts and their files, the daily job |

The administrative client is the one place where a bug could leak data, which is why its uses are few and listed.

**Data-layer interface.** All reads and writes pass through one interface with two implementations: the Supabase adapter used in production, and an in-memory demonstration store that mirrors the same rules. The demonstration store runs when no Supabase project is configured or when `SMELEARN_DATA=mock` is set.

## 5. Data model

Twenty-three tables in migrations 0001 to 0010, named in the prototype's terms (course, instructor, grader, domain).

### People and access

| Table | Key columns | Design note |
|---|---|---|
| `profiles` | `id` (sign-in id), `full_name`, `role`, `status`, `time_zone`, `onboarded_at`, `prefs` | Everyone who may see a name reads this table. It holds no email or phone. |
| `private.contacts` | `user_id`, `email`, `phone` | In a schema the public API cannot reach. Readable by the owner through `my_contact()`, by administrators for staff through `admin_staff_contacts()`, and by server jobs. |
| `staff_invites` | `email`, `role`, `token_hash`, `invited_by`, `expires_at`, `used_at`, `revoked_at` | One live invitation per email. Only a hash of the token is stored. |
| `audit_log` | `actor_id`, `action`, `kind`, `summary`, `detail`, `at` | Written by the guarded functions for role, status, enrollment, grade, course, settings and deletion changes. |
| `course_zoom` | `course_id`, `url` | **New** (migration 0008). The Zoom link, readable only by the course's instructor and admins. Students get it through `join_session`. |
| `attendance` | `session_id`, `student_id`, `status` (present, absent or empty), `minutes`, `first_join`, `clicked_at`, `source` (zoom, manual, click) | **New** (migration 0007). Students read their own rows; the course's instructor reads the class. Written only by functions. |
| `section_seen` | `user_id`, `course_id`, `section`, `seen_at` | **New** (migration 0005). When each person last opened a course section; drives the student "new" counts. Readable only by its owner. |
| `app_settings` | `retention_days`, `max_upload_mb`, `require_approval` | **New.** One row. Read by `close_course` and `begin_submission`; edited by administrators through `update_settings`. `require_approval` is reserved for Phase 2. |

### Courses

| Table | Key columns | Design note |
|---|---|---|
| `domains` | `name` | Drives the one-active-course-per-domain rule. Seeded with AI/ML, SQL, Data Engineering and Python. |
| `courses` | `domain_id`, `name`, `description`, `instructor_id`, `starts_on`, `ends_on`, `seats`, `status`, `schedule_text`, `meet_days`, `meet_time`, `meet_duration_min`, `has_zoom`, `closed_at`, `files_expire_on` | One instructor per course. `files_expire_on` is set from `app_settings` when the course closes. |
| `course_graders` | `course_id`, `grader_id` | **New.** The course's grader roster. Assignment graders are chosen from it. |
| `enrollments` | `course_id`, `student_id`, `status`, `decided_by`, `decided_at` | Approval locks the course row and counts seats. |
| `sessions` | `course_id`, `starts_at` (UTC), `duration_min`, `topic`, `status`, `from_schedule`, `note`, `created_at`, `updated_at` | Shown in each viewer's time zone. Rows with `from_schedule` are created and kept in step with the course's weekly schedule (migration 0006). |
| `course_files` | `course_id`, `kind` (note, recording), `title`, `storage_path` or `url`, `size_bytes`, `uploaded_by` | Notes are files in Storage; recordings are links. |
| `announcements` | `course_id`, `title`, `body`, `author_id`, `emailed_at` | Emailed to approved students. |

### Assignments and grading

| Table | Key columns | Design note |
|---|---|---|
| `assignments` | `course_id`, `title`, `instructions`, `due_at`, `points`, `allowed_types` (empty means any), `late_policy`, `published_at` | Students see an assignment only once it is published. |
| `rubric_criteria` | `assignment_id`, `label`, `max_points`, `position` | Points are the sum of the criteria. |
| `assignment_graders` | `assignment_id`, `grader_id` | Several graders per assignment. |
| `submissions` | `assignment_id`, `student_id`, `current_version`, `submitted_at`, `is_late`, `status` | One row per student per assignment. |
| `submission_files` | `submission_id`, `version`, `storage_path`, `file_name`, `file_type`, `size_bytes`, `check_status`, `check_note`, `zip_listing`, `deleted_at` | Earlier versions are kept until expiry. |
| `grades` | `submission_id`, `score`, `criterion_scores`, `feedback`, `graded_by`, `status`, `approved_by`, `approved_at` | Separate so students never read a draft. |
| `grading_holds` | `submission_id`, `grader_id`, `held_at` | Counts only while under 30 minutes old. |
| `email_outbox` | `to_user_id`, `to_email`, `template`, `data`, `dedupe_key`, `status`, `attempts`, `sent_at`, `error` | The unique `dedupe_key` makes sending idempotent. |

### Deletion behaviour (migration 0004)

| Relationship | On account deletion |
|---|---|
| `profiles`, `private.contacts` | Deleted with the sign-in account |
| `enrollments.student_id`, `submissions.student_id` (and through them files and grades) | Deleted |
| `course_graders`, `assignment_graders`, `grading_holds`, `section_seen` | Deleted |
| `grades.graded_by`, `grades.approved_by`, `enrollments.decided_by`, `announcements.author_id`, `course_files.uploaded_by`, `staff_invites.invited_by`, `audit_log.actor_id` | Set to empty; the record is kept |
| `courses.instructor_id` | Blocks deletion; the course must be removed or reassigned first |

## 6. Access rules per role

Every table has row-level security enabled. Each rule is written once as a helper function and reused. Tables carry read policies only; every write is a named Postgres function that checks permission itself.

### Helper functions

| Helper | True when |
|---|---|
| `is_active()` | The caller's profile is active |
| `is_admin()` | The caller is an active administrator |
| `teaches(course)` | The caller is the course's instructor, or an administrator |
| `instructs(course)` | The caller is the course's own instructor (used for closing) |
| `grades_assignment(assignment)` | The caller is on `assignment_graders` for it |
| `grades_in(course)` | The caller is on the course's grader roster or grades one of its assignments |
| `enrolled(course)` | The caller has an approved enrollment |
| `can_see_course_content(course)` | Any of `teaches`, `grades_in` or `enrolled` |
| `can_see_student(student)` | The caller is that student, an administrator, the instructor of a course the student is in, or a grader of the student's work |
| `can_see_submission(submission)` | The caller owns it, grades the assignment or teaches the course |

### Who can read what

| Data | Student | Grader | Instructor | Administrator |
|---|---|---|---|---|
| Names | Own, plus instructors of their courses | Students who submitted to their assignments, plus the instructor | Students and graders in their courses | Everyone |
| Emails and phones | Own only | No | No | Staff only, on People |
| Courses | Open courses, plus their own | Courses they grade in | Their courses | All |
| Enrollments | Own | No | Their courses | All |
| Sessions, files, published assignments | Courses they are approved in | Courses they grade in | Their courses | All |
| Submissions and files | Own | Their assignments | Their courses | All |
| Grades | Own, approved only | Their assignments, draft and approved | Their courses | All |
| Holds | No | Their assignments | Their courses | All |
| Audit log | No | No | No | All |

### Who can change what

| Action | Function | Allowed for | Key check |
|---|---|---|---|
| Complete onboarding, edit profile | `complete_onboarding`, `update_profile` | Any user, for themselves | Name required; valid time zone |
| Request or withdraw enrollment | `request_enrollment`, `withdraw_request` | Student | Course open; no other active course in the domain |
| Approve or reject | `decide_enrollment` | Course instructor | Locks the course row and counts approved seats first |
| Remove a student | `remove_student` | Course instructor | Student enrolled in that course |
| Create or edit a course | `upsert_course` | Instructor (own), administrator | Instructor forced to the caller on creation |
| Close a course | `close_course` | Course instructor only | Administrators refused; sets file expiry |
| Sessions, notes, recordings, Zoom link | `upsert_session`, `set_session_status`, `add_course_file`, `remove_course_file`, `set_zoom_url` | Course instructor | Course not closed |
| Announcements and messages | `post_announcement`, `delete_announcement`, `message_student` | Course instructor | Announcements are not emailed; messages are emailed with no reply-to |
| Weekly class schedule | `set_course_schedule` (a trigger runs `private.sync_sessions` when the schedule or dates change) | Course instructor | Course not closed; at least one day; 15 to 300 minutes |
| Cancel or restore classes | `cancel_sessions` (one date or a range, optional note) | Course instructor | Range at most a year |
| Attendance | `join_session` (returns the Zoom link: to staff at any time, to an enrolled student only from the join window before the start until the end, recording the press), `set_join_window` (admin: 5, 10, 15 or 30 minutes), `set_attendance` (manual mark), `set_attendance_threshold` (admin); `attendance_roster` and `apply_attendance` are service-role only and used by the Zoom sync | Student enrolled; course instructor; administrator | A manual mark is never overwritten by a sync |
| Clear "new" counts | `mark_seen` | Anyone who can see the course content | Records only the caller's own time |
| Course grader roster | `add_course_grader`, `remove_course_grader` | Course instructor | Email must belong to an existing grader account |
| Create or edit an assignment | `upsert_assignment`, `set_assignment_graders` | Course instructor | Graders hold the grader role |
| Delete an assignment | `delete_assignment` | Course instructor | Course not closed; submissions, grades and files go with it; recorded in the activity log |
| Start or finish an upload | `begin_submission`, `finish_submission` | Student | Approved in the course; due date or late rule; allowed types; size limit; no executables; checks passed |
| Open a submission to grade | `claim_submission`, `release_hold` | Grader on the assignment, instructor | Fails while another grader's hold is under 30 minutes old |
| Save a grade | `save_grade` | Grader on the assignment, instructor | Score within points; saved as draft |
| Approve grades | `approve_grades` | Course instructor | Draft to approved; queues one email per student |
| Invite staff | `create_invite`, `resend_invite`, `revoke_invite` | Administrator | One live invitation per email; resending revokes the old link |
| Change role or status | `set_role`, `set_status` | Administrator | Last administrator protected; students cannot become instructors directly; deactivation ends sessions |
| Delete an account | `begin_delete_user` | The account owner, or an administrator | Not the last administrator; not an instructor with courses |
| Organization settings | `update_settings` | Administrator | Values from the allowed lists |
| Accept an invitation; process the outbox | `accept_invite`, `outbox_claim`, `outbox_mark` | Server only | Not callable by signed-in users |

## 7. Screens mapped to server code

Each prototype view became one Next.js page, and each button handler became one Server Action that calls one Postgres function. Course pages are shared by all roles; the page determines the viewer's role and shows that role's tabs.

| Screen | Route | Writes (Server Action) |
|---|---|---|
| Sign in | `/login` | Google sign-in |
| Invitation | `/invite/[token]` | Store the token in a cookie, then Google sign-in |
| Onboarding | `/onboarding` | `completeOnboarding` |
| Dashboard (all roles) | `/` | None |
| Courses | `/courses` | `requestEnrollment`, `withdrawRequest`, `createCourse` |
| Course tabs: Home, Assignments, Sessions, Course content, Announcements, Grades, People | `/courses/[id]/[tab]` | `decideEnrollment`, `removeStudent`, `saveSession`, `setSessionStatus`, `setZoomUrl`, `beginCourseFile`, `finishCourseFile`, `addRecordingLink`, `removeCourseFile`, `postAnnouncement`, `deleteAnnouncement`, `messageStudent`, `addCourseGrader`, `removeCourseGrader`, `closeCourse`, `saveAssignment`, `approveGrades`, `markSeen` |
| Assignment (student) | `/assignments/[id]` | `beginUpload`, `finishUpload` |
| Submissions (instructor) | `/assignments/[id]/submissions` | `approveGrades`, `releaseHold`, `setAssignmentGraders` |
| Grades (student) | `/grades` | None |
| Grading: courses, students, student, grade | `/grade`, `/grade/[courseId]`, `/grade/[courseId]/[studentId]`, `/grade/[courseId]/[studentId]/[assignmentId]` | `claimSubmission`, `saveGrade`, `releaseHold` |
| Administrator overview | `/admin` | `resendInvite` |
| People | `/admin/users` | `inviteStaff`, `resendInvite`, `revokeInvite`, `setRole`, `setStatus`, `deleteAccount` |
| Reports | `/admin/reports` | Excel export at `/api/export` (no student emails) |
| Activity log | `/admin/audit` | None |
| Settings (all roles) | `/settings` | `updatePrefs`, `updateTimeZone`, `updateSettings` (administrators), `signOut`, `deleteAccount` |

Class schedule: the New course form and the Sessions tab's Weekly schedule take class days, a start time (India time) and a length; `set_course_schedule` saves them and the database creates every class. Cancel classes takes one date or a range and an optional note. Students have a Sessions tab, a Join session card on Home (live "Starting in N minutes" label), a red "Session cancelled" card for cancelled classes in the next two days, and a Needs your attention list.

Red counts: students see classes added, moved or cancelled in the coming week, new assignments not yet submitted, new course content, new announcements and newly released grades since they last opened each tab; instructors see join requests on People and draft grades to approve on Grades; graders see submissions to grade beside each course in the sidebar. Opening a tab calls `markSeen`.

Gradebook: on the instructor's Grades tab, each submitted cell shows the grade as a badge such as "9 / 10", green at 80% or more, amber from 60%, red below, and outlined while still a draft (or Ungraded) and a View button that opens the submission's grading page; cells with no submission read "Not submitted", or "Missing" after the due date.

Downloads: the student's assignment page lists each submitted file with a Download button; the grading page (used by graders and instructors) has a Download button beside the file preview.

Supporting routes: `/auth/callback` (sign-in and invitation acceptance), `/auth/signout`, `/files/course/[id]` and `/files/sub/[id]` (signed download links after a row-level security check), and `/api/cron/daily`.

## 8. Sign-in, invitations and account deletion

Google is the only way in. Anyone who signs in without an invitation becomes a student. The only routes to a staff role are an administrator's invitation or an administrator changing a student to a grader.

### Student sign-in

1. "Continue with Google" calls Supabase's Google sign-in.
2. Google returns to `/auth/callback?code=...`, which exchanges the code for a session cookie.
3. On the first sign-in, the trigger `handle_new_user` creates the profile with the student role and copies the email into `private.contacts`.
4. `proxy.ts` runs on every request: no session leads to `/login`; no `onboarded_at` leads to `/onboarding`.
5. Onboarding saves the name, optional phone and time zone, then opens the dashboard.

### Staff invitation

1. An administrator enters an email and chooses Instructor or Grader. `inviteStaff` creates a 32-byte random token, stores only its SHA-256 hash with a seven-day expiry, and emails the link `/invite/<token>` through Resend.
2. If the email fails, the invitation is kept and the link is shown to the administrator to copy.
3. The invitation page looks up the hash and shows the role, or a clear expired or already-used message.
4. "Continue with Google" stores the token in a short-lived, http-only cookie, then runs the normal sign-in.
5. In `/auth/callback`, the server calls `accept_invite` with the administrative client. It checks the hash, expiry, used and revoked flags, and that the Google email equals the invited email (case-insensitive).
6. If all checks pass, it sets the role and marks the invitation used. If the email differs, the user sees which address the invitation was sent to, partly masked, and remains a student.
7. Resending revokes the old invitation and creates a new one.

Instructors cannot invite. They add graders who already have an account to their course roster by email.

### Account deletion

1. **Administrator:** People → choose a person → Delete account.
2. **Any user:** Settings → Delete account.
   Both open a warning that lists what will be deleted, says it cannot be undone, and enables Delete only after DELETE is typed.
3. The `deleteAccount` action calls `begin_delete_user`, which verifies permission, protects the last administrator and active instructors, deletes pending invitations for that email, writes the audit record and returns the person's stored submission files.
4. The action removes those files from Storage in batches, then deletes the sign-in account with the administrative client. The foreign-key rules in section 5 remove or anonymize the related rows.
5. A user deleting their own account is signed out and returned to `/login`.

### Setup that is easy to miss

- The Google consent screen must be "In production". In testing mode only listed test users can sign in.
- The Google OAuth client belongs to SMATech's Google Cloud project, with `https://<project-ref>.supabase.co/auth/v1/callback` as the authorized redirect.
- Supabase's URL configuration needs the site address and the allowed redirect addresses: `http://localhost:3100/auth/callback` for local use, and `https://<domain>/auth/callback` for production.
- The first administrator is set once with one SQL statement after that person signs in.

## 9. File storage

Three private buckets. Every download is a signed link that lasts 60 seconds, issued only after row-level security allows the row.

| Bucket | Path pattern | Limits |
|---|---|---|
| `submissions` | `<course_id>/<assignment_id>/<student_id>/v<version>/<file_id>-<safe_name>` | Upload size from `app_settings` (20 MB default); bucket backstop 50 MB |
| `course-files` | `<course_id>/<file_id>-<safe_name>` | 50 MB per file |
| `exports` | `<course_id>/...` | Generated exports |

The course identifier comes first so that a course's files form one folder. The file identifier in the name prevents two files with the same name from overwriting each other. The student's original file name is shown in the interface but cleaned before it is used in a path.

### Upload pipeline

1. **Browser:** checks type, size and executables to give instant feedback. Nothing here is trusted.
2. **`beginUpload` (server):** checks enrollment, due date and late rule, allowed types, executables and size again; reserves `submission_files` rows as pending for the next version; returns one signed upload link per file.
3. **Browser:** sends each file straight to Storage.
4. **`finishUpload` (server):** confirms each object exists and its size matches, then checks the content: `%PDF` for PDF; `PK` for docx and zip, and docx must contain `[Content_Types].xml`; ipynb must parse as JSON with `nbformat`; csv, py and sql must be valid UTF-8; executable signatures are refused.
5. **Zip check:** reads the table of contents without unpacking; rejects encrypted entries, nested archives, `..` or absolute paths, disallowed types, more than 500 entries or more than 100 MB unpacked; saves the listing for the grader.
6. **Commit:** if every file passed, one database function advances `current_version` and marks the submission submitted with its time and late flag. If any file failed, that version's files are removed, the student sees which file failed and why, and the previous version is untouched.

If a student closes the page before an upload finishes, the reserved rows stay pending. The daily job removes pending files older than one day, with their stored objects, and deletes the empty submission a first attempt leaves behind. Finished submissions are never touched.

Sample valid and invalid files for each rule are provided in `test-files/`.

### Retention

- Closing a course sets `files_expire_on` to the close date plus the retention period.
- The daily job emails students 30 and 7 days before.
- On the day, the daily job deletes the course's submission files and stamps `deleted_at`. Grades, feedback and file names stay, so the gradebook remains complete.

## 10. Email and scheduled jobs

Emails are written to `email_outbox` inside the same database change that caused them, then sent. If Resend is unavailable, the row stays queued and is retried; the unique `dedupe_key` prevents a second send.

| Email | Trigger | Route |
|---|---|---|
| Staff invitation | Administrator invites or resends | Sent directly, because the raw token is never stored |
| Enrollment approved or rejected | Instructor decides | Outbox |
| Grade released | Instructor approves (one email per student) | Outbox |
| Assignment published | Instructor publishes | Outbox |
| Message from instructor | Instructor sends | Outbox, no reply-to |
| Files expiring | 30 and 7 days before deletion | Outbox, from the daily job |

The sender in `lib/email.ts` claims queued rows, renders the template, calls Resend and marks each row sent or failed. It runs immediately after each Server Action that queued an email (through Next.js `after()`, so the user does not wait) and again from the daily job. Without `RESEND_API_KEY`, emails remain queued and invitation links are shown in the interface.

### Scheduled jobs

| Job | Frequency | Runs on |
|---|---|---|
| `/api/cron/daily`: send waiting emails, expiry reminders, delete expired files, clear abandoned uploads | Daily | Vercel Cron |
| `/api/cron/attendance`: read Zoom attendance for classes that ended 30 minutes to 3 days ago | Hourly (Vercel Pro) | Vercel Cron |

The route requires the `CRON_SECRET` header.

Resend requires SMATech's sending domain to be verified with SPF and DKIM records before launch; until then, Resend delivers only to the account owner's own address.

## 11. Environments and deployment

| Environment | Web application | Database | Users |
|---|---|---|---|
| Local | `npm run dev` on port 3100 | The SMATech Supabase project, or demonstration mode | Developers |
| Staging (planned) | Vercel preview for each pull request | Separate Supabase project | Developers and SMATech testers |
| Production | Vercel, from `main` | Supabase production project | Live users |

### Environment variables

| Name | Used by | Secret |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Browser and server | No |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser and server | No (row-level security protects data) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Yes |
| `NEXT_PUBLIC_SITE_URL` | Invitation and email links | No |
| `RESEND_API_KEY`, `EMAIL_FROM` | Server only | Key: yes |
| `CRON_SECRET` | Daily job | Yes |
| `SMELEARN_DATA` | Optional; `mock` selects demonstration mode | No |

Locally these live in `.env.local`, which is excluded from version control. Google's client identifier and secret are entered in Supabase, not in the application.

### Applying the database

- **The project that held the earlier LMS schema:** run `supabase/apply-to-existing-project.sql` once in the SQL Editor. It runs in one transaction, removes the earlier tables, creates the SMALearn schema, keeps existing sign-ins, restores the administrator and removes demonstration accounts.
- **A new project (production):** run `supabase/setup-new-project.sql` once. It contains migrations 0001 to 0010 and the domain seed in one transaction. After the first administrator signs in, run `supabase/set-first-admin.sql` with their email.
- Both one-paste scripts are generated from the numbered migrations by `node supabase/tests/build-apply.mjs`; they are not edited by hand.

### How a change reaches production

1. Work on a branch and open a pull request.
2. Automated checks: type checks, build and the database flow test (to be enabled in the testing phase; until then run `npx tsc --noEmit`, `npm run build` and `npm run test:db` by hand).
3. Vercel builds a preview against staging.
4. If the change adds a migration, apply it to staging.
5. Merge to `main`, apply the migration to production, and Vercel deploys the application. Migrations are additive so the running version keeps working during a deploy.

### Go-live checklist

- SMATech owns the Supabase organization, Vercel team, Google Cloud project, Resend account and domain; developers are members.
- Production on Supabase Pro (daily backups, spend cap on) and Vercel Pro (spend limit and alert set).
- All migrations applied; storage buckets created by migration.
- First administrator set; domains seeded.
- Google consent screen "In production"; redirect addresses set for the live domain.
- Resend domain verified; a test invitation received in a Gmail inbox, not spam.
- `CRON_SECRET` set and the daily job scheduled.
- Custom domain on Vercel with HTTPS.
- `npm run test:live` passes against production, followed by a walkthrough with one real Google account per role.

## 12. Testing

| Suite | Command | Coverage | Result (14 December 2026) |
|---|---|---|---|
| Database flow test | `npm run test:db` | Applies all migrations to an in-process Postgres and exercises every rule as each role: invitations, privacy, enrollment and seats, uploads and storage paths, executables, holds, grading and approval, audit, resubmission, deactivation, course closing, outbox permissions, account deletion. Also tests the upgrade script against the earlier schema. | 130 checks passed; upgrade passed |
| Live smoke test | `npm run test:live` | Runs against the configured Supabase project as real signed-in users: invitations, enrollment, direct upload to Storage, grading, release, abandoned-upload cleanup and account deletion. Removes everything it creates. | 27 checks passed |
| Zoom client test | `npm run test:zoom` | Zoom faked: tokens, occurrences, pagination, rate limits, report fallback, matching and minutes | 21 checks passed |
| Upload test files | `test-files/README.md` | Six valid and eight invalid files for manual testing through the interface | Each file behaves as documented |

The database flow test is the most valuable suite in the project, because a data leak is the most serious defect the portal can have. It should run on every pull request.

## 13. Implementation status

### Delivered

| Area | Status |
|---|---|
| Schema, row-level security, guarded functions, storage buckets and policies | Done (migrations 0001 to 0010) |
| Red "new" counts on course sections and the sidebar | Done |
| Weekly class schedule, cancelling dates, student Join card and attention list on Home | Done |
| Attendance from Zoom with manual override; Join presses recorded | Done (needs the SMATech Zoom app keys to read from Zoom) |
| Rescheduled classes stay moved when the weekly schedule is saved again | Done (migration 0009) |
| Edit (including the due date) and delete assignments | Done (migration 0010) |
| Join window: students can join only from 10 minutes before a class until it ends; the link is never sent to the browser earlier | Done (migration 0008) |
| Attendance views: People table column (80% · 8/10), student Attendance page, admin Attendance page per batch and student, attendance sheets in the Excel export | Done |
| Download buttons for submitted files (student, grader, instructor) | Done |
| Google sign-in, onboarding, deactivation | Done |
| Staff invitations by administrators; course grader roster | Done |
| Courses, enrollment with seat checks, sessions, notes and recording links | Done |
| Assignments with rubrics, late rule, file types and graders | Done |
| Upload pipeline with type, zip and executable checks; resubmission | Done |
| Grading with holds and previews (notebooks, code, text, PDF, images, zip listings); approval and release | Done |
| Account deletion (administrator and self-service) | Done |
| Announcements (in the portal only), instructor messages, gradebook | Done (planned for Phase 2) |
| Administrator overview, reports with Excel export, activity log, organization settings | Done (planned for Phase 2) |
| Email outbox and templates through Resend; daily job for reminders, retention and abandoned uploads | Done; requires a Resend key and verified domain |
| Students' "email me when a grade is ready" preference | Done (grade emails are skipped for students who turn it off) |
| Demonstration mode | Done |

### Remaining work

| Item | Priority |
|---|---|
| Resend account, verified sending domain and `RESEND_API_KEY` | Before go-live |
| Production hosting on Vercel, custom domain, production redirect URLs | Before go-live |
| Separate staging Supabase project | Before go-live (recommended) |
| ESLint setup, and automated checks on every push (type checks, build, database flow test) | Testing phase |
| Session reminder emails (the Settings option shows "Coming soon" in version 1) | Phase 2 |
| Email retry every 15 minutes (version 1 retries after each new action and in the daily job) | Phase 2 |
| Daily summary emails for staff (the Settings option shows "Coming soon" in version 1) | Phase 2 |
| Per-student and whole-course zip downloads | Phase 2 |
| Word document previews when grading (download only in version 1) | Phase 2 |
| Optional grade approval: the `require_approval` setting (version 1 always requires approval; the switch is not shown) | Phase 2 |
| Error tracker, daily-job health log, storage used on the administrator overview | Phase 2 |
| Co-instructors | Later |

### What to cut first if the schedule slips

1. Separate graders (instructors grade alone for a week).
2. File previews beyond PDF (download instead).
3. Notes upload (instructors post links only).

The access-rule tests and the upload checks are not to be cut.

## 14. Decisions

| Decision | Outcome |
|---|---|
| Can instructors see student emails? | No. Instructors send one-way messages with no reply-to. |
| Course notes: Google Drive or Supabase Storage? | Supabase Storage for notes; links for recordings. |
| When are the paid accounts created? | Before go-live, in SMATech's name, with developers as members. |
| Is there data in the earlier Supabase project to import? | No; it held test data. The schema was replaced and existing sign-ins kept. |
| One instructor per course, or co-instructors? | One for version 1. A `course_instructors` table can be added later without breaking changes. |
| Who can invite staff? | Administrators only. Instructors add existing graders to their courses. |
| How is account deletion handled? | Personal records are deleted; records about other people are kept without the deleted person's name. |

## Sources

- Supabase pricing (Pro: storage, daily backups, spend cap)
- Vercel cron job limits and plan limits
- The approved prototype in `design/prototype/`
- Repository documentation: `README.md` and `test-files/README.md`
