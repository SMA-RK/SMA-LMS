import "server-only";
// In-memory stand-in for Supabase, used while no Supabase env is configured.
// Row visibility mirrors the RLS policies and each rpc mirrors the Postgres
// function of the same name in supabase/migrations, so screens behave the same
// against either backend. State lives on globalThis so it survives hot reloads.

import { createHash, randomUUID } from "node:crypto";
import { buildSeed } from "./seed";
import { BLOCKED_EXT } from "../files/check";
import { utcToZoned, zonedToUtc } from "../format";
import { DbError, type Db, type Rpcs, type RpcName } from "./db";
import type { Contact, EmailOutbox, Tables, TableName, Where, Profile } from "./types";

type Store = ReturnType<typeof buildSeed> & { email_outbox: EmailOutbox[] };

const g = globalThis as unknown as { __smelearnMock?: Store };
export function store(): Store {
  if (!g.__smelearnMock) g.__smelearnMock = fresh();
  g.__smelearnMock.section_seen ??= []; // stores made before this table existed
  g.__smelearnMock.attendance ??= [];
  g.__smelearnMock.course_zoom ??= [];
  g.__smelearnMock.student_notes ??= [];
  for (const f of g.__smelearnMock.course_files) f.folder ??= "";
  for (const a of g.__smelearnMock.assignments) a.submit_via ??= "files";
  return g.__smelearnMock;
}
function fresh(): Store {
  const s = buildSeed();
  for (const inv of s.staff_invites) (inv as unknown as { token_hash: string }).token_hash = sha256(s.inviteTokens[inv.id]);
  return { ...s, email_outbox: [] };
}
/** Mirrors private.sync_sessions: keep future scheduled classes in step with the course's weekly schedule. */
function syncSessions(S: Store, courseId: string) {
  const x = S.courses.find((c) => c.id === courseId);
  if (!x || x.status === "closed") return;
  const plan: string[] = [];
  if (x.meet_time && x.meet_days.length) {
    for (let t = Date.parse(x.starts_on + "T00:00:00Z"); t <= Date.parse(x.ends_on + "T00:00:00Z"); t += 86_400_000) {
      const d = new Date(t), dow = d.getUTCDay() || 7;
      if (x.meet_days.includes(dow)) plan.push(zonedToUtc(d.toISOString().slice(0, 10), x.meet_time.slice(0, 5), "Asia/Kolkata"));
    }
  }
  const future = (iso: string) => Date.parse(iso) > Date.now();
  S.sessions = S.sessions.filter((s) => !(s.course_id === courseId && s.from_schedule && future(s.starts_at) && !plan.includes(s.starts_at)));
  for (const p of plan) if (future(p) && !S.sessions.some((s) => s.course_id === courseId && (s.starts_at === p || s.planned_at === p)))
    S.sessions.push({ id: randomUUID(), course_id: courseId, starts_at: p, planned_at: p, topic: "Live class", duration_min: x.meet_duration_min, status: "scheduled", from_schedule: true, note: null, created_at: now(), updated_at: now(), attendance_synced_at: null, zoom_instance: null, zoom_unmatched: [] });
  for (const s of S.sessions) if (s.course_id === courseId && s.from_schedule && future(s.starts_at) && s.duration_min !== x.meet_duration_min) Object.assign(s, { duration_min: x.meet_duration_min, updated_at: now() });
}

export function resetStore() {
  g.__smelearnMock = fresh();
}
export const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

const now = () => new Date().toISOString();
const HOLD_MS = 30 * 60_000;

// ---------------- helpers that mirror the SQL helper functions ----------------
function ctx(uid: string | null) {
  const S = store();
  const me = uid ? S.profiles.find((p) => p.id === uid) : undefined;
  const active = !!me && me.status === "active";
  const isAdmin = active && me!.role === "admin";
  const courseOf = (id: string) => S.courses.find((c) => c.id === id);
  const assignmentOf = (id: string) => S.assignments.find((a) => a.id === id);
  const teaches = (courseId: string) => active && (isAdmin || courseOf(courseId)?.instructor_id === uid);
  const instructs = (courseId: string) => active && courseOf(courseId)?.instructor_id === uid; // admins excluded
  const gradesAssignment = (aid: string) => active && S.assignment_graders.some((x) => x.assignment_id === aid && x.grader_id === uid);
  const gradesIn = (courseId: string) =>
    active && (S.course_graders.some((x) => x.course_id === courseId && x.grader_id === uid) || S.assignments.some((a) => a.course_id === courseId && gradesAssignment(a.id)));
  const enrolled = (courseId: string) => active && S.enrollments.some((e) => e.course_id === courseId && e.student_id === uid && e.status === "approved");
  const canSeeCourseContent = (courseId: string) => teaches(courseId) || gradesIn(courseId) || enrolled(courseId);
  const canSeeStudent = (sid: string) => {
    if (!active) return false;
    if (sid === uid || isAdmin) return true;
    if (S.enrollments.some((e) => e.student_id === sid && teaches(e.course_id))) return true;
    return S.submissions.some((s) => s.student_id === sid && gradesAssignment(s.assignment_id));
  };
  const subOf = (id: string) => S.submissions.find((s) => s.id === id);
  const canSeeSubmission = (subId: string) => {
    const s = subOf(subId);
    if (!s || !active) return false;
    const a = assignmentOf(s.assignment_id)!;
    return s.student_id === uid || gradesAssignment(a.id) || teaches(a.course_id);
  };
  return { S, me, uid, active, isAdmin, courseOf, assignmentOf, teaches, instructs, gradesAssignment, gradesIn, enrolled, canSeeCourseContent, canSeeStudent, subOf, canSeeSubmission };
}
type Ctx = ReturnType<typeof ctx>;

// ---------------- row policies (SELECT) ----------------
const POLICY: { [K in TableName]: (c: Ctx, row: Tables[K]) => boolean } = {
  profiles: (c, p) => c.active && (p.role !== "student" || c.canSeeStudent(p.id)),
  staff_invites: (c) => c.isAdmin,
  domains: (c) => c.active,
  courses: (c, x) => c.active && (c.isAdmin || x.instructor_id === c.uid || c.gradesIn(x.id) || x.status === "open" || x.status === "running" || c.S.enrollments.some((e) => e.course_id === x.id && e.student_id === c.uid)),
  course_graders: (c, x) => c.teaches(x.course_id) || (c.active && x.grader_id === c.uid),
  enrollments: (c, x) => c.active && (x.student_id === c.uid || c.teaches(x.course_id)),
  sessions: (c, x) => c.canSeeCourseContent(x.course_id),
  course_files: (c, x) => c.canSeeCourseContent(x.course_id),
  student_notes: (c, x) => c.active && x.student_id === c.uid,
  announcements: (c, x) => c.canSeeCourseContent(x.course_id),
  assignments: (c, x) => c.teaches(x.course_id) || c.gradesIn(x.course_id) || (c.enrolled(x.course_id) && !!x.published_at),
  rubric_criteria: (c, x) => { const a = c.assignmentOf(x.assignment_id); return !!a && POLICY.assignments(c, a); },
  assignment_graders: (c, x) => c.teaches(c.assignmentOf(x.assignment_id)!.course_id) || (c.active && x.grader_id === c.uid),
  submissions: (c, x) => c.canSeeSubmission(x.id),
  submission_files: (c, x) => c.canSeeSubmission(x.submission_id) && (x.check_status !== "pending" || c.subOf(x.submission_id)?.student_id === c.uid),
  grades: (c, x) => {
    const s = c.subOf(x.submission_id);
    if (!s || !c.active) return false;
    const a = c.assignmentOf(s.assignment_id)!;
    return c.teaches(a.course_id) || c.gradesAssignment(a.id) || (s.student_id === c.uid && x.status === "approved");
  },
  grading_holds: (c, x) => { const s = c.subOf(x.submission_id); if (!s) return false; const a = c.assignmentOf(s.assignment_id)!; return c.teaches(a.course_id) || c.gradesAssignment(a.id); },
  audit_log: (c) => c.isAdmin,
  app_settings: (c) => c.active,
  section_seen: (c, x) => c.active && x.user_id === c.uid,
  course_zoom: (c, x) => c.teaches(x.course_id),
  attendance: (c, x) => (c.active && x.student_id === c.uid) || c.teaches(c.S.sessions.find((s) => s.id === x.session_id)?.course_id ?? ""),
};

