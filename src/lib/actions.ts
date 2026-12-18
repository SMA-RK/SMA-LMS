"use server";
// Every write in the app. Each action validates its input, calls one guarded
// Postgres function (or its mock twin), and refreshes the pages that show it.
// Permission checks live in those functions, not here.

import { randomBytes, createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb, DbError, isMock, DEMO_COOKIE } from "./data";
import { getViewer } from "./queries";
import { checkFile } from "./files/check";
import { readObject, removeObjects, signedUploadUrl } from "./storage";
import { COURSE_TZ, scheduleText, shiftSlot, utcToZoned, validTz, zonedToUtc } from "./format";
import { flushOutbox, inviteLink, sendInviteEmail } from "./email";
import type { UploadIntent } from "./data/types";

export type Result = { ok: true; message?: string; data?: unknown } | { ok: false; error: string; field?: string };

async function run(fn: () => Promise<string | void | { message?: string; data?: unknown }>): Promise<Result> {
  try {
    const r = await fn();
    revalidatePath("/", "layout");
    after(() => flushOutbox().catch((e) => console.error("flushOutbox", e)));
    return typeof r === "string" ? { ok: true, message: r } : { ok: true, ...(r || {}) };
  } catch (e) {
    if (e instanceof DbError) return { ok: false, error: e.message, field: e.field };
    if (e && typeof e === "object" && "digest" in e) throw e; // redirect()
    console.error(e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const fail = (msg: string, field?: string): never => {
  throw new DbError(msg, field);
};

// ---------------- sign-in (mock) and onboarding ----------------
/** Mock mode only: "Continue with Google" signs in as the demo student. */
export async function mockSignIn(as: "student" | "grader" | "instructor" | "admin" = "student") {
  if (!isMock()) return;
  const { MOCK_PERSONAS } = await import("./data/mock");
  (await cookies()).set(DEMO_COOKIE, MOCK_PERSONAS[as], { httpOnly: true, sameSite: "lax", path: "/" });
  revalidatePath("/", "layout");
}
export async function mockReset() {
  if (!isMock()) return;
  const { resetStore } = await import("./data/mock");
  resetStore();
  (await cookies()).delete(DEMO_COOKIE);
  revalidatePath("/", "layout");
}
/** Mock mode only: accept a staff invite as if Google returned the invited email. */
export async function mockAcceptInviteAction(token: string): Promise<Result> {
  if (!isMock()) return { ok: false, error: "Not available" };
  const { mockAcceptInvite, sha256, store } = await import("./data/mock");
  const inv = store().staff_invites.find((i) => (i as unknown as { token_hash: string }).token_hash === sha256(token));
  const r = mockAcceptInvite(token, inv?.email ?? "");
  if (!r.ok) return { ok: false, error: r.reason };
  (await cookies()).set(DEMO_COOKIE, r.userId, { httpOnly: true, sameSite: "lax", path: "/" });
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function completeOnboarding(f: FormData): Promise<Result> {
  const name = str(f, "name"), phone = str(f, "phone");
  if (name.length < 2) return { ok: false, error: "Enter your full name", field: "name" };
  if (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) return { ok: false, error: "Use digits, spaces or a leading +", field: "phone" };
  return run(async () => {
    await (await getDb()).rpc("complete_onboarding", { full_name: name, phone: phone || null, time_zone: validTz(str(f, "tz")) ?? (await myTz()) });
    return { message: "You’re all set", data: "/" };
  });
}

/** The zone the viewer's forms are shown in (their device's), so typed dates and times mean what they saw. */
async function myTz() { return (await getViewer())?.time_zone ?? COURSE_TZ; }

export async function updateTimeZone(raw: string) {
  return run(async () => {
    const tz = validTz(raw);
    if (!tz) fail("That isn't a time zone");
    await (await getDb()).rpc("update_profile", { time_zone: tz! });
    return "Saved. Times now show in your time zone.";
  });
}
export async function updatePrefs(prefs: { gradeMail?: boolean; remind?: "0" | "15" | "60"; daily?: boolean }) {
  return run(async () => {
    await (await getDb()).rpc("update_profile", { prefs });
    return "Saved";
  });
}

export async function signOut() {
  if (isMock()) (await cookies()).delete(DEMO_COOKIE);
  else {
    const { createClient } = await import("./supabase/server");
    await (await createClient()).auth.signOut();
  }
  redirect("/login");
}

// ---------------- enrollment ----------------
export async function requestEnrollment(courseId: string) {
  return run(async () => {
    await (await getDb()).rpc("request_enrollment", { course_id: courseId });
    return "Request sent. Your instructor approves it.";
  });
}
export async function withdrawRequest(courseId: string) {
  return run(async () => {
    await (await getDb()).rpc("withdraw_request", { course_id: courseId });
    return "Request withdrawn";
  });
}
export async function decideEnrollment(ids: string[], approve: boolean) {
  return run(async () => {
    const n = await (await getDb()).rpc("decide_enrollment", { enrollment_ids: ids, approve });
    return approve ? `Approved ${n}. They can see the course now.` : `Declined ${n}. They’ve been told kindly by email.`;
  });
}
export async function removeStudent(courseId: string, studentId: string) {
  return run(async () => {
    await (await getDb()).rpc("remove_student", { course_id: courseId, student_id: studentId });
    return "Student removed. Their submissions and grades are kept.";
  });
}

// ---------------- courses ----------------
export async function createCourse(f: FormData): Promise<Result> {
  return run(async () => {
    const seats = Number(str(f, "seats"));
    if (!str(f, "name")) fail("Name the course", "name");
    if (!(seats > 0 && seats <= 500)) fail("Enter a number from 1 to 500", "seats");
    if (str(f, "ends_on") <= str(f, "starts_on")) fail("Must be after the start date", "ends_on");
    const sch = readSchedule(f, await myTz());
    const db = await getDb();
    const id = await db.rpc("upsert_course", {
      name: str(f, "name"), domain_id: str(f, "domain_id"), starts_on: str(f, "starts_on"), ends_on: str(f, "ends_on"), seats,
      schedule_text: sch.schedule_text, description: str(f, "description"), status: str(f, "status") === "draft" ? "draft" : "open",
    });
    const n = await db.rpc("set_course_schedule", { course_id: id, ...sch });
    return { message: `${str(f, "name")} created with ${n} classes. Add a Zoom link next.`, data: `/courses/${id}/sessions` };
  });
}
/** Days, time and length from a ScheduleFields form. */
function readSchedule(f: FormData, tz: string) {
  const days = f.getAll("days").map(Number).filter((d) => d >= 1 && d <= 7);
  const time = str(f, "time"), duration_min = Number(str(f, "duration") || 90);
  if (!days.length) fail("Pick at least one day", "days");
  if (!(Number.isInteger(duration_min) && duration_min >= 5 && duration_min <= 300)) fail("Enter 5 to 300 minutes", "duration");
  if (!/^\d{2}:\d{2}$/.test(time)) fail("Pick a start time", "time");
  // The form is filled in the viewer's own zone; the course keeps its weekly slot in IST.
  const ist = shiftSlot(days, time, tz, COURSE_TZ);
  return { days: ist.days, time: ist.time, duration_min, schedule_text: scheduleText(ist.days, ist.time) };
}
export async function setCourseSchedule(courseId: string, f: FormData) {
  return run(async () => {
    const n = await (await getDb()).rpc("set_course_schedule", { course_id: courseId, ...readSchedule(f, await myTz()) });
    return `Schedule saved. ${n === 1 ? "1 upcoming class is" : `${n} upcoming classes are`} on the calendar.`;
  });
}
/** Cancel, or put back, every class on one date or a range of dates. */
export async function cancelSessions(courseId: string, f: FormData) {
  return run(async () => {
    const from = str(f, "from"), to = str(f, "to") || null, cancel = str(f, "mode") !== "restore";
    if (!from) fail("Pick a date", "from");
    if (to && to < from) fail("The end date must be on or after the start date", "to");
    const db = await getDb();
    // The dates are the viewer's own calendar days. The database counts class days in IST, so move each
    // date to the IST date of that day's class (9:30 PM IST on the 25th is 10 AM Central on the 25th).
    const tz = await myTz();
    const [c] = await db.select("courses", { id: courseId });
    const toIst = (d: string) => {
      if (!c?.meet_time || tz === COURSE_TZ) return d;
      const local = utcToZoned(zonedToUtc(utcToZoned(new Date().toISOString(), COURSE_TZ).ymd, c.meet_time.slice(0, 5), COURSE_TZ), tz).hhmm;
      return utcToZoned(zonedToUtc(d, local, tz), COURSE_TZ).ymd;
    };
    const n = await db.rpc("cancel_sessions", { course_id: courseId, from: toIst(from), to: to ? toIst(to) : null, cancel, note: str(f, "note") || null });
    if (!n) return cancel ? "No scheduled classes on those dates." : "No cancelled classes on those dates.";
    return cancel ? `${n === 1 ? "1 class" : `${n} classes`} cancelled. Students see it on Home and Sessions.` : `${n === 1 ? "1 class is" : `${n} classes are`} back on.`;
  });
}
export async function setZoomUrl(courseId: string, f: FormData) {
  return run(async () => {
    const url = str(f, "url");
    if (!/^https:\/\/([\w-]+\.)?zoom\.us\/(j|my)\//.test(url)) fail("That doesn’t look like a Zoom meeting link", "url");
    await (await getDb()).rpc("set_zoom_url", { course_id: courseId, url });
    return "Zoom link saved. Students see it straight away.";
  });
}
export async function closeCourse(courseId: string) {
  return run(async () => {
    await (await getDb()).rpc("close_course", { course_id: courseId });
    return "Course closed";
  });
}

export async function saveSession(courseId: string, sessionId: string | null, f: FormData) {
  return run(async () => {
    const topic = str(f, "topic");
    if (!topic) fail("Give the session a topic", "topic");
    const date = str(f, "date"), time = str(f, "time");
    if (!date || !time) fail("Pick a date and time", "date");
    const duration = Number(str(f, "duration") || 0);
    if (str(f, "duration") && !(Number.isInteger(duration) && duration >= 5 && duration <= 300)) fail("Enter 5 to 300 minutes", "duration");
    await (await getDb()).rpc("upsert_session", { id: sessionId ?? undefined, course_id: courseId, topic, starts_at: zonedToUtc(date, time, await myTz()), duration_min: duration || undefined });
    return sessionId ? "Session updated. Students see the change on Home and Sessions." : "Session added";
  });
}
export async function setSessionStatus(id: string, status: "scheduled" | "cancelled") {
  return run(async () => {
    await (await getDb()).rpc("set_session_status", { id, status });
    return status === "cancelled" ? "Session cancelled. Students see it on Home and Sessions." : "Session is back on";
  });
}

// ---------------- attendance ----------------
// Join presses are recorded by join_session (see /join/[id]) only when joining is allowed.
export async function setAttendance(sessionId: string, studentId: string, status: "present" | "absent") {
  return run(async () => {
    await (await getDb()).rpc("set_attendance", { session_id: sessionId, student_id: studentId, status });
    return status === "present" ? "Marked present" : "Marked absent";
  });
}
export async function setJoinWindow(min: number) {
  return run(async () => {
    await (await getDb()).rpc("set_join_window", { min });
    return `Students can now join ${min} minutes before class.`;
  });
}
export async function setAttendanceThreshold(pct: number) {
  return run(async () => {
    await (await getDb()).rpc("set_attendance_threshold", { pct });
    return `Students now count as present after ${pct}% of a class.`;
  });
}
/** Pull this class's participants from Zoom now (also done automatically after each class). */
export async function syncAttendance(sessionId: string) {
  return run(async () => {
    const v = await getViewer();
    const db = await getDb();
    const [s] = await db.select("sessions", { id: sessionId });
    const [c] = s ? await db.select("courses", { id: s.course_id }) : [];
    if (!v || !s || !c || !(c.instructor_id === v.id || v.role === "admin")) fail("You don’t have permission to do that.");
    const { syncSession, liveDeps } = await import("./attendance");
    const { ZoomError } = await import("./zoom");
    try {
      if (isMock()) {
        const { demoParticipants } = await import("./data/demo-zoom");
        return await syncSession(sessionId, {
          session: async () => ({ ...s, zoom_url: (await db.select("course_zoom", { course_id: c.id }))[0]?.url ?? null }),
          roster: (id) => db.rpc("attendance_roster", { session_id: id }),
          minPct: async () => (await db.select("app_settings"))[0]?.attendance_min_pct ?? 50,
          apply: (id, rows, unmatched, instance, classMin) => db.rpc("apply_attendance", { session_id: id, rows, unmatched, instance, class_min: classMin ?? undefined }),
          participants: async (_m, startsAt) => demoParticipants(await db.rpc("attendance_roster", { session_id: sessionId }), startsAt, s.duration_min),
        });
      }
      return await syncSession(sessionId, await liveDeps());
    } catch (e) {
      if (e instanceof ZoomError) fail(e.message);
      throw e;
    }
  });
}

// ---------------- course files ----------------
export async function beginCourseFile(courseId: string, file: UploadIntent): Promise<Result> {
  return run(async () => {
    if (file.size > 50 * 1_048_576) fail(`${file.name} is over 50 MB. Share big files as a link.`);
    const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-120);
    const path = `${courseId}/${randomBytes(8).toString("hex")}-${safe}`;
    return { data: { path, url: await signedUploadUrl("course-files", path) } };
  });
}
/** "Week 1//Slides/" → "Week 1/Slides". Refuses names that climb out of the course (".."). */
function cleanFolder(folder: string) {
  const parts = folder.split(/[\\/]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.some((p) => p === "." || p === "..") || parts.join("/").length > 300) fail("That folder name can’t be used.");
  return parts.join("/");
}
export async function finishCourseFile(courseId: string, file: UploadIntent, path: string, folder = "") {
  return run(async () => {
    const bytes = await readObject("course-files", path);
    if (!bytes || bytes.length !== file.size) fail(`${file.name} didn’t upload. Try again.`);
    const dir = cleanFolder(folder);
    await (await getDb()).rpc("add_course_file", { course_id: courseId, kind: "note", title: file.name, storage_path: path, size_bytes: file.size, ...(dir ? { folder: dir } : {}) });
    return `${file.name} uploaded. Students can open it now.`;
  });
}
/** Removes a folder of course content and everything in it. */
export async function removeCourseFolder(courseId: string, folder: string) {
  return run(async () => {
    const paths = await (await getDb()).rpc("remove_course_folder", { course_id: courseId, folder });
    for (let i = 0; i < paths.length; i += 500) await removeObjects("course-files", paths.slice(i, i + 500));
    return `Removed ${folder.split("/").pop()} and everything in it`;
  });
}

// ---------------- a student's own notes ----------------
export async function beginNote(courseId: string, file: UploadIntent): Promise<Result> {
  return run(async () => {
    const me = await getViewer();
    if (!me) fail("Sign in first.");
    if (file.size > 50 * 1_048_576) fail(`${file.name} is over 50 MB.`);
    if (!file.size) fail(`${file.name} is empty.`);
    const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-120);
    const path = `${me!.id}/${courseId}/${randomBytes(8).toString("hex")}-${safe}`;
    return { data: { path, url: await signedUploadUrl("notes", path) } };
  });
}
export async function finishNote(courseId: string, file: UploadIntent, path: string, dir = "") {
  return run(async () => {
    // A note picked inside a folder keeps the folder in its title ("Week 1/summary.pdf").
    const title = dir ? `${dir}/${file.name}` : file.name;
    if (title.length > 300 || /(^|\/)\.\.?(\/|$)/.test(title)) fail("That file or folder name can’t be used.");
    const bytes = await readObject("notes", path);
    if (!bytes || bytes.length !== file.size) fail(`${file.name} didn’t upload. Try again.`);
    const check = checkFile(file.name, bytes!, file.size);
    if (!check.ok && /Programs/.test(check.note ?? "")) { await removeObjects("notes", [path]); fail(`${file.name}: programs can’t be uploaded`); }
    await (await getDb()).rpc("add_student_note", { course_id: courseId, title, storage_path: path, size_bytes: file.size });
    return `${file.name} saved to your notes`;
  });
}
export async function removeNote(id: string) {
  return run(async () => {
    const path = await (await getDb()).rpc("remove_student_note", { id });
    await removeObjects("notes", [path]);
    return "Note deleted";
  });
}

/** A GitHub assignment: hand in (or change) the repository link. */
export async function submitLink(assignmentId: string, f: FormData) {
  return run(async () => {
    await (await getDb()).rpc("submit_link", { assignment_id: assignmentId, url: str(f, "url") });
    return "Link handed in. Keep pushing to it; your grader looks at it after the due date.";
  });
}
export async function addRecordingLink(courseId: string, f: FormData) {
  return run(async () => {
    const url = str(f, "url"), title = str(f, "title");
    if (!title) fail("Give the recording a title", "title");
    if (!/^https:\/\/(drive\.google\.com|docs\.google\.com|(www\.)?youtube\.com|youtu\.be)\//.test(url)) fail("Paste a Google Drive or YouTube link", "url");
    await (await getDb()).rpc("add_course_file", { course_id: courseId, kind: "recording", title, url });
    return "Recording link added";
  });
}
export async function removeCourseFile(id: string) {
  return run(async () => {
    const db = await getDb();
    const [f] = await db.select("course_files", { id });
    await db.rpc("remove_course_file", { id });
    if (f?.storage_path) await removeObjects("course-files", [f.storage_path]);
    return `Removed ${f?.title ?? "file"}`;
  });
}

// ---------------- announcements & messages ----------------
export async function postAnnouncement(courseId: string, f: FormData) {
  return run(async () => {
    if (!str(f, "title")) fail("Add a title", "title");
    if (!str(f, "body")) fail("Write a message", "body");
    await (await getDb()).rpc("post_announcement", { course_id: courseId, title: str(f, "title"), body: str(f, "body") });
    return "Posted and emailed to students";
  });
}
export async function deleteAnnouncement(id: string) {
  return run(async () => {
    await (await getDb()).rpc("delete_announcement", { id });
    return "Announcement deleted";
  });
}
export async function messageStudent(courseId: string, studentId: string, f: FormData) {
  return run(async () => {
    if (!str(f, "body")) fail("Write a message", "body");
    await (await getDb()).rpc("message_student", { course_id: courseId, student_id: studentId, body: str(f, "body") });
    return "Sent. Their email address stays private.";
  });
}

// ---------------- graders & assignments ----------------
export async function addCourseGrader(courseId: string, f: FormData) {
  return run(async () => {
    const r = await (await getDb()).rpc("add_course_grader", { course_id: courseId, email: str(f, "email") });
    return `${r.name} added`;
  });
}
export async function removeCourseGrader(courseId: string, graderId: string) {
  return run(async () => {
    await (await getDb()).rpc("remove_course_grader", { course_id: courseId, grader_id: graderId });
    return "Grader removed. Their drafts stay for you to approve.";
  });
}
export async function saveAssignment(input: {
  id?: string; courseId: string; title: string; instructions: string; dueDate: string; dueTime: string; lateBlock: boolean;
  types: string[]; graders: string[]; rubric: { label: string; max_points: number }[]; maxMb?: number | null; submitVia?: "files" | "github";
}): Promise<Result> {
  return run(async () => {
    if (!input.title.trim()) fail("Give it a title", "title");
    if (!input.dueDate) fail("Pick a due date", "due");
    if (!input.types.length) fail("Pick at least one type, or Any type", "types");
    if (!input.rubric.length || input.rubric.some((r) => !r.label.trim() || !(r.max_points > 0))) fail("Each rubric line needs a name and points", "rubric");
    const id = await (await getDb()).rpc("upsert_assignment", {
      id: input.id, course_id: input.courseId, title: input.title, instructions: input.instructions, due_at: zonedToUtc(input.dueDate, input.dueTime || "23:59", await myTz()),
      allowed_types: input.types.includes("any") ? [] : input.types, late_policy: input.lateBlock ? "block" : "accept", graders: input.graders, rubric: input.rubric, publish: true,
      // Only sent when set, so saving still works on a database without migration 0011.
      ...(input.maxMb ? { max_upload_mb: input.maxMb } : {}),
      ...(input.submitVia === "github" ? { submit_via: "github" as const } : input.id ? { submit_via: "files" as const } : {}),
    });
    return { message: input.id ? "Assignment updated" : "Published. Students have been emailed.", data: id };
  });
}
/** Deletes the assignment and its submissions, then the uploaded files. Returns the course's Assignments tab. */
export async function deleteAssignment(id: string, courseId: string): Promise<Result> {
  return run(async () => {
    const paths = await (await getDb()).rpc("delete_assignment", { id });
    try {
      if (isMock()) await removeObjects("submissions", paths);
      else if (paths.length) {
        const { createAdminClient } = await import("./supabase/admin");
        const sb = createAdminClient();
        for (let i = 0; i < paths.length; i += 500) {
          const { error } = await sb.storage.from("submissions").remove(paths.slice(i, i + 500));
          if (error) throw error;
        }
      }
    } catch (e) { console.error("deleteAssignment: files left in storage", id, e); }
    return { message: "Assignment deleted", data: `/courses/${courseId}/assignments` };
  });
}
export async function setAssignmentGraders(assignmentId: string, graders: string[]) {
  return run(async () => {
    await (await getDb()).rpc("set_assignment_graders", { assignment_id: assignmentId, graders });
    return "Graders updated";
  });
}

// ---------------- submissions (direct-to-storage upload) ----------------
export async function beginUpload(assignmentId: string, files: UploadIntent[]): Promise<Result> {
  return run(async () => {
    const r = await (await getDb()).rpc("begin_submission", { assignment_id: assignmentId, files });
    const uploads = await Promise.all(r.files.map(async (f) => ({ ...f, url: await signedUploadUrl("submissions", f.storage_path) })));
    return { data: { submissionId: r.submission_id, version: r.version, uploads } };
  });
}
export async function finishUpload(submissionId: string, version: number, sizes: Record<string, number>): Promise<Result> {
  return run(async () => {
    const db = await getDb();
    const files = await db.select("submission_files", { submission_id: submissionId, version });
    const checks = await Promise.all(files.map(async (f) => {
      const bytes = await readObject("submissions", f.storage_path);
      const r = bytes ? checkFile(f.file_name, bytes, sizes[f.id] ?? f.size_bytes) : { ok: false, note: "The upload didn’t finish. Try again.", zip_listing: null };
      return { file_id: f.id, ...r, name: f.file_name };
    }));
    const res = await db.rpc("finish_submission", { submission_id: submissionId, version, checks: checks.map(({ name: _n, ...c }) => c) });
    if (!res.ok) {
      await removeObjects("submissions", files.map((f) => f.storage_path));
      const bad = checks.find((c) => !c.ok);
      fail(`${bad?.name}: ${(bad?.note ?? "this file failed a check").replace(/\.$/, "")}. Your earlier submission is unchanged.`);
    }
    return version > 1 ? "Submission replaced. Your earlier files are kept in its history." : "Submitted. You can replace your files until the due date.";
  });
}

/** A student deletes their own submission before the due date; the database function enforces the rules. */
export async function withdrawSubmission(assignmentId: string): Promise<Result> {
  return run(async () => {
    const paths = await (await getDb()).rpc("withdraw_submission", { assignment_id: assignmentId });
    try {
      if (isMock()) await removeObjects("submissions", paths);
      else if (paths.length) {
        // Students may not delete checked files themselves (Storage policy), so the server does it.
        const { createAdminClient } = await import("./supabase/admin");
        const { error } = await createAdminClient().storage.from("submissions").remove(paths);
        if (error) throw error;
      }
    } catch (e) { console.error("withdrawSubmission: files left in storage", assignmentId, e); }
    return "Submission deleted. You can submit again until the due date.";
  });
}

// ---------------- grading ----------------
export async function claimSubmission(submissionId: string) {
  return (await getDb()).rpc("claim_submission", { submission_id: submissionId });
}
export async function releaseHold(submissionId: string) {
  return run(async () => {
    await (await getDb()).rpc("release_hold", { submission_id: submissionId });
  });
}
export async function saveGrade(submissionId: string, scores: Record<string, number>, feedback: string, release: boolean): Promise<Result> {
  return run(async () => {
    const db = await getDb();
    await db.rpc("save_grade", { submission_id: submissionId, criterion_scores: scores, feedback });
    if (release) {
      await db.rpc("approve_grades", { submission_ids: [submissionId] });
      return "Released. The student has been emailed.";
    }
    return "Sent for approval";
  });
}
export async function approveGrades(submissionIds: string[]) {
  return run(async () => {
    const n = await (await getDb()).rpc("approve_grades", { submission_ids: submissionIds });
    return `Released ${n} grade${n === 1 ? "" : "s"}. Students have been emailed.`;
  });
}

// ---------------- admin ----------------
const newToken = () => {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token).digest("hex") };
};
async function emailInvite(email: string, role: string, token: string) {
  const me = await getViewer();
  const r = await sendInviteEmail(email, role, me?.full_name ?? "Your admin", inviteLink(token));
  return r.ok ? null : r.error;
}
export async function inviteStaff(f: FormData): Promise<Result> {
  return run(async () => {
    const email = str(f, "email").toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) fail("Enter an email like name@gmail.com", "email");
    const role = str(f, "role") === "grader" ? "grader" : "instructor";
    const { token, hash } = newToken();
    await (await getDb()).rpc("create_invite", { email, role, token_hash: hash });
    const err = await emailInvite(email, role, token);
    if (err) return { message: `Invite saved, but the email didn’t send (${err}). Copy the link instead.`, data: inviteLink(token) };
    return { message: `Invite sent to ${email}. The link works for 7 days.`, data: isMock() ? `/invite/${token}` : undefined };
  });
}
export async function resendInvite(inviteId: string) {
  return run(async () => {
    const db = await getDb();
    const [inv] = await db.select("staff_invites", { id: inviteId });
    if (!inv) fail("That invite is gone.");
    const { token, hash } = newToken();
    await db.rpc("resend_invite", { invite_id: inviteId, token_hash: hash });
    const err = await emailInvite(inv.email, inv.role, token);
    if (err) return { message: `New link made, but the email didn’t send (${err}). Copy the link instead.`, data: inviteLink(token) };
    return { message: "New link sent. The old one no longer works.", data: isMock() ? `/invite/${token}` : undefined };
  });
}
export async function revokeInvite(inviteId: string) {
  return run(async () => {
    await (await getDb()).rpc("revoke_invite", { invite_id: inviteId });
    return "Invite cancelled";
  });
}
export async function setRole(userId: string, f: FormData) {
  return run(async () => {
    const role = str(f, "role") as "student" | "grader" | "instructor" | "admin";
    await (await getDb()).rpc("set_role", { user_id: userId, role });
    return "Role updated";
  });
}
export async function setStatus(userId: string, status: "active" | "deactivated") {
  return run(async () => {
    await (await getDb()).rpc("set_status", { user_id: userId, status });
    return status === "active" ? "They can sign in again" : "Deactivated. They’re signed out everywhere.";
  });
}
/** Delete an account: your own (from Settings) or, as an admin, anyone's (from People). */
export async function deleteAccount(userId?: string): Promise<Result> {
  const me = await getViewer();
  if (!me) return { ok: false, error: "Sign in first." };
  const id = userId ?? me.id;
  const r = await run(async () => {
    const db = await getDb();
    const { paths, note_paths: notes = [], name } = await db.rpc("begin_delete_user", { user_id: id });
    if (isMock()) {
      const { mockDeleteUser } = await import("./data/mock");
      await removeObjects("submissions", paths);
      await removeObjects("notes", notes);
      mockDeleteUser(id);
    } else {
      const { createAdminClient } = await import("./supabase/admin");
      const admin = createAdminClient();
      for (let i = 0; i < paths.length; i += 500) await admin.storage.from("submissions").remove(paths.slice(i, i + 500));
      for (let i = 0; i < notes.length; i += 500) await admin.storage.from("notes").remove(notes.slice(i, i + 500));
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) fail(`Couldn’t delete the sign-in: ${error.message}`);
    }
    return id === me.id ? "Your account is deleted" : `${name}’s account is deleted`;
  });
  if (r.ok && id === me.id) {
    if (isMock()) (await cookies()).delete(DEMO_COOKIE);
    else { const { createClient } = await import("./supabase/server"); await (await createClient()).auth.signOut().catch(() => null); }
    return { ok: true, message: r.message, data: "/login" };
  }
  return r;
}

/** The viewer opened these course sections: clear their "new" counts. */
export async function markSeen(courseId: string, sections: ("assignments" | "files" | "announcements" | "grades" | "sessions")[]) {
  try {
    await (await getDb()).rpc("mark_seen", { course_id: courseId, sections });
    revalidatePath("/", "layout");
  } catch (e) {
    if (!(e instanceof DbError)) console.error("markSeen", e);
  }
}

export async function updateSettings(s: { retention_days?: number; max_upload_mb?: number; require_approval?: boolean }) {
  return run(async () => {
    await (await getDb()).rpc("update_settings", s);
    return "Saved";
  });
}

/** Before Google sign-in from an invite link: keep the token in a short-lived http-only cookie. */
export async function setInviteCookie(token: string) {
  (await cookies()).set("smelearn_invite", token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 600, secure: process.env.NODE_ENV === "production" });
}
