# SMALearn Architecture Design

<div class="meta">SMATech · Version 2.0 · 14 December 2026 · Supersedes version 1.0 (13 December 2026)</div>

## Document control

| Item | Detail |
|---|---|
| System | SMALearn, the SMATech learning portal |
| Version | 2.0, updated to reflect the system as built |
| Status | Phase 1 implemented; connected to the SMATech Supabase project and verified end to end |
| Companion document | SMALearn Backend Build Plan, version 2.0 |

### Changes from version 1.0

| Area | Change |
|---|---|
| Data model | Twenty-three tables instead of eighteen. Added `course_graders` (a course's grader roster), `app_settings` (organization-wide settings) and `section_seen` (for "new" counts). |
| Announcements | Shown only inside the portal; they are not emailed. |
| Notifications | Red counts on course sections and in the sidebar show what is new or waiting (section 10). |
| Attendance | Read from Zoom's participant report after each class, matched to students by email; instructors can override; Join presses kept as a fallback (section 10). |
| Class schedule | A weekly schedule creates every class automatically; instructors cancel one date or a range; students get a Join card on Home (section 10). |
| Course content | The course "Files" tab is named "Course content". |
| Downloads | Students, graders and instructors can download each submitted file. |
| Account deletion | Added. Administrators can delete any account from People; every user can delete their own account from Settings. A warning lists what is deleted and requires typing DELETE. |
| Staff invites | Only administrators invite. Instructors add graders who already have an account; they cannot invite new people. The invite email is sent directly rather than through the outbox, because the raw token is never stored. |
| Uploads | Executable files are refused on every assignment, including assignments that accept any file type. |
| Settings | Retention period, maximum upload size and grade approval are stored in `app_settings` and edited by administrators. |
| Scheduled jobs | One daily job replaces the three planned schedules. Emails are also sent immediately after each action. Session reminders and a 15-minute email retry move to Phase 2. |
| Code layout | One file for all writes and one for all reads, behind a data-layer interface that also supports a built-in demonstration mode. |
| Open questions | All five questions from version 1.0 are now decided (see the final section). |

## 1. Summary

SMALearn is a Next.js application, hosted on Vercel, that uses Supabase for sign-in, the Postgres database and file storage, and Resend for email. Access control is enforced inside the database through row-level security, and student files travel directly from the browser to storage. This document describes the architecture as implemented for Phase 1.

## 2. Context and goals

SMATech runs cohort courses, such as AI/ML Batch 7, taught live over Zoom. The portal lets students enroll, submit assignments and receive grades, and lets staff run courses. The approved clickable prototype defines the screens; this document defines the system behind them.

**Users.** There are four roles:

- **Students** sign up themselves with Google and request a seat in a course.
- **Instructors** and **graders** have no sign-up page. They join only through a one-time invitation sent by an administrator, valid for seven days.
- **Administrators** manage people, settings and reports.

**Goals**

1. Each role sees only its own data. This is enforced by the database, not only hidden in the interface. A student's email address is visible only to that student.
2. Students upload several files per assignment (up to 20 MB each by default; pdf, docx, py, sql, ipynb, csv, zip). Every file is checked on the server.
3. Graders work by course, then student, then assignment. Several graders can share an assignment without grading the same submission twice. Grades reach students only after the instructor approves them.
4. Uploaded files are deleted 90 days after a course closes, with reminder emails beforehand.
5. Any user's account and personal data can be deleted on request.
6. SMATech owns and can operate every account after handover, with no custom servers to maintain.

**Scale assumed.** Tens of courses a year, about 40 students each, a few hundred active users. Nothing in this design needs to change below roughly ten times that.

## 3. Non-goals

- GitHub integration of any kind. All work is uploaded in the portal.
- Automatic Zoom attendance. The portal stores the Zoom link and the schedule only.
- Hosting recordings. Recordings remain in SMATech's Google Drive or on unlisted YouTube; the portal stores links.
- Password or email-code sign-in. Google is the only sign-in method.
- Plagiarism detection, payments, certificates and mobile applications.
- Multiple organizations. SMALearn serves SMATech only.
- Co-instructors. Each course has one instructor in version 1.

## 4. System overview

The browser communicates only with the Next.js server, which communicates with Supabase as the signed-in user. The single exception is file content, which goes directly to Supabase Storage on a short-lived signed link.

<figure>
<svg viewBox="0 0 720 230" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica, Arial, sans-serif" font-size="13">
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#444"/></marker></defs>
<rect x="10" y="80" width="130" height="60" rx="8" fill="#eef2f7" stroke="#55657a"/><text x="75" y="106" text-anchor="middle" font-weight="bold">Browser</text><text x="75" y="124" text-anchor="middle" font-size="11">React pages</text>
<rect x="230" y="80" width="170" height="60" rx="8" fill="#eef2f7" stroke="#55657a"/><text x="315" y="106" text-anchor="middle" font-weight="bold">Next.js on Vercel</text><text x="315" y="124" text-anchor="middle" font-size="11">Pages and Server Actions</text>
<rect x="490" y="20" width="220" height="190" rx="8" fill="#f6f8fb" stroke="#55657a"/><text x="600" y="40" text-anchor="middle" font-weight="bold">Supabase</text>
<rect x="505" y="52" width="190" height="34" rx="6" fill="#fff" stroke="#8a97a8"/><text x="600" y="74" text-anchor="middle">Auth (Google)</text>
<rect x="505" y="94" width="190" height="50" rx="6" fill="#fff" stroke="#8a97a8"/><text x="600" y="114" text-anchor="middle">Postgres</text><text x="600" y="131" text-anchor="middle" font-size="11">tables · RLS · guarded functions</text>
<rect x="505" y="152" width="190" height="44" rx="6" fill="#fff" stroke="#8a97a8"/><text x="600" y="178" text-anchor="middle">Storage (3 private buckets)</text>
<line x1="140" y1="110" x2="228" y2="110" stroke="#444" marker-end="url(#a)"/>
<line x1="400" y1="110" x2="503" y2="115" stroke="#444" marker-end="url(#a)"/>
<path d="M75,140 C75,200 300,200 503,178" fill="none" stroke="#444" stroke-dasharray="5,4" marker-end="url(#a)"/>
<text x="230" y="214" font-size="11" fill="#444">file content on a signed upload link</text>
<rect x="250" y="10" width="130" height="40" rx="6" fill="#fff" stroke="#8a97a8"/><text x="315" y="35" text-anchor="middle">Resend (email)</text>
<line x1="315" y1="80" x2="315" y2="52" stroke="#444" marker-end="url(#a)"/>
</svg>
<figcaption>Figure 1. System overview: three services, with access decided in the database.</figcaption>
</figure>

There is no separate API server. Next.js Server Components perform reads and Server Actions perform writes. Every write calls one guarded Postgres function, so rules that must hold together, such as a seat check followed by an approval, live in the database and apply whichever screen calls them.

## 5. Components

| Component | Technology | Responsibility | Does not |
|---|---|---|---|
| Web application | Next.js 16 (App Router), React 19, TypeScript | Renders every screen on the server; Server Actions for writes; `proxy.ts` refreshes the session and redirects signed-out and not-yet-onboarded users | Query tables from the browser |
| User interface | Prototype CSS (`theme.css` for colours, `styles.css` for layout), Instrument Sans, Framework7 Icons | One token file for light and dark themes (soft raised surfaces, no gradients; dark is the default) and one shared page header (`PageHeader.tsx`) | Hold business rules |
| Authentication | Supabase Auth with Google OAuth | Issues the session cookie; the first sign-in creates a student profile | Decide roles (the database does) |
| Database | Supabase Postgres | Tables, row-level security, helper functions, guarded functions for every write, audit records | Send email or touch files |
| File storage | Supabase Storage, three private buckets | Submissions, course notes and generated exports, served on signed links | Hold recordings |
| Email | Resend, through the `email_outbox` table | Invitations, enrollment decisions, released grades, published assignments, instructor messages, file-expiry notices | Send anything not queued, except invitations |
| Scheduled job | Vercel Cron calling `/api/cron/daily` | Sends waiting emails, sends expiry reminders, deletes expired files, clears abandoned uploads | Run without the `CRON_SECRET` header |

## 6. Code layout

```
src/
  app/                    one folder per screen; API routes in app/api and app/auth
  components/             ports of the prototype helpers and the interactive views
  lib/actions.ts          every write: validate input, call one Postgres function, refresh the page
  lib/queries.ts          every read, through row-level security
  lib/data/               the data-layer interface, with a Supabase adapter and a demonstration store
  lib/supabase/           per-request client, browser client, administrative client
  lib/files/check.ts      file type checks and zip inspection
  lib/email.ts            templates, sending, outbox processing
supabase/migrations/      numbered SQL; the only way the schema changes
supabase/tests/           database flow tests (local Postgres) and a live smoke test
test-files/               sample valid and invalid files for upload testing
```

The administrative client, which bypasses row-level security, is used only by the email sender, the file checks, the authentication callback, account deletion and the daily job.

**Demonstration mode.** When no Supabase project is configured, or `SMELEARN_DATA=mock` is set, the application runs on a built-in in-memory data set behind the same interface. It mirrors the database rules and is used for design review and interface testing.

## 7. Data model

Twenty-three tables. The main chain is domain, course, assignment, then one submission per student, which has files and at most one grade. Two design choices carry most of the privacy: contact details live outside the public schema, and grades live apart from submissions.

```mermaid
erDiagram
  profiles ||--|| contacts : "private email, phone"
  profiles ||--o{ staff_invites : "invited_by"
  domains ||--o{ courses : has
  profiles ||--o{ courses : "instructor"
  courses ||--o{ course_graders : roster
  profiles ||--o{ course_graders : grader
  courses ||--o{ enrollments : has
  profiles ||--o{ enrollments : student
  courses ||--o{ sessions : has
  courses ||--o{ course_files : has
  courses ||--o{ announcements : has
  courses ||--o{ assignments : has
  assignments ||--o{ rubric_criteria : has
  assignments ||--o{ assignment_graders : has
  profiles ||--o{ assignment_graders : grader
  assignments ||--o{ submissions : receives
  profiles ||--o{ submissions : student
  submissions ||--o{ submission_files : versions
  submissions ||--o| grades : "at most one"
  submissions ||--o| grading_holds : "while grading"
  profiles ||--o{ email_outbox : recipient
  profiles ||--o{ audit_log : actor
```
<p class="caption">Figure 2. Data model. <code>app_settings</code> is a single row with no relationships.</p>


| Table | Purpose | Key columns |
|---|---|---|
| `profiles` | One row per person | `id` (the sign-in user id), `full_name`, `role`, `status`, `time_zone`, `onboarded_at`, `prefs`. No email or phone. |
| `private.contacts` | Email and phone, readable only by the owner and server jobs | `user_id`, `email`, `phone` |
| `staff_invites` | One-time staff invitations | `email`, `role`, `token_hash`, `invited_by`, `expires_at`, `used_at`, `revoked_at` |
| `domains` | Course families (AI/ML, SQL, Data Engineering, Python) | `name` |
| `courses` | One cohort | `domain_id`, `instructor_id`, `starts_on`, `ends_on`, `seats`, `status`, `schedule_text`, `meet_days`, `meet_time`, `meet_duration_min`, `has_zoom`, `closed_at`, `files_expire_on` |
| `course_graders` | **New.** The graders attached to a course | `course_id`, `grader_id` |
| `enrollments` | A student in a course | `course_id`, `student_id`, `status` (requested, approved, rejected, withdrawn, removed), `decided_by`, `decided_at` |
| `sessions` | Live classes, created from the weekly schedule or added singly | `course_id`, `starts_at` (UTC), `duration_min`, `topic`, `status`, `from_schedule`, `note` (reason shown when cancelled), `updated_at` |
| `course_files` | Notes and recording links | `course_id`, `kind`, `title`, `storage_path` or `url` |
| `announcements` | Course posts | `course_id`, `title`, `body`, `author_id`, `emailed_at` |
| `assignments` | Work to submit | `course_id`, `due_at`, `points`, `allowed_types`, `late_policy`, `published_at` |
| `rubric_criteria` | Rubric rows | `assignment_id`, `label`, `max_points`, `position` |
| `assignment_graders` | Graders on one assignment | `assignment_id`, `grader_id` |
| `submissions` | One per student per assignment | `assignment_id`, `student_id`, `current_version`, `submitted_at`, `is_late`, `status` |
| `submission_files` | Every uploaded file, every version | `submission_id`, `version`, `storage_path`, `file_name`, `size_bytes`, `check_status`, `zip_listing`, `deleted_at` |
| `grades` | Score and feedback | `submission_id`, `score`, `criterion_scores`, `feedback`, `graded_by`, `status` (draft, approved), `approved_by` |
| `grading_holds` | Who is grading a submission now | `submission_id`, `grader_id`, `held_at` |
| `email_outbox` | Emails waiting to send | `to_user_id`, `template`, `data`, `dedupe_key` (unique), `status`, `attempts` |
| `audit_log` | Changes to roles, enrollments, grades, courses and accounts | `actor_id`, `action`, `kind`, `summary`, `at` |
| `app_settings` | **New.** Organization-wide settings, a single row | `retention_days`, `max_upload_mb`, `require_approval` |
| `course_zoom` | **New.** The course's Zoom link, readable only by its instructor and admins | `course_id`, `url` |
| `attendance` | **New.** One row per student per class: present or absent, minutes in Zoom, first join, Join press, source (Zoom, manual, Join press) | `session_id`, `student_id`, `status`, `minutes`, `first_join`, `clicked_at`, `source` |
| `section_seen` | **New.** When each person last opened a course section, for "new" counts | `user_id`, `course_id`, `section`, `seen_at` |

**Why `course_graders` was added.** Version 1.0 attached graders only to individual assignments, so a grader had no place on a course until an assignment existed. The roster lets an instructor attach graders when setting up the course and then choose among them for each assignment. Only accounts that already hold the grader role can be added.

**Why `app_settings` was added.** The prototype's administrator settings screen sets the file retention period (30, 60, 90 or 180 days), the maximum upload size (10, 20 or 50 MB) and whether grades need approval. These values must be read by the database functions themselves, so they are stored in a one-row table rather than in application configuration. In version 1 the grade-approval step always applies and the switch is not shown; the stored flag is reserved for Phase 2.

**Integrity rules held by the database:**

- A student has at most one requested or approved course per domain at a time.
- Approved enrollments never exceed the course's seats; the approval function locks the course row before counting.
- One submission per student per assignment; a new upload adds a version instead of overwriting.
- A grade cannot exceed the assignment's points, and only the course's instructor can move it from draft to approved.
- Deleting an account removes that person's own records and keeps records about others with the name removed (section 10).

Times are stored in UTC and shown in each viewer's time zone.

## 8. Authentication and access control

Sign-in is Google only, through Supabase Auth. Authorization is row-level security on every table, built from a small set of helper functions. Tables have read policies only; every write goes through a Postgres function that checks the caller itself.

### Roles and how they are assigned

| Role | How assigned |
|---|---|
| Student | Default for anyone who signs in with Google without an invitation |
| Instructor, Grader | Accepting an administrator's invitation: single use, seven days, must match the Google email |
| Grader (from student) | An administrator changes an existing student's role, for teaching assistants |
| Administrator | The first administrator is set once in SQL; administrators can promote others; the last administrator cannot be demoted, deactivated or deleted |

A student cannot be made an instructor or administrator directly; those roles are reached only by invitation.

### Helper functions

`is_active()`, `is_admin()`, `teaches(course)`, `instructs(course)`, `grades_assignment(assignment)`, `grades_in(course)`, `enrolled(course)`, `can_see_course_content(course)`, `can_see_student(student)` and `can_see_submission(submission)`. Every helper requires the caller to be active, so a deactivated user's remaining token returns nothing. Deactivation also ends the user's sign-in sessions immediately.

### Read access

| Data | Student | Grader | Instructor | Administrator |
|---|---|---|---|---|
| Names | Own, and their instructors | Students who submitted to their assignments | Students and graders in their courses | All |
| Emails and phones | Own only | No | No | Staff only |
| Courses | Open ones and their own | Ones they grade in | Their own | All |
| Enrollments | Own | No | Their courses | All |
| Sessions, files, published assignments | Approved courses | Courses they grade in | Their courses | All |
| Submissions and files | Own | Their assignments | Their courses | All |
| Grades | Own, approved only | Their assignments | Their courses | All |
| Audit log | No | No | No | All |

### Guarded writes

| Function | Who | Check |
|---|---|---|
| `request_enrollment` | Student | Course open; no other active course in the domain |
| `decide_enrollment` | Course instructor | Seats counted under a row lock |
| `close_course` | Course instructor only | Administrators refused by design; sets file expiry from `app_settings` |
| `add_course_grader` | Course instructor | The email must belong to an existing grader account |
| `upsert_assignment` | Instructor | Chosen graders hold the grader role; the rubric is fixed once work has been graded; a later due date clears late marks on work that is now on time |
| `delete_assignment` | Instructor | Course is open; submissions and grades are deleted with it, and the server removes the uploaded files |
| `begin_submission`, `finish_submission` | Student | Enrolled; deadline and late rule; allowed types; size limit; no executable files; file checks passed |
| `claim_submission` | Grader on the assignment, instructor | No other hold younger than 30 minutes |
| `save_grade` | Grader on the assignment, instructor | Within points; always saved as draft |
| `approve_grades` | Course instructor | Draft to approved; queues one email per student |
| `create_invite`, `resend_invite`, `revoke_invite` | Administrator | One live invitation per email |
| `set_role`, `set_status` | Administrator | Last administrator protected; students cannot become instructors directly |
| `begin_delete_user` | The account owner, or an administrator | Not the last administrator; not an instructor who still has courses |
| `update_settings` | Administrator | Values from the allowed lists |

Administrators have instructor powers in every course through `teaches()`, except closing a course.

**Rationale for row-level security.** A missed filter in one page cannot leak data, and the rules are testable in isolation. The cost is that policies are harder to debug than application code and a slow policy slows every query; each helper is therefore a simple indexed lookup.

## 9. File storage

Files live in private Supabase Storage buckets. Uploads go from the browser to Storage on signed links, and downloads use signed links that expire after 60 seconds. No file has a permanent public address.

| Bucket | Path | Limits |
|---|---|---|
| `submissions` | `<course>/<assignment>/<student>/v<n>/<file_id>-<name>` | Upload size from `app_settings` (20 MB by default); bucket backstop 50 MB |
| `course-files` | `<course>/<file_id>-<name>` | 50 MB (notes and slides) |
| `exports` | `<course>/...` | Generated exports |

Storage policies allow a student to write only to the exact path the server reserved for that upload, and allow reads only where `can_see_submission` or `can_see_course_content` is true.

**Direct upload.** A Vercel function accepts a request body of about 4.5 MB on every plan, so a 20 MB file cannot pass through the server. The server grants the right to upload and checks the stored file afterwards.

**Checks after upload.** The object exists and its size matches. The first bytes match the claimed type: `%PDF` for PDF; `PK` for docx and zip, and a docx must contain `[Content_Types].xml`; notebooks parse as JSON with `nbformat`; csv, py and sql are valid UTF-8. Zip archives are inspected through their table of contents without unpacking; encrypted entries, nested archives, `..` or absolute paths, disallowed types, more than 500 entries or more than 100 MB unpacked are rejected. Executable files (for example exe, msi, dmg, apk, jar, bat) are refused on every assignment, by extension and by file signature. A failed check deletes that version's files and keeps the previous version. Uploads abandoned before they finish are cleared by the daily job after one day.

**Retention.** Closing a course sets `files_expire_on` to the close date plus the retention period (90 days by default). Reminder emails go out 30 and 7 days before. On the day, the daily job deletes the course's submission files and stamps `deleted_at`; grades, feedback and file names are kept.

**Recordings** are links to SMATech's Google Drive or unlisted YouTube. A batch's recordings are about 18 GB, and streaming them from Storage would exhaust the egress allowance quickly.

## 10. Key flows

### Student sign-in

1. "Continue with Google" starts Supabase's Google sign-in.
2. Google returns to `/auth/callback`, which exchanges the one-time code for a session cookie.
3. On the first sign-in, a database trigger creates the profile with the student role and stores the email in `private.contacts`.
4. `proxy.ts` sends anyone without `onboarded_at` to onboarding (name, optional phone, time zone).

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as SMALearn
  participant G as Google
  participant S as Supabase
  B->>A: Continue with Google
  A->>G: OAuth via Supabase
  G->>S: /auth/v1/callback
  S->>A: /auth/callback?code
  A->>S: exchange code for session
  S->>S: first sign-in: trigger creates student profile and contact
  A-->>B: onboarding (first time) or dashboard
```


### Staff invitation

1. An administrator enters an email address and a role (instructor or grader) on **People → Invite**. The server generates a 32-byte random token, stores only its SHA-256 hash with a seven-day expiry, and emails the link directly.
2. If the email cannot be sent, the invitation is still saved and the administrator is shown the link to copy.
3. The invitation page looks up the hash and shows the role, or explains that the link has expired or been used.
4. Before Google sign-in, the token is placed in a short-lived, http-only cookie.
5. The callback calls `accept_invite`, which checks the hash, expiry, used and revoked flags, and that the Google email matches the invitation. It then sets the role and marks the invitation used.
6. A mismatch leaves the person as a student and shows which address the invitation was sent to, partly masked. Resending revokes the previous link.

```mermaid
flowchart TD
  A["Admin: People → Invite<br/>email + role"] --> B["create_invite<br/>store SHA-256 of token, 7 days"]
  B --> C{"Email sent<br/>through Resend?"}
  C -- yes --> D["Invitee opens link"]
  C -- no --> C2["Admin copies link<br/>and sends it"] --> D
  D --> E{"invite_lookup:<br/>valid?"}
  E -- "expired / used / revoked" --> X["Message: ask admin to resend"]
  E -- ok --> F["Continue with Google<br/>token in http-only cookie"]
  F --> G{"accept_invite:<br/>Google email matches?"}
  G -- no --> Y["Stays a student<br/>sees masked invited address"]
  G -- yes --> H["Role set, invite marked used<br/>→ onboarding"]
```


Instructors attach graders to their courses from the course's People tab, choosing among existing grader accounts. New graders are always invited by an administrator first.

### Enrollment

1. A student browses open courses and requests a seat. The request is stored in `enrollments` with status requested.
2. The instructor approves or rejects one or many requests. Approval counts seats under a lock and queues an email to each student.

```mermaid
stateDiagram-v2
  [*] --> requested: student requests
  requested --> withdrawn: student withdraws
  requested --> approved: instructor approves (seat available)
  requested --> rejected: instructor rejects
  approved --> removed: instructor removes
  approved --> [*]: account deleted
```

### Submitting an assignment

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as SMALearn
  participant D as Postgres
  participant S as Storage
  B->>B: check type, size, executables (instant feedback)
  B->>A: beginUpload(files)
  A->>D: begin_submission: enrolled? due date? types? size?
  D-->>A: pending file rows + reserved paths
  A-->>B: one signed upload link per file
  B->>S: PUT file bytes directly
  B->>A: finishUpload
  A->>S: read bytes back
  A->>A: check signature, notebook JSON, UTF-8, zip contents
  A->>D: finish_submission(results)
  alt all files pass
    D-->>B: Submitted (new version current)
  else any file fails
    A->>S: remove this version's files
    D-->>B: which file failed and why, previous version kept
  end
```


### Grading and release

1. A grader chooses a course, then a student, then an assignment. Opening a submission calls `claim_submission`, which takes a hold unless another grader holds one younger than 30 minutes.
2. The grader views the files (notebook cells, code, PDF and zip listings are previewed), scores the rubric and saves. The grade is always a draft.
3. The instructor approves one or many drafts. `approve_grades` marks them approved and queues one email per student.
4. Only then does the grade appear to the student, because the student's read rule on `grades` requires approved status.

```mermaid
flowchart LR
  A["Grader opens submission"] --> B{"Hold by another grader<br/>under 30 min?"}
  B -- yes --> W["Read only; try later"]
  B -- no --> C["claim_submission<br/>hold taken"]
  C --> D["Preview files<br/>score rubric"]
  D --> E["save_grade<br/>status = draft"]
  E --> F["Instructor reviews drafts"]
  F --> G["approve_grades<br/>status = approved"]
  G --> H["Email queued<br/>grade-released"]
  G --> I["Student sees grade"]
```


### Account deletion

1. An administrator chooses **Delete account** on a person in People, or a user chooses **Delete account** in Settings. A warning lists exactly what will be deleted, states that it cannot be undone, and enables the Delete button only after the person types DELETE.
2. `begin_delete_user` checks the request, records it in the audit log, removes any pending invitation for that email, and returns the list of the person's stored files.
3. The server removes those files from Storage and then deletes the sign-in account. Deleting the account deletes the profile, and the database removes or anonymizes related records:

| Records | Result |
|---|---|
| Profile, email and phone | Deleted |
| A student's enrollments, submissions, submitted files and grades | Deleted |
| Grader assignments, course grader roster entries, grading holds | Deleted |
| Grades the person gave or approved, enrollment decisions, announcements, course files they uploaded, invitations they sent | Kept, with the person's name removed |
| Audit log entries | Kept, with the person's name removed |

4. A user who deletes their own account is signed out and returned to the sign-in page.

```mermaid
flowchart TD
  A["Delete account<br/>(People or Settings)"] --> B["Confirm dialog"]
  B --> C{"begin_delete_user checks"}
  C -- "only admin" --> X1["Refused: make another admin first"]
  C -- "instructor with courses" --> X2["Refused: deactivate or hand over courses"]
  C -- "not owner or admin" --> X3["Refused"]
  C -- ok --> D["Audit record, pending invites removed,<br/>list of stored files returned"]
  D --> E["Server removes files from Storage"]
  E --> F["Server deletes sign-in account"]
  F --> G["Database: delete own records,<br/>anonymize records about others"]
  G --> H{"Own account?"}
  H -- yes --> I["Signed out → /login"]
  H -- no --> J["People list refreshed"]
```


The last active administrator cannot be deleted. An instructor who still teaches a course cannot be deleted until the course is removed or handed over; deactivation is available instead.

### Class schedule and sessions

When an instructor creates a course they pick the class days (any of Monday to Sunday), a start time in India time and a length. Every matching day between the start and end dates becomes a session automatically; no class is entered by hand. The instructor can later:

- **Edit the weekly schedule** (Sessions tab, Weekly schedule). Future classes are added or removed to match; cancelled days stay cancelled; classes edited by hand are kept.
- **Cancel classes** on one date or a range (Sessions tab, Cancel classes), with an optional note for students, and put them back the same way.
- **Edit or cancel a single class**, or add an extra one.

Students see the next class as a card at the top of Home and of the course's Home and Sessions tabs: "Starting in 10 minutes" (updating live), "Live now" while it runs, otherwise "Today", "Tomorrow" or the date, with a **Join session** button that opens the Zoom link. A cancelled class in the next two days shows as a red "Session cancelled" card with the instructor's note and no Join button. Times show in the student's own time zone.

Home also has a **Needs your attention** list: overdue assignments that still accept late work, assignments due within three days (Submit), class schedule changes (See sessions), new announcements (Read), new grades (View) and new course content (Open). Nothing is emailed for these.

```mermaid
flowchart LR
  A["Instructor sets days, time, length"] --> B["set_course_schedule"]
  B --> C["Trigger: sync_sessions<br/>adds or removes future classes"]
  D["Instructor cancels a date or range"] --> E["cancel_sessions<br/>status cancelled, note"]
  C --> F["Student Home and Sessions<br/>Join card, red count"]
  E --> F
```

### Attendance from Zoom

```mermaid
sequenceDiagram
  participant J as Hourly job or Sync button
  participant DB as Database
  participant Z as Zoom API
  J->>DB: classes ended 30 min to 3 days ago, not synced
  J->>Z: token (Server-to-Server OAuth)
  J->>Z: past instances of the course meeting
  Z-->>J: occurrence nearest the class start
  J->>Z: participants report (fallback: past participants)
  Z-->>J: name, email, join, leave, duration
  J->>J: match by email then name, merge rejoins
  J->>DB: apply_attendance (service role)
  DB-->>DB: present if minutes at or above threshold, manual marks kept
```

The Zoom keys (`ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`) are server-only. The roster with students' emails and the write of a sync are database functions that only the service role can call. Instructors see attendance by class and by student on the Sessions tab, can press Sync from Zoom, and can mark any student present or absent; a manual mark is never overwritten. People Zoom could not match are listed for the instructor. Attendance shows as a percentage with classes attended out of classes held (for example 80% · 8/10), counting only classes held and recorded, never cancelled ones. Instructors see it per student in the course's People table next to the assignment average. Students have their own Attendance page listing every class (present, absent or cancelled). Administrators have an Attendance page per batch (average, students below 75%) with drill-down to each student's classes, and the Excel export includes attendance sheets. Graders do not see attendance. Pressing Join session is recorded as a fallback signal.

**Rescheduled classes.** Each class the weekly schedule creates remembers its slot in `planned_at`. Moving a class to another date or time keeps it there, and saving the schedule again does not recreate a class in the old slot.

**Home cards for students.** Under the class card, an assignment due within 24 hours shows as a card with Submit. Overdue work that can still be handed in stays as a red card until it is submitted. The class card disappears when the class ends.

**Join window.** Students can join a class only from 10 minutes before it starts (an administrator setting: 5, 10, 15 or 30) until it ends. Before that the card shows a locked "Opens 10 min before start" button; after the end the button disappears. The rule is enforced in the database: the Zoom link lives in `course_zoom`, which students cannot read, and the Join button opens `/join/<class>`, where `join_session` checks the window, records the press, and only then redirects to Zoom. A direct request before the window shows "Joining opens 10 minutes before the class starts." Instructors and administrators get the link at any time. The threshold (50% of the class by default) is an administrator setting.

### Notifications: red counts

A red dot with a number appears on course section tabs and on the course's entry in the sidebar when something needs the person's attention.

| Role | Section | Counts | Clears when |
|---|---|---|---|
| Student | Assignments | Published assignments not yet submitted, posted since the student last opened Assignments | The student opens the tab, or submits |
| Student | Course content | Notes and recording links added since the last visit | The student opens the tab |
| Student | Announcements | Announcements posted since the last visit | The student opens the tab |
| Student | Sessions | Classes in the coming week that were added, moved or cancelled since the last visit (before the first visit: since the student joined) | The student opens the tab |
| Student | Grades | Grades released since the last visit (also shown on the sidebar's Grades item) | The student opens the tab or the Grades page |
| Instructor (and administrator in a course) | People | Join requests waiting for a decision | Each request is approved or rejected |
| Instructor (and administrator in a course) | Grades | Draft grades waiting for approval | The grades are approved |
| Grader | Course in the sidebar | Submissions waiting to be graded | Each one is graded |

Opening a section calls `mark_seen`, which records the time in `section_seen`; counts compare item dates against that time.

### Downloads

Submitted files can be downloaded by the student who sent them, by the assignment's graders and by the course's instructor: the student from the assignment page, staff from the grading page next to the preview. Every download goes through `/files/sub/[id]`, which checks access through row-level security and redirects to a signed link that expires after 60 seconds.

### Gradebook

The instructor's Grades tab is a table of students by assignments. Each submitted cell shows the grade as a badge such as "9 / 10", green at 80% or more, amber from 60%, red below, and outlined while still a draft (or Ungraded) and a **View** button that opens the submission with its files, preview and grade. The same grade badge is used on the student's Grades pages and the submissions list; the Excel export keeps plain numbers. Cells read "Not submitted" before the due date and "Missing" after it.

### Closing a course

The instructor closes the course, which sets `closed_at` and `files_expire_on`. Students can still read their grades and download their files until the files expire.

## 11. Deployment and environments

| Environment | Application | Database | Purpose |
|---|---|---|---|
| Local | `npm run dev` on port 3100 | The SMATech Supabase project, or demonstration mode | Development |
| Staging (planned) | Vercel preview, one per pull request | A separate Supabase staging project | Review and acceptance testing |
| Production | Vercel, from `main` | Supabase production project (Pro, daily backups) | Live users |

Phase 1 currently runs against a single Supabase project. A separate staging project is recommended before go-live so that testing never touches live students.

**Release path.** Pull request, automated checks, preview on staging, migration applied to staging, then on merge the migration is applied to production and Vercel deploys the application. Migrations are additive and backward-compatible.

**Configuration.** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL`, `RESEND_API_KEY`, `EMAIL_FROM` and `CRON_SECRET`, set per environment. Locally they are kept in `.env.local`, which is excluded from version control. The Google OAuth client belongs to SMATech's Google Cloud project and is entered in Supabase; its consent screen must be set to "In production" before launch.

**Infrastructure as code.** Tables, policies, functions and storage buckets are created by migrations, so environments cannot drift apart through dashboard changes. Migrations 0001 to 0010 are applied in order. Two generated one-paste scripts are provided: `supabase/setup-new-project.sql` for a new project (used for production), and `supabase/apply-to-existing-project.sql` for the development project that previously held the older LMS schema.

## 12. Security

| Threat | Mitigation |
|---|---|
| A student reads another student's work or grade | Row-level security on every table and on storage; signed links issued only after the row is readable; automated tests for each access rule |
| A student sees a draft grade | Grades are a separate table; the student rule requires approved status |
| Staff see student emails | Emails live in `private.contacts`, outside the public API; exports exclude them |
| The service role key leaks or is misused | Server only; used by a short list of modules; never sent to the browser; excluded from version control; rotated at handover |
| A malicious upload (zip bomb, disguised script, executable) | Byte-level type check; zip inspection with size and entry limits and no unpacking; executables refused; files are only downloaded, never executed or rendered as HTML |
| A stolen or forwarded invitation link | Single use, seven-day expiry, must match the Google email, stored only as a hash |
| An unauthorized or mistaken account deletion | Only the owner or an administrator; confirmation required; last administrator protected; every deletion recorded in the audit log |
| A forged request to the scheduled job | Requires `CRON_SECRET` |
| Cross-site request forgery on writes | Server Actions check the request origin; the session cookie is SameSite=Lax |
| A deactivated user keeps a valid token | Every helper requires active status; sessions are ended on deactivation |
| An unexpected bill from abuse | Supabase spend cap on; Vercel spend limit and alert set |

**Known limit.** Whoever administers the Supabase account can see all data in its dashboard. The privacy rules protect data inside the portal, not from the account owner. Dashboard membership should be limited to the people who need it.

## 13. Observability and operations

| Signal | Source | Review |
|---|---|---|
| Server errors | Vercel runtime logs; an error tracker is recommended | On alert |
| Database, authentication and storage logs | Supabase dashboard | When investigating |
| Emails stuck or failing | `email_outbox` rows not sent after one hour; count shown on the administrator overview | Daily |
| Uploads failing checks | `submission_files` with rejected status, grouped by reason | Weekly |
| Grading backlog | Submissions without an approved grade seven days after the due date | Instructor dashboard |
| Account changes | Audit log screen (roles, deactivations, deletions) | As needed |
| Storage used | Supabase usage page | Monthly |

**Backups and recovery.** Supabase Pro takes daily database backups. Uploaded files are not included in database backups; this is acceptable because students keep their own copies and files expire. A restore test on staging is recommended before handover.

**Runbook topics for handover:** rotating keys, setting the first administrator, restoring a backup, resending a stuck email, releasing a stuck grading hold and handling a data-deletion request.

## 14. Verification

| Test | Scope | Result (14 December 2026) |
|---|---|---|
| Database flow test (`npm run test:db`) | All migrations applied to an in-process Postgres; invitations, privacy, enrollment, seats, uploads and storage paths, grading holds, approval, audit, resubmission, deactivation, course closing, announcements without email, seen-section privacy, weekly schedule and cancelling, attendance (join presses, server-only sync, manual marks kept, privacy, threshold), outbox permissions, account deletion | 131 checks passed |
| Upgrade test | The combined script applied over the previous LMS schema; existing users kept, administrator restored, demonstration accounts removed | Passed |
| Zoom client test (`npm run test:zoom`) | Zoom faked: meeting ID from the link, double-encoded UUIDs, nearest occurrence, pagination, rate-limit retry, fallback without report access, matching by email then name, overlapping and repeated joins, unmatched list | 21 checks passed |
| Live smoke test (`npm run test:live`) | Run against the SMATech Supabase project as real signed-in users: invitations, enrollment, direct upload to Storage, grading, release, abandoned-upload cleanup and account deletion; cleans up after itself | 27 checks passed |
| Interface walkthrough | Student, grader, instructor and administrator journeys in the browser | Passed |

## 15. Risks and alternatives considered

### Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Phase 1 slips past 31 December | Medium | High | Core flows are built and verified; remaining work is configuration and go-live tasks |
| A row-level security mistake exposes data | Medium | High | Automated tests for every access rule; administrative client limited to a short list of modules |
| Upload checks reject valid work | Medium | Medium | Clear per-file messages; rejection reasons tracked; instructors can choose "Any type" |
| A grader's hold blocks others | Low | Low | Holds expire after 30 minutes; the instructor can release one |
| Emails land in spam | Medium | Medium | SPF and DKIM on SMATech's domain before launch; test with Gmail |
| A deletion removes data that was still needed | Low | Medium | Confirmation step, audit record and protection for the last administrator and active instructors; grades given by staff are kept |
| Accounts remain in a developer's name | Medium | High | SMATech owns every paid account and adds developers as members |

### Alternatives considered

| Decision | Chosen | Alternatives | Reason |
|---|---|---|---|
| Where access rules live | Postgres row-level security and guarded functions | Checks in application code only | A missed check in one page cannot leak data; rules are tested once |
| Backend shape | Next.js Server Components and Actions | A separate API server | One deployable unit; no API layer to keep in step |
| Database and authentication | Supabase | Firebase; Neon with Auth.js; Cloudflare D1 | Postgres with row-level security, Google sign-in and storage under one account |
| Upload path | Browser to Storage on signed links | Through the application server | The ~4.5 MB request limit rules out the server path for 20 MB files |
| Student work storage | Supabase Storage | Google Drive; GitHub | Drive needs per-student sharing and a second sign-in; GitHub was ruled out |
| Email privacy | Separate private table | A column on `profiles` | Row rules cannot hide columns; a separate table makes a leak structurally impossible |
| Grader concurrency | A hold that expires by age | A shared queue; no locking | Matches the course, student, assignment workflow; needs no cleanup job |
| Grader membership | Course roster plus per-assignment selection | Per-assignment only | Graders can be attached before assignments exist |
| Email sending | Outbox table, then Resend | Direct calls only | Survives provider outages and retries without double-sending |
| Invitation email | Sent directly | Through the outbox | The raw token is never stored, so it cannot be queued |
| Account deletion | Delete personal records; anonymize records about others | Soft delete only; full cascade | Honours deletion requests while keeping students' grades intact |

## 16. Decisions on version 1.0 open questions

| Question | Decision |
|---|---|
| Course notes: Google Drive folder or Supabase Storage? | Supabase Storage for notes; links for recordings. |
| Does the earlier Supabase project hold data to import? | No. It held test data. The earlier schema was replaced; existing sign-ins were kept and the administrator restored. |
| Can instructors see student emails? | No. Instructors send one-way messages through the portal with no reply-to address. |
| Is an external error tracker acceptable? | Recommended under SMATech's account; not required for Phase 1. |
| When are the paid accounts created in SMATech's name? | Before go-live, with developers added as members. |

## References

- Approved prototype: `design/prototype/` in the repository
- SMALearn Backend Build Plan, version 2.0
- Repository documentation: `README.md` (setup) and `test-files/README.md` (upload testing)