function matches<R>(row: R, where?: Where<R>) {
  if (!where) return true;
  for (const k in where) {
    const v = where[k];
    if (v === undefined) continue;
    const rv = row[k as keyof R];
    if (Array.isArray(v) ? !(v as unknown[]).includes(rv) : rv !== v) return false;
  }
  return true;
}
const clone = <T,>(x: T): T => structuredClone(x);

// ---------------- the Db ----------------
export function mockDb(uid: string | null): Db {
  return {
    mode: "mock",
    uid,
    async select(table, where) {
      const c = ctx(uid);
      const rows = (c.S[table] as unknown[]).filter((r) => (POLICY[table] as (c: Ctx, r: unknown) => boolean)(c, r) && matches(r, where as Where<unknown>));
      return clone(rows) as never;
    },
    async rpc(name, args) {
      const fn = RPC[name] as (c: Ctx, a: unknown) => unknown;
      if (!fn) throw new DbError(`Unknown function ${name}`);
      return clone(fn(ctx(uid), args)) as never;
    },
    async myContact() {
      return clone(store().contacts.find((x) => x.user_id === uid) ?? null);
    },
    async staffContacts() {
      const c = ctx(uid);
      if (!c.isAdmin) return [];
      const staff = new Set(c.S.profiles.filter((p) => p.role !== "student").map((p) => p.id));
      return clone(c.S.contacts.filter((x) => staff.has(x.user_id)));
    },
  };
}

// ---------------- writes (mirror the Postgres functions) ----------------
const need = (ok: unknown, msg = "You don’t have permission to do that.") => {
  if (!ok) throw new DbError(msg);
};
const nameOf = (c: Ctx, id: string | null) => c.S.profiles.find((p) => p.id === id)?.full_name ?? "Someone";
function audit(c: Ctx, kind: Tables["audit_log"]["kind"], action: string, summary: string, detail = "") {
  c.S.audit_log.unshift({ id: randomUUID(), actor_id: c.uid, kind, action, summary, detail, at: now() });
}
function queueEmail(c: Ctx, to: { user?: string; email?: string }, template: string, data: Record<string, unknown>, dedupe: string) {
  if (c.S.email_outbox.some((e) => e.dedupe_key === dedupe)) return;
  c.S.email_outbox.push({ id: randomUUID(), to_user_id: to.user ?? null, to_email: to.email ?? null, template, data, dedupe_key: dedupe, status: "queued", created_at: now(), sent_at: null, error: null });
}
const seatsTaken = (c: Ctx, courseId: string) => c.S.enrollments.filter((e) => e.course_id === courseId && e.status === "approved").length;
const activeDomainCourse = (c: Ctx, studentId: string, domainId: string, except?: string) =>
  c.S.enrollments.some((e) => e.student_id === studentId && e.course_id !== except && (e.status === "requested" || e.status === "approved") && c.courseOf(e.course_id)?.domain_id === domainId && c.courseOf(e.course_id)?.status !== "closed");
const plural = (n: number) => `${n} course${n > 1 ? "s" : ""}`;
const isStaffGrader = (p?: Profile) => !!p && p.status === "active" && (p.role === "grader" || p.role === "instructor" || p.role === "admin");

/** A later due date clears "late" on work that is now on time; an earlier one never adds it. */
function dueChanged(c: Ctx, id: string, due: string) {
  for (const s of c.S.submissions) if (s.assignment_id === id && s.is_late && s.submitted_at && Date.parse(s.submitted_at) <= Date.parse(due)) s.is_late = false;
}

const RPC: { [N in RpcName]: (c: Ctx, a: Rpcs[N]["args"]) => Rpcs[N]["result"] } = {
  complete_onboarding(c, a) {
    need(c.active);
    need(a.full_name.trim().length >= 2, "Enter your full name");
    Object.assign(c.me!, { full_name: a.full_name.trim(), time_zone: a.time_zone, onboarded_at: c.me!.onboarded_at ?? now() });
    const ct = c.S.contacts.find((x) => x.user_id === c.uid);
    if (ct) ct.phone = a.phone || null;
  },
  update_profile(c, a) {
    need(c.active);
    if (a.full_name !== undefined) c.me!.full_name = a.full_name;
    if (a.time_zone) c.me!.time_zone = a.time_zone;
    if (a.prefs) c.me!.prefs = { ...c.me!.prefs, ...a.prefs };
  },
  request_enrollment(c, a) {
    need(c.active && c.me!.role === "student", "Only students can request a seat.");
    const course = c.courseOf(a.course_id);
    need(course && course.status === "open", "This course isn’t open for enrollment.");
    need(!activeDomainCourse(c, c.uid!, course!.domain_id), "You’re already taking a course in this subject.");
    need(seatsTaken(c, course!.id) < course!.seats, "This course is full.");
    const ex = c.S.enrollments.find((e) => e.course_id === a.course_id && e.student_id === c.uid);
    if (ex) Object.assign(ex, { status: "requested", requested_at: now(), decided_at: null, decided_by: null });
    else c.S.enrollments.push({ id: randomUUID(), course_id: a.course_id, student_id: c.uid!, status: "requested", requested_at: now(), decided_by: null, decided_at: null });
    audit(c, "enrollments", "enrollments.request", `${nameOf(c, c.uid)} asked to join ${course!.name}`);
  },
  withdraw_request(c, a) {
    const e = c.S.enrollments.find((x) => x.course_id === a.course_id && x.student_id === c.uid && x.status === "requested");
    need(e, "There’s no request to withdraw.");
    e!.status = "withdrawn";
  },
  decide_enrollment(c, a) {
    const rows = c.S.enrollments.filter((e) => a.enrollment_ids.includes(e.id) && e.status === "requested");
    need(rows.length, "Those requests were already handled.");
    const courseId = rows[0].course_id;
    need(rows.every((r) => r.course_id === courseId) && c.teaches(courseId));
    const course = c.courseOf(courseId)!;
    if (a.approve) need(seatsTaken(c, courseId) + rows.length <= course.seats, `Only ${course.seats - seatsTaken(c, courseId)} seats are left.`);
    for (const r of rows) {
      Object.assign(r, { status: a.approve ? "approved" : "rejected", decided_by: c.uid, decided_at: now() });
      queueEmail(c, { user: r.student_id }, a.approve ? "enrollment-approved" : "enrollment-rejected", { course: course.name }, `enrollment:${r.id}:${r.status}`);
    }
    audit(c, "enrollments", a.approve ? "enrollments.approve" : "enrollments.reject", `${nameOf(c, c.uid)} ${a.approve ? "approved" : "declined"} ${rows.length} student${rows.length > 1 ? "s" : ""}`, course.name);
    return rows.length;
  },
  remove_student(c, a) {
    need(c.teaches(a.course_id));
    const e = c.S.enrollments.find((x) => x.course_id === a.course_id && x.student_id === a.student_id && x.status === "approved");
    need(e, "That student isn’t enrolled.");
    e!.status = "removed";
    audit(c, "enrollments", "enrollments.remove", `${nameOf(c, c.uid)} removed ${nameOf(c, a.student_id)}`, c.courseOf(a.course_id)!.name);
  },
  upsert_course(c, a) {
    need(c.active && (c.me!.role === "instructor" || c.isAdmin), "Only instructors can create courses.");
    need(a.name.trim(), "Name the course");
    need(a.seats > 0 && a.seats <= 500, "Enter a number from 1 to 500");
    need(a.ends_on > a.starts_on, "Must be after the start date");
    if (c.S.courses.some((x) => x.id !== a.id && x.name.toLowerCase() === a.name.trim().toLowerCase())) throw new DbError("A course with this name already exists", "name");
    if (a.id) {
      const x = c.courseOf(a.id);
      need(x && c.teaches(x.id));
      Object.assign(x!, { name: a.name.trim(), domain_id: a.domain_id, starts_on: a.starts_on, ends_on: a.ends_on, seats: a.seats, schedule_text: a.schedule_text, description: a.description, status: x!.status === "draft" || x!.status === "open" ? a.status : x!.status });
      syncSessions(c.S, x!.id);
      return x!.id;
    }
    const id = randomUUID();
    c.S.courses.push({ id, name: a.name.trim(), domain_id: a.domain_id, instructor_id: c.uid!, starts_on: a.starts_on, ends_on: a.ends_on, seats: a.seats, schedule_text: a.schedule_text, description: a.description, status: a.status, has_zoom: false, meet_days: [], meet_time: null, meet_duration_min: 90, closed_at: null, files_expire_on: null, created_at: now() });
    audit(c, "courses", "courses.create", `${nameOf(c, c.uid)} created ${a.name.trim()}`);
    return id;
  },
  set_zoom_url(c, a) {
    need(c.teaches(a.course_id));
    need(/^https:\/\/([\w-]+\.)?zoom\.us\/(j|my)\//.test(a.url), "That doesn’t look like a Zoom meeting link");
    const z = c.S.course_zoom.find((x) => x.course_id === a.course_id);
    if (z) z.url = a.url; else c.S.course_zoom.push({ course_id: a.course_id, url: a.url });
    c.courseOf(a.course_id)!.has_zoom = true;
  },
  close_course(c, a) {
    need(c.instructs(a.course_id), "Only the course’s instructor can close it.");
    const x = c.courseOf(a.course_id)!;
    need(x.status !== "closed", "This course is already closed.");
    const days = c.S.app_settings[0].retention_days;
    Object.assign(x, { status: "closed", closed_at: now(), files_expire_on: new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10) });
    audit(c, "courses", "courses.close", `${nameOf(c, c.uid)} closed ${x.name}`);
  },
  upsert_session(c, a) {
    need(c.teaches(a.course_id));
    need(a.topic.trim(), "Give the session a topic");
    if (a.duration_min != null && !(a.duration_min >= 5 && a.duration_min <= 300)) throw new DbError("Enter 5 to 300 minutes", "duration");
    if (a.id) {
      const s = c.S.sessions.find((x) => x.id === a.id && x.course_id === a.course_id);
      need(s);
      Object.assign(s!, { from_schedule: s!.from_schedule && s!.starts_at === a.starts_at, starts_at: a.starts_at, topic: a.topic.trim(), duration_min: a.duration_min ?? s!.duration_min, updated_at: now() });
      return s!.id;
    }
    const id = randomUUID();
    c.S.sessions.push({ id, course_id: a.course_id, starts_at: a.starts_at, topic: a.topic.trim(), duration_min: a.duration_min ?? 90, status: "scheduled", from_schedule: false, planned_at: null, note: null, created_at: now(), updated_at: now(), attendance_synced_at: null, zoom_instance: null, zoom_unmatched: [] });
    return id;
  },
  set_session_status(c, a) {
    const s = c.S.sessions.find((x) => x.id === a.id);
    need(s && c.teaches(s.course_id));
    Object.assign(s!, { status: a.status, updated_at: now(), note: a.status === "scheduled" ? null : s!.note });
  },
  set_course_schedule(c, a) {
    need(c.teaches(a.course_id));
    const x = c.courseOf(a.course_id)!;
    need(x.status !== "closed", "This course is closed.");
    if (!a.days.length || a.days.some((d) => d < 1 || d > 7)) throw new DbError("Pick at least one day", "days");
    if (!a.time) throw new DbError("Pick a start time", "time");
    if (!(a.duration_min >= 5 && a.duration_min <= 300)) throw new DbError("Enter 5 to 300 minutes", "duration");
    Object.assign(x, { meet_days: [...new Set(a.days)].sort(), meet_time: a.time, meet_duration_min: a.duration_min, schedule_text: a.schedule_text.trim().slice(0, 120) });
    syncSessions(c.S, x.id);
    return c.S.sessions.filter((s) => s.course_id === x.id && s.from_schedule && Date.parse(s.starts_at) > Date.now()).length;
  },
  cancel_sessions(c, a) {
    need(c.teaches(a.course_id));
    if (!a.from) throw new DbError("Pick a date", "from");
    const to = a.to || a.from;
    if (to < a.from) throw new DbError("The end date must be on or after the start date", "to");
    const want = a.cancel ? "cancelled" : "scheduled";
    let n = 0;
    for (const s of c.S.sessions) {
      const d = utcToZoned(s.starts_at, "Asia/Kolkata").ymd;
      if (s.course_id !== a.course_id || d < a.from || d > to || s.status === want) continue;
      Object.assign(s, { status: want, note: a.cancel ? (a.note?.trim().slice(0, 200) || null) : null, updated_at: now() });
      n++;
    }
    return n;
  },
  add_course_file(c, a) {
    need(c.teaches(a.course_id));
    if (a.kind === "recording") need(a.url && /^https:\/\//.test(a.url), "Paste a Google Drive or YouTube link");
    const folder = (a.folder ?? "").replace(/^\/+|\/+$/g, "");
    need(folder.length <= 300 && !/(^|\/)\.{1,2}(\/|$)/.test(folder) && !/(\/\/|\\)/.test(folder), "That folder name can’t be used.");
    const id = randomUUID();
    c.S.course_files.unshift({ id, course_id: a.course_id, kind: a.kind, title: a.title, url: a.url ?? null, storage_path: a.storage_path ?? null, size_bytes: a.size_bytes ?? null, uploaded_by: c.uid!, created_at: now(), folder });
    return id;
  },
  /** Mirrors public.remove_course_folder (0012). */
  remove_course_folder(c, a) {
    need(c.teaches(a.course_id));
    need(a.folder, "Pick a folder.");
    const inIt = (f: { course_id: string; folder: string }) => f.course_id === a.course_id && (f.folder === a.folder || f.folder.startsWith(a.folder + "/"));
    const paths = c.S.course_files.filter(inIt).flatMap((f) => (f.storage_path ? [f.storage_path] : []));
    c.S.course_files = c.S.course_files.filter((f) => !inIt(f));
    return paths;
  },
  /** Mirrors public.add_student_note (0012): the student's own file in a course they're in. */
  add_student_note(c, a) {
    need(c.enrolled(a.course_id), "You’re not enrolled in this course.");
    need(c.courseOf(a.course_id)!.status !== "closed", "This course is closed.");
    need(a.storage_path.startsWith(`${c.uid}/${a.course_id}/`));
    need(a.title.trim() && a.size_bytes > 0, "That file is empty.");
    need(a.size_bytes <= 50 * 1_048_576, `${a.title} is over 50 MB`);
    need(!BLOCKED_EXT.has((a.title.split(".").pop() || "").toLowerCase()), `${a.title}: programs can’t be uploaded`);
    const id = randomUUID();
    c.S.student_notes.unshift({ id, course_id: a.course_id, student_id: c.uid!, title: a.title.trim(), storage_path: a.storage_path, size_bytes: a.size_bytes, created_at: now() });
    return id;
  },
  remove_student_note(c, a) {
    need(c.active);
    const n = c.S.student_notes.find((x) => x.id === a.id && x.student_id === c.uid);
    need(n, "That note is already gone.");
    c.S.student_notes = c.S.student_notes.filter((x) => x !== n);
    return n!.storage_path;
  },
  /** Mirrors public.submit_link (0012): a GitHub repository link instead of files. */
  submit_link(c, a) {
    const x = c.assignmentOf(a.assignment_id);
    need(x && x.published_at && c.enrolled(x.course_id), "You’re not enrolled in this course.");
    need(x!.submit_via === "github", "This assignment takes files, not a link.");
    need(c.courseOf(x!.course_id)!.status !== "closed", "This course is closed.");
    const late = Date.now() > Date.parse(x!.due_at);
    need(!(late && x!.late_policy === "block"), "Submissions are closed for this assignment.");
    let sub = c.S.submissions.find((s) => s.assignment_id === x!.id && s.student_id === c.uid);
    need(!(late && sub && sub.current_version > 0), "The due date has passed, so your link can’t be changed.");
    const url = a.url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
    if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(url)) throw new DbError("Paste your repository’s link, like https://github.com/you/project", "url");
    if (!sub) { sub = { id: randomUUID(), assignment_id: x!.id, student_id: c.uid!, current_version: 0, submitted_at: null, is_late: false, status: "checking" }; c.S.submissions.push(sub); }
    Object.assign(sub, { current_version: Math.max(sub.current_version, 1), submitted_at: now(), is_late: late, status: "submitted", repo_url: url });
    c.S.grades = c.S.grades.filter((g) => !(g.submission_id === sub!.id && g.status === "draft"));
  },
  remove_course_file(c, a) {
    const i = c.S.course_files.findIndex((x) => x.id === a.id);
    need(i >= 0 && c.teaches(c.S.course_files[i].course_id));
    c.S.course_files.splice(i, 1);
  },
  post_announcement(c, a) {
    need(c.teaches(a.course_id));
    need(a.title.trim() && a.body.trim(), "Add a title and a message");
    const id = randomUUID();
    c.S.announcements.unshift({ id, course_id: a.course_id, title: a.title.trim(), body: a.body.trim(), author_id: c.uid!, created_at: now(), emailed_at: null });
    return id;
  },
  delete_announcement(c, a) {
    const i = c.S.announcements.findIndex((x) => x.id === a.id);
    need(i >= 0 && c.teaches(c.S.announcements[i].course_id));
    c.S.announcements.splice(i, 1);
  },
  add_course_grader(c, a) {
    need(c.teaches(a.course_id));
    const email = a.email.trim().toLowerCase();
    need(/^\S+@\S+\.\S+$/.test(email), "Enter an email like name@gmail.com");
    const ct = c.S.contacts.find((x) => x.email.toLowerCase() === email);
    const p = ct && c.S.profiles.find((x) => x.id === ct.user_id);
    // Only an admin invites staff. Instructors pick from existing graders.
    if (!p) throw new DbError("No grader has that email yet. Ask an admin to invite them from People first.", "email");
    need(isStaffGrader(p), p.role === "student" ? "This person is a student. An admin can make them a grader first." : "This account is deactivated.");
    if (c.S.course_graders.some((x) => x.course_id === a.course_id && x.grader_id === p.id)) throw new DbError("Already a grader on this course", "email");
    c.S.course_graders.push({ course_id: a.course_id, grader_id: p.id });
    audit(c, "roles", "graders.add", `${nameOf(c, c.uid)} added ${p.full_name} as a grader`, c.courseOf(a.course_id)!.name);
    return { name: p.full_name, invited: false };
  },
  remove_course_grader(c, a) {
    need(c.teaches(a.course_id));
    c.S.course_graders = c.S.course_graders.filter((x) => !(x.course_id === a.course_id && x.grader_id === a.grader_id));
    const aids = new Set(c.S.assignments.filter((x) => x.course_id === a.course_id).map((x) => x.id));
    c.S.assignment_graders = c.S.assignment_graders.filter((x) => !(aids.has(x.assignment_id) && x.grader_id === a.grader_id));
  },
  upsert_assignment(c, a) {
    need(c.teaches(a.course_id));
    need(a.title.trim(), "Give it a title");
    need(!isNaN(Date.parse(a.due_at)), "Pick a due date");
    need(a.max_upload_mb == null || [10, 20, 50].includes(a.max_upload_mb), "Pick 10, 20 or 50 MB");
    const via = a.submit_via ?? "files";
    need(a.rubric.length && a.rubric.every((r) => r.label.trim() && r.max_points > 0), "Each rubric line needs a name and points");
    const allowed = new Set(c.S.course_graders.filter((x) => x.course_id === a.course_id).map((x) => x.grader_id));
    need(a.graders.every((gid) => allowed.has(gid) && isStaffGrader(c.S.profiles.find((p) => p.id === gid))), "Pick graders who are on this course.");
    const points = a.rubric.reduce((s, r) => s + r.max_points, 0);
    let id = a.id, same = false;
    if (id) {
      const x = c.assignmentOf(id);
      need(x && x.course_id === a.course_id);
      need(c.courseOf(a.course_id)!.status !== "closed", "This course is closed.");
      need(via === x!.submit_via || !c.S.submissions.some((s) => s.assignment_id === id && s.current_version > 0), "Students have already handed it in, so how they hand it in can’t change.");
      const key = (rs: { label: string; max_points: number }[]) => JSON.stringify(rs.map((r) => [r.label.trim(), Number(r.max_points)]));
      same = key(a.rubric) === key(c.S.rubric_criteria.filter((r) => r.assignment_id === id).sort((p, q) => p.position - q.position));
      need(same || !c.S.submissions.some((s) => s.assignment_id === id && c.S.grades.some((g) => g.submission_id === s.id)), "The rubric can’t change once work has been graded.");
      Object.assign(x!, { title: a.title.trim(), instructions: a.instructions, due_at: a.due_at, points, allowed_types: a.allowed_types, late_policy: a.late_policy, max_upload_mb: a.max_upload_mb ?? null, submit_via: via, published_at: x!.published_at ?? (a.publish ? now() : null) });
      dueChanged(c, id, a.due_at);
      if (!same) c.S.rubric_criteria = c.S.rubric_criteria.filter((r) => r.assignment_id !== id);
    } else {
      id = randomUUID();
      c.S.assignments.push({ id, course_id: a.course_id, title: a.title.trim(), instructions: a.instructions, due_at: a.due_at, points, allowed_types: a.allowed_types, late_policy: a.late_policy, max_upload_mb: a.max_upload_mb ?? null, submit_via: via, published_at: a.publish ? now() : null, created_at: now() });
    }
    if (!same) a.rubric.forEach((r, i) => c.S.rubric_criteria.push({ id: `${id}-r${i + 1}`, assignment_id: id!, label: r.label.trim(), max_points: r.max_points, position: i }));
    c.S.assignment_graders = c.S.assignment_graders.filter((x) => x.assignment_id !== id);
    a.graders.forEach((gid) => c.S.assignment_graders.push({ assignment_id: id!, grader_id: gid }));
    if (a.id) audit(c, "courses", "assignments.update", `${nameOf(c, c.uid)} edited ${a.title.trim()}`, c.courseOf(a.course_id)!.name);
    else if (a.publish) audit(c, "courses", "assignments.publish", `${nameOf(c, c.uid)} published ${a.title.trim()}`, c.courseOf(a.course_id)!.name);
    return id!;
  },
  delete_assignment(c, a) {
    const x = c.assignmentOf(a.id);
    need(x && c.teaches(x.course_id));
    const course = c.courseOf(x!.course_id)!;
    need(course.status !== "closed", "This course is closed.");
    const S = c.S, subs = new Set(S.submissions.filter((s) => s.assignment_id === a.id).map((s) => s.id));
    const n = S.submissions.filter((s) => subs.has(s.id) && s.current_version > 0).length;
    const paths = S.submission_files.filter((f) => subs.has(f.submission_id) && !f.deleted_at).map((f) => f.storage_path);
    S.grades = S.grades.filter((g) => !subs.has(g.submission_id));
    S.grading_holds = S.grading_holds.filter((h) => !subs.has(h.submission_id));
    S.submission_files = S.submission_files.filter((f) => !subs.has(f.submission_id));
    S.submissions = S.submissions.filter((s) => !subs.has(s.id));
    S.rubric_criteria = S.rubric_criteria.filter((r) => r.assignment_id !== a.id);
    S.assignment_graders = S.assignment_graders.filter((g) => g.assignment_id !== a.id);
    S.assignments = S.assignments.filter((y) => y.id !== a.id);
    audit(c, "courses", "assignments.delete", `${nameOf(c, c.uid)} deleted ${x!.title}`, `${course.name} · ${n} submission${n === 1 ? "" : "s"}`);
    return paths;
  },
  set_assignment_graders(c, a) {
    const x = c.assignmentOf(a.assignment_id);
    need(x && c.teaches(x.course_id));
    const allowed = new Set(c.S.course_graders.filter((g) => g.course_id === x!.course_id).map((g) => g.grader_id));
    need(a.graders.every((gid) => allowed.has(gid)), "Pick graders who are on this course.");
    c.S.assignment_graders = c.S.assignment_graders.filter((g) => g.assignment_id !== a.assignment_id);
    a.graders.forEach((gid) => c.S.assignment_graders.push({ assignment_id: a.assignment_id, grader_id: gid }));
    audit(c, "roles", "graders.change", `${nameOf(c, c.uid)} changed graders`, x!.title);
  },
  begin_submission(c, a) {
    const x = c.assignmentOf(a.assignment_id);
    need(x && x.published_at && c.enrolled(x.course_id), "You’re not enrolled in this course.");
    need(x!.submit_via === "files", "This assignment takes a GitHub link, not files.");
    need(c.courseOf(x!.course_id)!.status !== "closed", "This course is closed.");
    const late = Date.now() > Date.parse(x!.due_at);
    need(!(late && x!.late_policy === "block"), "Submissions are closed for this assignment.");
    need(!(late && c.S.submissions.some((s) => s.assignment_id === x!.id && s.student_id === c.uid && s.current_version > 0)), "The due date has passed, so your submission can’t be changed.");
    need(a.files.length > 0 && a.files.length <= 50, "Add between 1 and 50 files.");
    const maxMb = x!.max_upload_mb ?? c.S.app_settings[0].max_upload_mb;
    const max = maxMb * 1_048_576;
    for (const f of a.files) {
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      need(!x!.allowed_types.length || x!.allowed_types.includes(ext), `${f.name}: this assignment takes ${x!.allowed_types.map((t) => "." + t).join(", ")}`);
      need(!BLOCKED_EXT.has(ext), `${f.name}: programs can’t be uploaded`);
      need(f.size > 0, `${f.name} is empty`);
      need(f.size <= max, `${f.name} is over ${maxMb} MB`);
    }
    let sub = c.S.submissions.find((s) => s.assignment_id === x!.id && s.student_id === c.uid);
    if (!sub) {
      sub = { id: randomUUID(), assignment_id: x!.id, student_id: c.uid!, current_version: 0, submitted_at: null, is_late: false, status: "checking" };
      c.S.submissions.push(sub);
    }
    const version = Math.max(sub.current_version, ...c.S.submission_files.filter((f) => f.submission_id === sub!.id).map((f) => f.version)) + 1;
    const files = a.files.map((f) => {
      const id = randomUUID();
      const safe = f.name.replace(/[^\w.\-]+/g, "_").slice(-120);
      const storage_path = `${x!.course_id}/${x!.id}/${c.uid}/v${version}/${id}-${safe}`;
      c.S.submission_files.push({ id, submission_id: sub!.id, version, storage_path, file_name: f.name, file_type: (f.name.split(".").pop() || "").toLowerCase(), size_bytes: f.size, check_status: "pending", check_note: null, zip_listing: null, deleted_at: null, created_at: now() });
      return { id, storage_path, name: f.name };
    });
    return { submission_id: sub.id, version, files };
  },
  /** Mirrors public.withdraw_submission (0011): own submission, before the due date, nothing graded. */
  withdraw_submission(c, a) {
    const x = c.assignmentOf(a.assignment_id);
    need(x && c.enrolled(x.course_id), "You’re not enrolled in this course.");
    need(c.courseOf(x!.course_id)!.status !== "closed", "This course is closed.");
    const sub = c.S.submissions.find((s) => s.assignment_id === x!.id && s.student_id === c.uid);
    need(sub && sub.current_version > 0, "There’s nothing to delete.");
    need(Date.now() <= Date.parse(x!.due_at), "The due date has passed, so your submission can’t be deleted.");
    need(!c.S.grades.some((g) => g.submission_id === sub!.id), "It’s already being graded, so it can’t be deleted.");
    const paths = c.S.submission_files.filter((f) => f.submission_id === sub!.id && !f.deleted_at).map((f) => f.storage_path);
    c.S.submission_files = c.S.submission_files.filter((f) => f.submission_id !== sub!.id);
    c.S.grading_holds = c.S.grading_holds.filter((h) => h.submission_id !== sub!.id);
    c.S.submissions = c.S.submissions.filter((s) => s.id !== sub!.id);
    audit(c, "courses", "submissions.withdraw", `${nameOf(c, c.uid)} deleted their submission for ${x!.title}`, `${c.courseOf(x!.course_id)!.name} · ${paths.length} file${paths.length === 1 ? "" : "s"}`);
    return paths;
  },
  finish_submission(c, a) {
    const sub = c.subOf(a.submission_id);
    need(sub && sub.student_id === c.uid);
    const files = c.S.submission_files.filter((f) => f.submission_id === sub!.id && f.version === a.version);
    for (const ch of a.checks) {
      const f = files.find((x) => x.id === ch.file_id);
      if (f) Object.assign(f, { check_status: ch.ok ? "ok" : "rejected", check_note: ch.note, zip_listing: ch.zip_listing });
    }
    const ok = files.length > 0 && files.every((f) => f.check_status === "ok");
    if (!ok) {
      c.S.submission_files = c.S.submission_files.filter((f) => !(f.submission_id === sub!.id && f.version === a.version && f.check_status !== "rejected"));
      if (!sub!.current_version) sub!.status = "rejected";
      return { ok: false };
    }
    const x = c.assignmentOf(sub!.assignment_id)!;
    Object.assign(sub!, { current_version: a.version, submitted_at: now(), is_late: Date.now() > Date.parse(x.due_at), status: "submitted" });
    // a resubmission reopens grading: drop any draft, keep approved grades until regraded
    c.S.grades = c.S.grades.filter((g) => !(g.submission_id === sub!.id && g.status === "draft"));
    return { ok: true };
  },
  claim_submission(c, a) {
    const sub = c.subOf(a.submission_id);
    need(sub);
    const x = c.assignmentOf(sub!.assignment_id)!;
    need(c.gradesAssignment(x.id) || c.teaches(x.course_id));
    const h = c.S.grading_holds.find((y) => y.submission_id === sub!.id);
    if (h && h.grader_id !== c.uid && Date.now() - Date.parse(h.held_at) < HOLD_MS) return { ok: false, held_by: nameOf(c, h.grader_id) };
    if (c.teaches(x.course_id) && !c.gradesAssignment(x.id)) return { ok: true, held_by: null }; // instructors look without taking a hold
    c.S.grading_holds = c.S.grading_holds.filter((y) => y.grader_id !== c.uid && y.submission_id !== sub!.id);
    c.S.grading_holds.push({ submission_id: sub!.id, grader_id: c.uid!, held_at: now() });
    return { ok: true, held_by: null };
  },
  release_hold(c, a) {
    const sub = c.subOf(a.submission_id);
    need(sub);
    const x = c.assignmentOf(sub!.assignment_id)!;
    c.S.grading_holds = c.S.grading_holds.filter((y) => !(y.submission_id === a.submission_id && (y.grader_id === c.uid || c.teaches(x.course_id))));
  },
  save_grade(c, a) {
    const sub = c.subOf(a.submission_id);
    need(sub && sub.status === "submitted", "This submission isn’t ready to grade.");
    const x = c.assignmentOf(sub!.assignment_id)!;
    need(c.gradesAssignment(x.id) || c.teaches(x.course_id));
    const h = c.S.grading_holds.find((y) => y.submission_id === sub!.id);
    need(!(h && h.grader_id !== c.uid && Date.now() - Date.parse(h.held_at) < HOLD_MS && !c.teaches(x.course_id)), `${nameOf(c, h?.grader_id ?? null)} is grading this right now.`);
    const crit = c.S.rubric_criteria.filter((r) => r.assignment_id === x.id);
    for (const r of crit) {
      const v = a.criterion_scores[r.id];
      need(Number.isFinite(v) && v >= 0 && v <= r.max_points, `${r.label}: enter 0 to ${r.max_points}`);
    }
    const score = crit.reduce((s, r) => s + a.criterion_scores[r.id], 0);
    need(score <= x.points, "The total is over the assignment’s points.");
    const ex = c.S.grades.find((y) => y.submission_id === sub!.id);
    const before = ex ? ex.score : null;
    if (ex) Object.assign(ex, { score, criterion_scores: a.criterion_scores, feedback: a.feedback, graded_by: c.uid, graded_at: now(), status: "draft", approved_by: null, approved_at: null });
    else c.S.grades.push({ id: randomUUID(), submission_id: sub!.id, score, criterion_scores: a.criterion_scores, feedback: a.feedback, graded_by: c.uid!, graded_at: now(), status: "draft", approved_by: null, approved_at: null });
    c.S.grading_holds = c.S.grading_holds.filter((y) => y.submission_id !== sub!.id);
    const who = nameOf(c, sub!.student_id);
    audit(c, "grades", "grades.save", before !== null && before !== score ? `${nameOf(c, c.uid)} changed ${who}’s grade ${before} → ${score}` : `${nameOf(c, c.uid)} graded ${who}`, `${x.title} · draft`);
  },
  approve_grades(c, a) {
    let n = 0;
    const titles = new Set<string>();
    for (const sid of a.submission_ids) {
      const sub = c.subOf(sid);
      if (!sub) continue;
      const x = c.assignmentOf(sub.assignment_id)!;
      need(c.teaches(x.course_id), "Only the course’s instructor can release grades.");
      const g = c.S.grades.find((y) => y.submission_id === sid && y.status === "draft");
      if (!g) continue;
      Object.assign(g, { status: "approved", approved_by: c.uid, approved_at: now() });
      queueEmail(c, { user: sub.student_id }, "grade-released", { assignment: x.title }, `grade-released:${sid}:${g.approved_at}`);
      titles.add(x.title);
      n++;
    }
    need(n, "There were no draft grades to approve.");
    audit(c, "grades", "grades.approve", `${nameOf(c, c.uid)} approved ${n} grade${n > 1 ? "s" : ""}`, [...titles].join(", "));
    return n;
  },
  message_student(c, a) {
    need(c.teaches(a.course_id));
    need(a.body.trim(), "Write a message");
    queueEmail(c, { user: a.student_id }, "instructor-message", { from: nameOf(c, c.uid), body: a.body, course: c.courseOf(a.course_id)?.name }, `msg:${randomUUID()}`);
  },
  create_invite(c, a) {
    need(c.isAdmin);
    const email = a.email.trim().toLowerCase();
    need(/^\S+@\S+\.\S+$/.test(email), "Enter an email like name@gmail.com");
    const ct = c.S.contacts.find((x) => x.email.toLowerCase() === email);
    if (ct) {
      const p = c.S.profiles.find((x) => x.id === ct.user_id)!;
      throw new DbError(p.role === "student" ? "This is a student. Open them in People to make them a grader." : "This person already has an account", "email");
    }
    if (c.S.staff_invites.some((i) => i.email === email && !i.used_at && !i.revoked_at && Date.parse(i.expires_at) > Date.now()))
      throw new DbError("Already invited. Open them in People to resend the link.", "email");
    const id = randomUUID();
    const inv = { id, email, role: a.role, invited_by: c.uid!, created_at: now(), expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), used_at: null, revoked_at: null, token_hash: a.token_hash };
    c.S.staff_invites.push(inv);
    audit(c, "roles", "invites.create", `${nameOf(c, c.uid)} invited ${email} as ${a.role}`);
    return id;
  },
  resend_invite(c, a) {
    need(c.isAdmin);
    const old = c.S.staff_invites.find((i) => i.id === a.invite_id);
    need(old && !old.used_at, "That invite was already used.");
    old!.revoked_at = now();
    const id = randomUUID();
    c.S.staff_invites.push({ id, email: old!.email, role: old!.role, invited_by: c.uid!, created_at: now(), expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), used_at: null, revoked_at: null, token_hash: a.token_hash } as never);
  },
  revoke_invite(c, a) {
    need(c.isAdmin);
    const i = c.S.staff_invites.find((x) => x.id === a.invite_id);
    need(i);
    i!.revoked_at = now();
  },
  set_role(c, a) {
    need(c.isAdmin);
    const p = c.S.profiles.find((x) => x.id === a.user_id);
    need(p);
    if (p!.role === "admin" && a.role !== "admin") need(c.S.profiles.filter((x) => x.role === "admin" && x.status === "active").length > 1, "You can’t demote the last admin.");
    need(!(p!.role === "student" && (a.role === "instructor" || a.role === "admin")), "Instructors and admins join by invite. A student can be made a grader.");
    const before = p!.role;
    p!.role = a.role;
    audit(c, "roles", "roles.set", `${nameOf(c, c.uid)} changed ${p!.full_name} from ${before} to ${a.role}`);
  },
  set_status(c, a) {
    need(c.isAdmin);
    const p = c.S.profiles.find((x) => x.id === a.user_id);
    need(p);
    if (a.status === "deactivated" && p!.role === "admin") need(c.S.profiles.filter((x) => x.role === "admin" && x.status === "active").length > 1, "You can’t deactivate the last admin.");
    p!.status = a.status;
    audit(c, "roles", a.status === "active" ? "users.reactivate" : "users.deactivate", `${nameOf(c, c.uid)} ${a.status === "active" ? "reactivated" : "deactivated"} ${p!.full_name}`);
  },
  begin_delete_user(c, a) {
    const self = a.user_id === c.uid;
    need(c.active && (self || c.isAdmin));
    const p = c.S.profiles.find((x) => x.id === a.user_id);
    need(p, "That account is already gone.");
    if (p!.role === "admin") need(c.S.profiles.some((x) => x.role === "admin" && x.status === "active" && x.id !== p!.id), "This is the only admin. Make someone else an admin first.");
    const n = c.S.courses.filter((x) => x.instructor_id === p!.id).length;
    need(!n, self ? `You teach ${plural(n)}. Ask your admin to delete or hand them over first.` : `${p!.full_name} teaches ${plural(n)}. Deactivate them instead, or remove those courses first.`);
    const email = c.S.contacts.find((x) => x.user_id === p!.id)?.email?.toLowerCase();
    const subs = new Set(c.S.submissions.filter((s) => s.student_id === p!.id).map((s) => s.id));
    const paths = c.S.submission_files.filter((f) => subs.has(f.submission_id)).map((f) => f.storage_path);
    c.S.staff_invites = c.S.staff_invites.filter((i) => i.email.toLowerCase() !== email);
    audit(c, "roles", "users.delete", self ? `${p!.full_name} deleted their account` : `${nameOf(c, c.uid)} deleted ${p!.full_name}’s account`, p!.role[0].toUpperCase() + p!.role.slice(1));
    return { paths, note_paths: c.S.student_notes.filter((n) => n.student_id === p!.id).map((n) => n.storage_path), name: p!.full_name };
  },
  join_session(c, a) {
    const s = c.S.sessions.find((x) => x.id === a.session_id);
    need(s && (c.teaches(s.course_id) || c.enrolled(s.course_id)));
    const url = c.S.course_zoom.find((x) => x.course_id === s!.course_id)?.url;
    need(url, "The Zoom link isn’t posted yet.");
    if (c.teaches(s!.course_id)) return url!;
    const open = c.S.app_settings[0].join_open_min, start = Date.parse(s!.starts_at);
    need(s!.status === "scheduled", "This class was cancelled.");
    need(Date.now() >= start - open * 60_000, `Joining opens ${open} minutes before the class starts.`);
    need(Date.now() <= start + s!.duration_min * 60_000, "This class has ended.");
    const row = c.S.attendance.find((x) => x.session_id === a.session_id && x.student_id === c.uid);
    if (row) row.clicked_at ??= now();
    else c.S.attendance.push({ session_id: a.session_id, student_id: c.uid!, status: null, minutes: 0, first_join: null, clicked_at: now(), source: "click", updated_at: now() });
    return url!;
  },
  set_join_window(c, a) {
    need(c.isAdmin);
    need([5, 10, 15, 30].includes(a.min), "Pick one of the listed values");
    c.S.app_settings[0].join_open_min = a.min;
    audit(c, "courses", "settings.update", `${nameOf(c, c.uid)} changed portal settings`, `Students can join ${a.min} minutes before class`);
  },
  set_attendance(c, a) {
    const s = c.S.sessions.find((x) => x.id === a.session_id);
    need(s && c.teaches(s.course_id));
    need(c.S.enrollments.some((e) => e.course_id === s!.course_id && e.student_id === a.student_id && e.status === "approved"), "That student isn’t in this course.");
    const row = c.S.attendance.find((x) => x.session_id === a.session_id && x.student_id === a.student_id);
    if (row) Object.assign(row, { status: a.status, source: "manual", updated_at: now() });
    else c.S.attendance.push({ session_id: a.session_id, student_id: a.student_id, status: a.status, minutes: 0, first_join: null, clicked_at: null, source: "manual", updated_at: now() });
  },
  set_attendance_threshold(c, a) {
    need(c.isAdmin);
    need([25, 50, 60, 75, 90].includes(a.pct), "Pick one of the listed values");
    c.S.app_settings[0].attendance_min_pct = a.pct;
    audit(c, "courses", "settings.update", `${nameOf(c, c.uid)} changed portal settings`, `Attendance threshold ${a.pct}%`);
  },
  // In the demo the instructor runs these (the server runs them in production).
  attendance_roster(c, a) {
    const s = c.S.sessions.find((x) => x.id === a.session_id);
    need(s && c.teaches(s.course_id));
    return c.S.enrollments.filter((e) => e.course_id === s!.course_id && e.status === "approved").map((e) => ({
      student_id: e.student_id, full_name: c.S.profiles.find((p) => p.id === e.student_id)?.full_name ?? "", email: c.S.contacts.find((x) => x.user_id === e.student_id)?.email ?? "",
    }));
  },
  apply_attendance(c, a) {
    const s = c.S.sessions.find((x) => x.id === a.session_id);
    need(s && c.teaches(s.course_id));
    const base = a.class_min && a.class_min > 0 ? Math.min(a.class_min, s!.duration_min) : s!.duration_min; // mirrors 0014
    const needMin = Math.max(1, Math.ceil((base * c.S.app_settings[0].attendance_min_pct) / 100));
    let n = 0;
    for (const e of c.S.enrollments.filter((x) => x.course_id === s!.course_id && x.status === "approved")) {
      const r = a.rows.find((x) => x.student_id === e.student_id);
      const minutes = r?.minutes ?? 0, status = minutes >= needMin ? "present" : "absent";
      const row = c.S.attendance.find((x) => x.session_id === s!.id && x.student_id === e.student_id);
      if (row) Object.assign(row, { minutes, first_join: r?.first_join ?? null, updated_at: now(), ...(row.source === "manual" ? {} : { status, source: "zoom" }) });
      else c.S.attendance.push({ session_id: s!.id, student_id: e.student_id, status, minutes, first_join: r?.first_join ?? null, clicked_at: null, source: "zoom", updated_at: now() });
      n++;
    }
    Object.assign(s!, { attendance_synced_at: now(), zoom_instance: a.instance, zoom_unmatched: a.unmatched });
    return n;
  },
  mark_seen(c, a) {
    need(c.canSeeCourseContent(a.course_id));
    for (const section of a.sections) {
      const row = c.S.section_seen.find((x) => x.user_id === c.uid && x.course_id === a.course_id && x.section === section);
      if (row) row.seen_at = now(); else c.S.section_seen.push({ user_id: c.uid!, course_id: a.course_id, section, seen_at: now() });
    }
  },
  update_settings(c, a) {
    need(c.isAdmin);
    const s = c.S.app_settings[0];
    if (a.retention_days) s.retention_days = a.retention_days;
    if (a.max_upload_mb) s.max_upload_mb = a.max_upload_mb;
    if (a.require_approval !== undefined) s.require_approval = a.require_approval;
    audit(c, "courses", "settings.update", `${nameOf(c, c.uid)} changed portal settings`, a.retention_days ? `Upload retention ${a.retention_days} days` : a.max_upload_mb ? `Max file size ${a.max_upload_mb} MB` : `Grade approval ${a.require_approval ? "on" : "off"}`);
  },
  invite_lookup(c, a) {
    const i = c.S.staff_invites.find((x) => (x as unknown as { token_hash?: string }).token_hash === a.token_hash);
    if (!i) return null;
    const state = i.used_at ? "used" : i.revoked_at ? "revoked" : Date.parse(i.expires_at) < Date.now() ? "expired" : "ok";
    return { email: i.email, role: i.role, inviter: nameOf(c, i.invited_by), expires_at: i.expires_at, state };
  },
  seat_counts(c, a) {
    return a.course_ids.filter((id) => { const x = c.courseOf(id); return x && POLICY.courses(c, x); }).map((id) => ({ course_id: id, taken: seatsTaken(c, id) }));
  },
  outbox_stuck_count(c) {
    need(c.isAdmin);
    return c.S.email_outbox.filter((e) => e.status !== "sent" && Date.now() - Date.parse(e.created_at) > 3600_000).length;
  },
};

// ---------------- mock-only: sign-in, invites, storage ----------------
export const MOCK_PERSONAS = { student: "u-emily-chen", grader: "u-arjun-mehta", instructor: "u-priya-raman", admin: "u-meera-joshi" } as const;

/** What the auth callback does with the admin client: check the invite and set the role. */
export function mockAcceptInvite(token: string, email: string): { ok: true; userId: string } | { ok: false; reason: string } {
  const S = store();
  const inv = S.staff_invites.find((x) => (x as unknown as { token_hash?: string }).token_hash === sha256(token));
  if (!inv || inv.used_at || inv.revoked_at || Date.parse(inv.expires_at) < Date.now()) return { ok: false, reason: "This invite no longer works." };
  if (inv.email.toLowerCase() !== email.toLowerCase()) return { ok: false, reason: `This invite was sent to ${inv.email[0]}•••@${inv.email.split("@")[1]}. Sign in with that account.` };
  // Google gives a display name; here we guess one from the email. Onboarding lets them fix it.
  const name = inv.email.split("@")[0].split(/[._-]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  const id = "u-" + randomUUID();
  S.profiles.push({ id, full_name: name, role: inv.role, status: "active", time_zone: "Asia/Kolkata", onboarded_at: null, prefs: { daily: true }, created_at: now() });
  S.contacts.push({ user_id: id, email: inv.email, phone: null });
  inv.used_at = now();
  S.audit_log.unshift({ id: randomUUID(), actor_id: id, kind: "roles", action: "invites.accept", summary: `${name} accepted the invite as ${inv.role}`, detail: "", at: now() });
  return { ok: true, userId: id };
}

/** What deleting the auth user does in Postgres: cascades and set-nulls (0004_delete_accounts.sql). */
export function mockDeleteUser(id: string) {
  const S = store();
  const subs = new Set(S.submissions.filter((s) => s.student_id === id).map((s) => s.id));
  S.submissions = S.submissions.filter((s) => !subs.has(s.id));
  S.submission_files = S.submission_files.filter((f) => !subs.has(f.submission_id));
  S.grades = S.grades.filter((g) => !subs.has(g.submission_id));
  S.grading_holds = S.grading_holds.filter((h) => !subs.has(h.submission_id) && h.grader_id !== id);
  S.enrollments = S.enrollments.filter((e) => e.student_id !== id);
  S.course_graders = S.course_graders.filter((g) => g.grader_id !== id);
  S.assignment_graders = S.assignment_graders.filter((g) => g.grader_id !== id);
  for (const g of S.grades) { if (g.graded_by === id) g.graded_by = null; if (g.approved_by === id) g.approved_by = null; }
  for (const e of S.enrollments) if (e.decided_by === id) e.decided_by = null;
  for (const a of S.announcements) if (a.author_id === id) a.author_id = null;
  for (const l of S.audit_log) if (l.actor_id === id) l.actor_id = null;
  S.contacts = S.contacts.filter((c) => c.user_id !== id);
  S.section_seen = S.section_seen.filter((x) => x.user_id !== id);
  S.attendance = S.attendance.filter((x) => x.student_id !== id);
  S.student_notes = S.student_notes.filter((x) => x.student_id !== id);
  S.profiles = S.profiles.filter((p) => p.id !== id);
}

export function mockBlobs() {
  return store().blobs as unknown as Record<string, string | Buffer>;
}
export function mockContacts(): Contact[] {
  return store().contacts;
}
