import { TZ_COOKIE, utcToZoned, validTz } from "./format";
import { cookies } from "next/headers";
import "server-only";
// Screen queries. Each reads through getDb(), so the same code runs against the
// mock store or Supabase, and row-level security decides what comes back.

import { cache } from "react";
import { getDb, type Db } from "./data";
import type { Assignment, Course, Grade, GradingHold, Profile, RubricCriterion, SeenSection, Session, Submission, SubmissionFile, Tables } from "./data/types";

const HOLD_MS = 30 * 60_000;
const uniq = <T,>(a: T[]) => [...new Set(a)];
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));

/** time_zone is the device's zone when the browser has reported one; saved_time_zone is what the profile holds (used for emails). */
export type Viewer = Profile & { email: string; phone: string | null; saved_time_zone: string };

export const getViewer = cache(async (): Promise<Viewer | null> => {
  const db = await getDb();
  if (!db.uid) return null;
  const [[p], c] = await Promise.all([db.select("profiles", { id: db.uid }), db.myContact()]);
  if (!p) return null;
  const device = validTz((await cookies()).get(TZ_COOKIE)?.value);
  return { ...p, time_zone: device ?? p.time_zone, saved_time_zone: p.time_zone, email: c?.email ?? "", phone: c?.phone ?? null };
});

async function names(db: Db, maybe: (string | null)[]) {
  const ids = uniq(maybe.filter((x): x is string => !!x));
  const rows = ids.length ? await db.select("profiles", { id: ids }) : [];
  return new Map<string | null, string>(rows.map((p) => [p.id, p.full_name]));
}

export type CourseCard = Course & { domain: string; instructor: string; taken: number };
async function cards(db: Db, courses: Course[]): Promise<CourseCard[]> {
  if (!courses.length) return [];
  const [domains, inst, seats] = await Promise.all([
    db.select("domains"),
    names(db, courses.map((c) => c.instructor_id)),
    db.rpc("seat_counts", { course_ids: courses.map((c) => c.id) }),
  ]);
  const dn = byId(domains);
  const sc = new Map(seats.map((s) => [s.course_id, s.taken]));
  return courses.map((c) => ({ ...c, domain: dn.get(c.domain_id)?.name ?? "", instructor: inst.get(c.instructor_id) ?? "", taken: sc.get(c.id) ?? 0 }));
}

export const getSettings = cache(async () => {
  const db = await getDb();
  const [s] = await db.select("app_settings");
  return { ...{ id: 1 as const, retention_days: 90, max_upload_mb: 20, require_approval: true, attendance_min_pct: 50, join_open_min: 10 }, ...s } as NonNullable<typeof s>;
});

/** The course's Zoom link: only its instructor and admins can read it (RLS). */
export async function courseZoomUrl(courseId: string) {
  const [z] = await (await getDb()).select("course_zoom", { course_id: courseId });
  return z?.url ?? null;
}

// ---------------- navigation ----------------
export const getGraderCourseIds = cache(async () => {
  const db = await getDb();
  const [cg, ag] = await Promise.all([db.select("course_graders", { grader_id: db.uid! }), db.select("assignment_graders", { grader_id: db.uid! })]);
  const as = ag.length ? await db.select("assignments", { id: ag.map((x) => x.assignment_id) }) : [];
  return { courseIds: uniq([...cg.map((x) => x.course_id), ...as.map((a) => a.course_id)]), assignmentIds: ag.map((x) => x.assignment_id) };
});

export const getSidebar = cache(async (v: Viewer) => {
  const db = await getDb();
  let courses: Course[] = [];
  let queue = 0;
  if (v.role === "student") {
    const en = await db.select("enrollments", { student_id: v.id, status: "approved" });
    courses = en.length ? await db.select("courses", { id: en.map((e) => e.course_id) }) : [];
  } else if (v.role === "grader") {
    const { courseIds } = await getGraderCourseIds();
    courses = courseIds.length ? await db.select("courses", { id: courseIds }) : [];
    queue = (await graderWork()).filter((x) => x.state === "todo").length;
  } else if (v.role === "instructor") {
    courses = (await db.select("courses", { instructor_id: v.id })).filter((c) => c.status !== "closed");
  }
  const sorted = courses.sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  const badges = await courseBadges(v, sorted.map((c) => c.id));
  const newGrades = v.role === "student" ? [...badges.values()].reduce((t, b) => t + b.grades, 0) : 0;
  return { courses: sorted.map((c) => ({ id: c.id, name: c.name, count: badgeTotal(badges.get(c.id)) })), queue, newGrades };
});

// ---------------- "needs attention" counts ----------------
export type Badges = { assignments: number; files: number; announcements: number; grades: number; people: number; sessions: number };
const NO_BADGES: Badges = { assignments: 0, files: 0, announcements: 0, grades: 0, people: 0, sessions: 0 };
const after = (t: string | null | undefined, since: string | undefined) => !!t && (!since || t > since);

/**
 * Red counts on course sections, per course.
 * Students: what's new since they last opened that section (assignments not yet
 * submitted, course content, announcements, released grades).
 * Instructors (and admins in a course): work waiting on them (join requests on
 * People, draft grades to approve on Grades). Graders: submissions to grade.
 */
export const courseBadges = cache(async (v: Viewer, courseIds: string[]): Promise<Map<string, Badges>> => {
  const out = new Map(courseIds.map((id) => [id, { ...NO_BADGES }]));
  if (!courseIds.length) return out;
  const db = await getDb();
  if (v.role === "student") {
    const [seen, assignments, files, anns, subs, sessions, ens] = await Promise.all([
      // Tolerates a database without migration 0005 yet: everything counts as unseen.
      db.select("section_seen", { user_id: v.id, course_id: courseIds }).catch(() => []),
      db.select("assignments", { course_id: courseIds }),
      db.select("course_files", { course_id: courseIds }),
      db.select("announcements", { course_id: courseIds }),
      db.select("submissions", { student_id: v.id }),
      db.select("sessions", { course_id: courseIds }),
      db.select("enrollments", { student_id: v.id, course_id: courseIds }),
    ]);
    const last = (c: string, s: string) => seen.find((x) => x.course_id === c && x.section === s)?.seen_at;
    const done = new Set(subs.filter((x) => x.current_version > 0).map((x) => x.assignment_id));
    for (const a of assignments) if (a.published_at && !done.has(a.id) && after(a.published_at, last(a.course_id, "assignments"))) out.get(a.course_id)!.assignments++;
    for (const f of files) if (after(f.created_at, last(f.course_id, "files"))) out.get(f.course_id)!.files++;
    // classes in the coming week that were added, moved or cancelled since the student last looked
    const soon = (s: { starts_at: string; duration_min: number }) => { const t = Date.parse(s.starts_at); return t + s.duration_min * 60_000 > Date.now() && t < Date.now() + 7 * 864e5; };
    // before the first visit, only changes made after the student joined count
    const joined = (c: string) => ens.find((e) => e.course_id === c)?.decided_at ?? undefined;
    for (const s of sessions) if (soon(s) && after(s.updated_at, last(s.course_id, "sessions") ?? joined(s.course_id))) out.get(s.course_id)!.sessions++;
    for (const x of anns) if (x.author_id !== v.id && after(x.created_at, last(x.course_id, "announcements"))) out.get(x.course_id)!.announcements++;
    const done2 = subs.filter((x) => x.current_version > 0);
    const grades = done2.length ? await db.select("grades", { submission_id: done2.map((x) => x.id), status: "approved" }) : [];
    const am = byId(assignments), sm = byId(done2);
    for (const g of grades) {
      const c = am.get(sm.get(g.submission_id)?.assignment_id ?? "")?.course_id;
      if (c && out.has(c) && after(g.approved_at, last(c, "grades"))) out.get(c)!.grades++;
    }
  } else if (v.role === "grader") {
    for (const w of await graderWork()) if (w.state === "todo" && out.has(w.assignment.course_id)) out.get(w.assignment.course_id)!.assignments++;
  } else {
    const [reqs, assignments] = await Promise.all([db.select("enrollments", { course_id: courseIds, status: "requested" }), db.select("assignments", { course_id: courseIds })]);
    for (const e of reqs) out.get(e.course_id)!.people++;
    const subs = assignments.length ? await db.select("submissions", { assignment_id: assignments.map((a) => a.id) }) : [];
    const drafts = subs.length ? await db.select("grades", { submission_id: subs.map((x) => x.id), status: "draft" }) : [];
    const am = byId(assignments), sm = byId(subs);
    for (const g of drafts) { const c = am.get(sm.get(g.submission_id)?.assignment_id ?? "")?.course_id; if (c) out.get(c)!.grades++; }
  }
  return out;
});
export const badgeTotal = (b?: Badges) => (b ? b.assignments + b.files + b.announcements + b.grades + b.people + b.sessions : 0);

// ---------------- student ----------------
export async function studentHome(v: Viewer) {
  const db = await getDb();
  const en = await db.select("enrollments", { student_id: v.id });
  const approvedIds = en.filter((e) => e.status === "approved").map((e) => e.course_id);
  const requestedIds = en.filter((e) => e.status === "requested").map((e) => e.course_id);
  const all = approvedIds.length + requestedIds.length ? await db.select("courses", { id: [...approvedIds, ...requestedIds] }) : [];
  const cs = await cards(db, all);
  const mine = cs.filter((c) => approvedIds.includes(c.id));
  const live = mine.filter((c) => c.status !== "closed");
  const [allSessions, assignments, subs] = await Promise.all([
    live.length ? db.select("sessions", { course_id: live.map((c) => c.id) }) : [],
    live.length ? db.select("assignments", { course_id: live.map((c) => c.id) }) : [],
    db.select("submissions", { student_id: v.id }),
  ]);
  const notOver = (s: Session) => Date.parse(s.starts_at) + s.duration_min * 60_000 > Date.now();
  const upcoming = allSessions.filter(notOver).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const next = upcoming.find((s) => s.status === "scheduled");
  // cancelled classes in the next two days, so nobody waits for a class that isn't happening
  const cancelled = upcoming.filter((s) => s.status === "cancelled" && Date.parse(s.starts_at) < Date.now() + 2 * 864e5);
  const submitted = new Set(subs.filter((s) => s.current_version > 0).map((s) => s.assignment_id));
  const open = assignments.filter((a) => a.published_at && !submitted.has(a.id));
  const due = open.filter((a) => Date.parse(a.due_at) > Date.now()).sort((a, b) => a.due_at.localeCompare(b.due_at));
  // overdue work stays on Home until it is submitted, as long as it can still be submitted
  const overdue = open.filter((a) => Date.parse(a.due_at) <= Date.now() && a.late_policy === "accept").sort((a, b) => a.due_at.localeCompare(b.due_at));
  const badges = await courseBadges(v, live.map((c) => c.id));
  const cn = byId(cs);
  const withCourse = <T extends { course_id: string }>(x: T) => ({ ...x, course: cn.get(x.course_id)! });
  return {
    next: next ? { session: next, course: cn.get(next.course_id)! } : null,
    cancelled: cancelled.map(withCourse),
    // a due card from 24 hours before the deadline
    soon: due.filter((a) => Date.parse(a.due_at) < Date.now() + 864e5).map(withCourse),
    overdue: overdue.map(withCourse),
    updates: live.map((c) => ({ course: c, ...(badges.get(c.id) ?? NO_BADGES) })).filter((b) => b.announcements + b.grades + b.sessions + b.files > 0),
    due: due.filter((a) => Date.parse(a.due_at) >= Date.now() + 864e5).slice(0, 3).map((a) => ({ ...a, courseName: cn.get(a.course_id)?.name ?? "" })),
    upcoming: due.length, // every assignment still to hand in before its due date (the list above shows only a few)
    mine,
    requested: cs.filter((c) => requestedIds.includes(c.id)),
  };
}

export async function catalog(v: Viewer) {
  const db = await getDb();
  const [courses, en] = await Promise.all([db.select("courses"), db.select("enrollments", { student_id: v.id })]);
  const cs = await cards(db, courses.filter((c) => c.status !== "draft"));
  const st = new Map(en.map((e) => [e.course_id, e.status]));
  const enrolled = cs.filter((c) => st.get(c.id) === "approved");
  const requested = cs.filter((c) => st.get(c.id) === "requested");
  const busyDomains = new Set(cs.filter((c) => (st.get(c.id) === "approved" && c.status !== "closed") || st.get(c.id) === "requested").map((c) => c.domain_id));
  const available = cs
    .filter((c) => c.status === "open" && st.get(c.id) !== "approved" && st.get(c.id) !== "requested")
    .map((c) => ({ ...c, locked: busyDomains.has(c.domain_id), full: c.taken >= c.seats }))
    .sort((a, b) => Number(a.locked || a.full) - Number(b.locked || b.full) || a.starts_on.localeCompare(b.starts_on));
  return { enrolled, requested, available };
}

/** Student: courses they're in or were in (for downloads), newest first. */
export async function myCourses(v: Viewer) {
  const db = await getDb();
  const en = (await db.select("enrollments", { student_id: v.id })).filter((e) => e.status === "approved" || e.status === "removed");
  return en.length ? (await db.select("courses", { id: en.map((e) => e.course_id) })).sort((a, b) => b.starts_on.localeCompare(a.starts_on)) : [];
}

export async function studentGrades(v: Viewer) {
  const db = await getDb();
  const en = await db.select("enrollments", { student_id: v.id, status: "approved" });
  const courses = en.length ? await db.select("courses", { id: en.map((e) => e.course_id) }) : [];
  return Promise.all(courses.map(async (c) => ({ course: c, ...(await studentCourseGrades(db, v, c.id)) })));
}

async function studentCourseGrades(db: Db, v: Viewer, courseId: string) {
  const as = await db.select("assignments", { course_id: courseId });
  const subs = as.length ? await db.select("submissions", { student_id: v.id, assignment_id: as.map((a) => a.id) }) : [];
  const grades = subs.length ? await db.select("grades", { submission_id: subs.map((s) => s.id) }) : [];
  const gm = new Map(grades.map((g) => [g.submission_id, g]));
  const am = byId(as);
  const released = subs.filter((s) => gm.get(s.id)?.status === "approved").map((s) => ({ assignment: am.get(s.assignment_id)!, grade: gm.get(s.id)! }));
  const pending = subs.filter((s) => s.current_version > 0 && !gm.has(s.id)).map((s) => am.get(s.assignment_id)!);
  return { released: released.sort((a, b) => a.assignment.due_at.localeCompare(b.assignment.due_at)), pending };
}

export async function studentAssignment(v: Viewer, id: string) {
  const db = await getDb();
  const [a] = await db.select("assignments", { id });
  if (!a) return null;
  const [[course], rubric, [sub]] = await Promise.all([
    db.select("courses", { id: a.course_id }),
    db.select("rubric_criteria", { assignment_id: id }),
    db.select("submissions", { assignment_id: id, student_id: v.id }),
  ]);
  const [files, [grade]] = await Promise.all([
    sub ? db.select("submission_files", { submission_id: sub.id }) : [],
    sub ? db.select("grades", { submission_id: sub.id }) : [],
  ]);
  return {
    assignment: a, course, rubric: rubric.sort((x, y) => x.position - y.position), submission: sub?.current_version ? sub : null,
    files: files.filter((f) => sub && f.version === sub.current_version && f.check_status === "ok" && !f.deleted_at),
    history: uniq(files.filter((f) => sub && f.version < sub.current_version).map((f) => f.version)).length,
    grade: grade?.status === "approved" ? grade : null,
  };
}

// ---------------- staff ----------------
export async function staffCourses(v: Viewer) {
  const db = await getDb();
  const courses = v.role === "admin" ? await db.select("courses") : await db.select("courses", { instructor_id: v.id });
  return (await cards(db, courses)).sort((a, b) => b.starts_on.localeCompare(a.starts_on));
}

export async function domains() {
  return (await getDb()).select("domains");
}

export async function instructorHome(v: Viewer) {
  const db = await getDb();
  const mine = (await db.select("courses", { instructor_id: v.id })).filter((c) => c.status !== "closed");
  const ids = mine.map((c) => c.id);
  if (!ids.length) return { mine: await cards(db, mine), tonight: [], drafts: [], requests: [], missing: [] };
  const [sessions, assignments, enrollments] = await Promise.all([
    db.select("sessions", { course_id: ids, status: "scheduled" }),
    db.select("assignments", { course_id: ids }),
    db.select("enrollments", { course_id: ids }),
  ]);
  const subs = assignments.length ? await db.select("submissions", { assignment_id: assignments.map((a) => a.id) }) : [];
  const grades = subs.length ? await db.select("grades", { submission_id: subs.map((s) => s.id) }) : [];
  const cm = byId(mine);
  const today = sessions.filter((s) => {
    const d = Date.parse(s.starts_at) - Date.now();
    return d > -2 * 3600_000 && d < 18 * 3600_000;
  }).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const subAssign = new Map(subs.map((s) => [s.id, s.assignment_id]));
  const draftBy = new Map<string, number>();
  for (const g of grades) if (g.status === "draft") { const a = subAssign.get(g.submission_id)!; draftBy.set(a, (draftBy.get(a) ?? 0) + 1); }
  const drafts = assignments.filter((a) => draftBy.get(a.id)).map((a) => ({ assignment: a, count: draftBy.get(a.id)! }));
  const reqBy = new Map<string, number>();
  for (const e of enrollments) if (e.status === "requested") reqBy.set(e.course_id, (reqBy.get(e.course_id) ?? 0) + 1);
  const requests = [...reqBy].map(([cid, n]) => ({ course: cm.get(cid)!, count: n }));
  // students who missed a past due date in a running course
  const past = assignments.filter((a) => a.published_at && Date.parse(a.due_at) < Date.now() && cm.get(a.course_id)?.status === "running");
  const have = new Set(subs.filter((s) => s.current_version > 0).map((s) => s.assignment_id + "|" + s.student_id));
  const missMap = new Map<string, { courseId: string; titles: string[] }>();
  for (const a of past) for (const e of enrollments.filter((x) => x.course_id === a.course_id && x.status === "approved"))
    if (!have.has(a.id + "|" + e.student_id)) {
      const m = missMap.get(e.student_id) ?? { courseId: a.course_id, titles: [] };
      m.titles.push(a.title.split(":")[0]);
      missMap.set(e.student_id, m);
    }
  const nm = await names(db, [...missMap.keys()]);
  return {
    mine: await cards(db, mine),
    tonight: today.map((s) => ({ session: s, course: cm.get(s.course_id)! })),
    drafts, requests,
    missing: [...missMap].map(([id, m]) => ({ id, name: nm.get(id) ?? "", ...m })),
  };
}

// ---------------- the shared course page ----------------
export async function courseFor(v: Viewer, id: string) {
  const db = await getDb();
  const [[c], [en]] = await Promise.all([
    db.select("courses", { id }),
    v.role === "student" ? db.select("enrollments", { course_id: id, student_id: v.id }) : [],
  ]);
  if (!c) return null;
  const [card] = await cards(db, [c]);
  const teaches = v.role === "admin" || c.instructor_id === v.id;
  const enrolled = en?.status === "approved";
  return { course: card, teaches, adminView: v.role === "admin" && c.instructor_id !== v.id, enrolled, enrollment: en ?? null };
}

export async function courseHome(id: string) {
  const db = await getDb();
  const [sessions, ann, graders, assignments] = await Promise.all([
    db.select("sessions", { course_id: id, status: "scheduled" }),
    db.select("announcements", { course_id: id }),
    db.select("course_graders", { course_id: id }),
    db.select("assignments", { course_id: id }),
  ]);
  const next = sessions.filter((s) => Date.parse(s.starts_at) + s.duration_min * 60_000 > Date.now()).sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0] ?? null;
  const latest = ann.sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
  return { next, latest, graders: graders.length, assignments: assignments.length };
}

/** When the viewer last opened a course section (undefined if never). */
export async function lastSeen(v: Viewer, courseId: string, section: SeenSection) {
  const db = await getDb();
  const rows = await db.select("section_seen", { user_id: v.id, course_id: courseId, section }).catch(() => []);
  return rows[0]?.seen_at as string | undefined;
}

// ---------------- attendance ----------------
const ended = (s: { starts_at: string; duration_min: number }) => Date.parse(s.starts_at) + s.duration_min * 60_000 <= Date.now();

/**
 * Attendance across courses, from rows the viewer may read (RLS: students their
 * own, instructors their courses, admins all). A class counts once it has been
 * held (not cancelled, already ended) and attendance was recorded for it.
 */
export async function attendanceData(courseIds: string[], studentId?: string) {
  if (!courseIds.length) return { sessions: [] as Session[], rows: [] as Tables["attendance"][], counted: new Set<string>() };
  const db = await getDb();
  const sessions = (await db.select("sessions", { course_id: courseIds })).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  const held = sessions.filter((s) => s.status === "scheduled" && ended(s));
  const rows = held.length ? await db.select("attendance", { session_id: held.map((s) => s.id), ...(studentId ? { student_id: studentId } : {}) }) : [];
  const marked = new Set(rows.filter((r) => r.status).map((r) => r.session_id));
  return { sessions, rows, counted: new Set(held.filter((s) => s.attendance_synced_at || marked.has(s.id)).map((s) => s.id)) };
}
export type AttStat = { present: number; held: number; pct: number | null };
export function attStat(d: Awaited<ReturnType<typeof attendanceData>>, courseId: string, studentId: string): AttStat {
  const ids = d.sessions.filter((s) => s.course_id === courseId && d.counted.has(s.id)).map((s) => s.id);
  const present = d.rows.filter((r) => r.student_id === studentId && r.status === "present" && ids.includes(r.session_id)).length;
  return { present, held: ids.length, pct: ids.length ? Math.round((present / ids.length) * 100) : null };
}
export const attText = (a: AttStat) => (a.pct == null ? "—" : `${a.pct}% · ${a.present}/${a.held}`);

/** Student: every course they're in, with their attendance and each class. */
export async function myAttendanceAll(v: Viewer) {
  const db = await getDb();
  const en = (await db.select("enrollments", { student_id: v.id })).filter((e) => e.status === "approved" || e.status === "removed");
  const courses = en.length ? await db.select("courses", { id: en.map((e) => e.course_id) }) : [];
  const d = await attendanceData(courses.map((c) => c.id), v.id);
  return courses.sort((a, b) => b.starts_on.localeCompare(a.starts_on)).map((c) => ({
    course: c, stat: attStat(d, c.id, v.id),
    classes: d.sessions.filter((s) => s.course_id === c.id && ended(s)).map((s) => ({ session: s, row: d.rows.find((r) => r.session_id === s.id) ?? null, counted: d.counted.has(s.id) })),
  }));
}

/** Admin: every course with its students' attendance. */
export async function adminAttendance(courseId?: string) {
  const db = await getDb();
  const courses = (courseId ? await db.select("courses", { id: courseId }) : await db.select("courses")).filter((c) => c.status !== "draft").sort((a, b) => b.starts_on.localeCompare(a.starts_on));
  const ens = courses.length ? await db.select("enrollments", { course_id: courses.map((c) => c.id), status: "approved" }) : [];
  const d = await attendanceData(courses.map((c) => c.id));
  const nm = await names(db, ens.map((e) => e.student_id));
  return courses.map((c) => {
    const students = ens.filter((e) => e.course_id === c.id).map((e) => ({ id: e.student_id, name: nm.get(e.student_id) ?? "", stat: attStat(d, c.id, e.student_id) })).sort((a, b) => (a.stat.pct ?? 101) - (b.stat.pct ?? 101) || a.name.localeCompare(b.name));
    const withPct = students.filter((s) => s.stat.pct != null);
    return { course: c, students, held: d.sessions.filter((s) => s.course_id === c.id && d.counted.has(s.id)).length, avg: withPct.length ? Math.round(withPct.reduce((t, s) => t + s.stat.pct!, 0) / withPct.length) : null, data: d };
  });
}

/** Staff: past classes with their attendance, and each student's totals. */
export async function courseAttendance(courseId: string) {
  const db = await getDb();
  const [sessions, ens] = await Promise.all([db.select("sessions", { course_id: courseId, status: "scheduled" }), db.select("enrollments", { course_id: courseId, status: "approved" })]);
  const past = sessions.filter(ended).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  const rows = past.length ? await db.select("attendance", { session_id: past.map((s) => s.id) }) : [];
  const nm = await names(db, ens.map((e) => e.student_id));
  const synced = past.filter((s) => s.attendance_synced_at || rows.some((r) => r.session_id === s.id && r.status));
  const students = ens.map((e) => {
    const mine = rows.filter((r) => r.student_id === e.student_id && r.status);
    const present = mine.filter((r) => r.status === "present").length;
    return { id: e.student_id, name: nm.get(e.student_id) ?? "", present, counted: synced.length };
  }).sort((a, b) => a.present - b.present || a.name.localeCompare(b.name));
  return {
    past: past.map((s) => {
      const rs = rows.filter((r) => r.session_id === s.id);
      return { session: s, present: rs.filter((r) => r.status === "present").length, marked: rs.filter((r) => r.status).length, clicked: rs.filter((r) => r.clicked_at).length };
    }),
    students, enrolled: ens.length, syncedCount: synced.length,
  };
}

/** Staff: one class, every enrolled student with their attendance row. */
export async function sessionAttendance(sessionId: string) {
  const db = await getDb();
  const [s] = await db.select("sessions", { id: sessionId });
  if (!s) return null;
  const [ens, rows, settings] = await Promise.all([db.select("enrollments", { course_id: s.course_id, status: "approved" }), db.select("attendance", { session_id: sessionId }), getSettings()]);
  const nm = await names(db, ens.map((e) => e.student_id));
  return {
    session: s, minPct: settings.attendance_min_pct,
    students: ens.map((e) => ({ id: e.student_id, name: nm.get(e.student_id) ?? "", row: rows.find((r) => r.student_id === e.student_id) ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Student: their own attendance in a course. */
export async function myAttendance(v: Viewer, courseId: string) {
  const db = await getDb();
  const sessions = (await db.select("sessions", { course_id: courseId, status: "scheduled" })).filter(ended).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  const rows = sessions.length ? await db.select("attendance", { session_id: sessions.map((s) => s.id), student_id: v.id }) : [];
  const list = sessions.map((s) => ({ session: s, row: rows.find((r) => r.session_id === s.id) ?? null }));
  const counted = list.filter((x) => x.row?.status || x.session.attendance_synced_at);
  return { list, present: counted.filter((x) => x.row?.status === "present").length, counted: counted.length };
}

export async function courseSessions(id: string) {
  const db = await getDb();
  return (await db.select("sessions", { course_id: id })).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

export async function courseFiles(id: string) {
  const db = await getDb();
  return (await db.select("course_files", { course_id: id })).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** A student's own notes in a course (RLS: only theirs). */
export async function myNotes(courseId: string) {
  const db = await getDb();
  return (await db.select("student_notes", { course_id: courseId }).catch(() => [])).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function courseAnnouncements(id: string) {
  const db = await getDb();
  const rows = (await db.select("announcements", { course_id: id })).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const nm = await names(db, rows.map((r) => r.author_id));
  return rows.map((r) => ({ ...r, author: nm.get(r.author_id) ?? "" }));
}

export type SubState = "none" | "todo" | "held" | "draft" | "approved";

/** Everything about the course's assignments and submissions that staff see. */
async function courseWork(db: Db, courseId: string) {
  const [assignments, enrollments, cgs] = await Promise.all([
    db.select("assignments", { course_id: courseId }),
    db.select("enrollments", { course_id: courseId }),
    db.select("course_graders", { course_id: courseId }),
  ]);
  const aids = assignments.map((a) => a.id);
  const [subs, ag, rubric] = await Promise.all([
    aids.length ? db.select("submissions", { assignment_id: aids }) : [],
    aids.length ? db.select("assignment_graders", { assignment_id: aids }) : [],
    aids.length ? db.select("rubric_criteria", { assignment_id: aids }) : [],
  ]);
  const sids = subs.map((s) => s.id);
  const [grades, holds] = await Promise.all([sids.length ? db.select("grades", { submission_id: sids }) : [], sids.length ? db.select("grading_holds", { submission_id: sids }) : []]);
  const people = await names(db, [...enrollments.map((e) => e.student_id), ...cgs.map((g) => g.grader_id), ...ag.map((g) => g.grader_id), ...grades.map((g) => g.graded_by)]);
  return { assignments: assignments.sort((a, b) => a.due_at.localeCompare(b.due_at)), enrollments, cgs, subs, ag, rubric, grades, holds, people };
}

function stateOf(sub: Submission | undefined, grade: Grade | undefined, hold: GradingHold | undefined, me: string): SubState {
  if (!sub || !sub.current_version) return "none";
  if (grade) return grade.status;
  if (hold && hold.grader_id !== me && Date.now() - Date.parse(hold.held_at) < HOLD_MS) return "held";
  return "todo";
}

/** What the edit and delete controls need to know about an assignment. */
function editable(w: Awaited<ReturnType<typeof courseWork>>, a: Assignment, tz: string) {
  const subs = w.subs.filter((s) => s.assignment_id === a.id && s.current_version > 0);
  const ids = new Set(subs.map((s) => s.id));
  const due = utcToZoned(a.due_at, tz); // the form edits the due date in the viewer's own zone
  return {
    id: a.id, title: a.title, instructions: a.instructions, due: due.ymd, dueTime: due.hhmm, lateBlock: a.late_policy === "block",
    types: a.allowed_types.length ? a.allowed_types : ["any"],
    maxMb: a.max_upload_mb ?? null,
    submitVia: a.submit_via ?? "files",
    graders: w.ag.filter((g) => g.assignment_id === a.id).map((g) => g.grader_id),
    rubric: w.rubric.filter((r) => r.assignment_id === a.id).sort((x, y) => x.position - y.position).map((r) => ({ label: r.label, pts: String(r.max_points) })),
    submitted: subs.length, graded: w.grades.filter((g) => ids.has(g.submission_id)).length,
  };
}
export type EditableAssignment = ReturnType<typeof editable>;

export async function courseAssignmentsStaff(courseId: string) {
  const db = await getDb();
  const w = await courseWork(db, courseId);
  const tz = (await getViewer())?.time_zone ?? "Asia/Kolkata";
  return w.assignments.map((a) => {
    const subs = w.subs.filter((s) => s.assignment_id === a.id && s.current_version > 0);
    const gm = new Map(w.grades.map((g) => [g.submission_id, g]));
    return {
      assignment: a,
      graders: w.ag.filter((g) => g.assignment_id === a.id).map((g) => w.people.get(g.grader_id) ?? ""),
      drafts: subs.filter((s) => gm.get(s.id)?.status === "draft").length,
      ungraded: subs.filter((s) => !gm.get(s.id)).length,
      edit: editable(w, a, tz),
    };
  });
}

export async function courseAssignmentsStudent(v: Viewer, courseId: string) {
  const db = await getDb();
  const as = (await db.select("assignments", { course_id: courseId })).filter((a) => a.published_at).sort((a, b) => a.due_at.localeCompare(b.due_at));
  const subs = as.length ? await db.select("submissions", { student_id: v.id, assignment_id: as.map((a) => a.id) }) : [];
  const grades = subs.length ? await db.select("grades", { submission_id: subs.map((s) => s.id) }) : [];
  const sm = new Map(subs.filter((s) => s.current_version > 0).map((s) => [s.assignment_id, s]));
  const gm = new Map(grades.map((g) => [g.submission_id, g]));
  return as.map((a) => ({ assignment: a, submission: sm.get(a.id) ?? null, grade: sm.get(a.id) ? gm.get(sm.get(a.id)!.id) ?? null : null }));
}

export async function courseStudentGrades(v: Viewer, courseId: string) {
  return studentCourseGrades(await getDb(), v, courseId);
}

export async function gradebook(courseId: string) {
  const db = await getDb();
  const w = await courseWork(db, courseId);
  const students = w.enrollments.filter((e) => e.status === "approved").map((e) => ({ id: e.student_id, name: w.people.get(e.student_id) ?? "" })).sort((a, b) => a.name.localeCompare(b.name));
  const gm = new Map(w.grades.map((g) => [g.submission_id, g]));
  const cell = (aid: string, sid: string) => {
    const s = w.subs.find((x) => x.assignment_id === aid && x.student_id === sid && x.current_version > 0);
    return s ? { sub: s, grade: gm.get(s.id) ?? null } : null;
  };
  const drafts = w.grades.filter((g) => g.status === "draft").map((g) => g.submission_id);
  return { assignments: w.assignments, students, cell, drafts };
}

export async function coursePeople(courseId: string) {
  const db = await getDb();
  const w = await courseWork(db, courseId);
  const [profiles, att] = await Promise.all([db.select("profiles", { id: uniq(w.enrollments.map((e) => e.student_id)) }), attendanceData([courseId])]);
  const pm = byId(profiles);
  const gm = new Map(w.grades.map((g) => [g.submission_id, g]));
  const avg = (sid: string) => {
    const pts = w.subs.filter((s) => s.student_id === sid).map((s) => ({ g: gm.get(s.id), a: w.assignments.find((a) => a.id === s.assignment_id)! })).filter((x) => x.g?.status === "approved");
    return pts.length ? Math.round((pts.reduce((t, x) => t + x.g!.score / x.a.points, 0) / pts.length) * 100) + "%" : "—";
  };
  return {
    requests: w.enrollments.filter((e) => e.status === "requested").sort((a, b) => a.requested_at.localeCompare(b.requested_at)).map((e) => ({ ...e, name: pm.get(e.student_id)?.full_name ?? "", tz: pm.get(e.student_id)?.time_zone ?? "" })),
    students: w.enrollments.filter((e) => e.status === "approved").map((e) => ({ id: e.student_id, name: pm.get(e.student_id)?.full_name ?? "", tz: pm.get(e.student_id)?.time_zone ?? "", avg: avg(e.student_id), att: attStat(att, courseId, e.student_id) })).sort((a, b) => a.name.localeCompare(b.name)),
    graders: w.cgs.map((g) => ({ id: g.grader_id, name: w.people.get(g.grader_id) ?? "", assignments: w.ag.filter((x) => x.grader_id === g.grader_id).length })),
  };
}

export type WorkState = "graded" | "draft" | "submitted" | "missing" | "upcoming";

/**
 * Staff: one student's work, grades and attendance, in this course and in every
 * other course the viewer teaches them in. Only courses the viewer teaches
 * (admins: all) are included. Row-level security already returns nothing else
 * (enrollments, submissions, grades and attendance all check teaches()), and the
 * filter below keeps it that way if a policy ever widens.
 */
export async function studentOverview(v: Viewer, courseId: string, studentId: string) {
  const db = await getDb();
  const [[p], ens] = await Promise.all([db.select("profiles", { id: studentId }), db.select("enrollments", { student_id: studentId })]);
  const kept = ens.filter((e) => e.status === "approved" || e.status === "removed");
  const courses = kept.length ? (await db.select("courses", { id: kept.map((e) => e.course_id) })).filter((c) => v.role === "admin" || c.instructor_id === v.id) : [];
  if (!p || p.role !== "student" || !courses.some((c) => c.id === courseId)) return null;
  const ids = courses.map((c) => c.id);
  const [assignments, att] = await Promise.all([db.select("assignments", { course_id: ids }), attendanceData(ids, studentId)]);
  const published = assignments.filter((a) => a.published_at).sort((a, b) => a.due_at.localeCompare(b.due_at));
  const subs = published.length ? (await db.select("submissions", { student_id: studentId, assignment_id: published.map((a) => a.id) })).filter((s) => s.current_version > 0) : [];
  const grades = subs.length ? await db.select("grades", { submission_id: subs.map((s) => s.id) }) : [];
  const sm = new Map(subs.map((s) => [s.assignment_id, s]));
  const gm = new Map(grades.map((g) => [g.submission_id, g]));

  const one = (c: Course) => {
    const work = published.filter((a) => a.course_id === c.id).map((a) => {
      const sub = sm.get(a.id) ?? null;
      const grade = sub ? gm.get(sub.id) ?? null : null;
      const state: WorkState = grade ? (grade.status === "approved" ? "graded" : "draft") : sub ? "submitted" : Date.parse(a.due_at) < Date.now() ? "missing" : "upcoming";
      return { assignment: a, sub, grade, state };
    });
    const released = work.filter((w) => w.state === "graded");
    const classes = att.sessions.filter((s) => s.course_id === c.id && att.counted.has(s.id))
      .map((s) => { const row = att.rows.find((r) => r.session_id === s.id); return { session: s, status: row?.status ?? "absent", minutes: row?.minutes ?? 0 }; });
    return {
      course: c,
      removed: kept.find((e) => e.course_id === c.id)!.status === "removed",
      work, classes,
      attendance: attStat(att, c.id, studentId),
      handedIn: work.filter((w) => w.sub).length,
      dueSoFar: work.filter((w) => w.state !== "upcoming").length,
      missing: work.filter((w) => w.state === "missing").length,
      toGrade: work.filter((w) => w.state === "submitted" || w.state === "draft").length,
      average: released.length ? Math.round((released.reduce((t, w) => t + w.grade!.score / w.assignment.points, 0) / released.length) * 100) : null,
      released: released.length,
    };
  };
  const all = courses.sort((a, b) => b.starts_on.localeCompare(a.starts_on)).map(one);
  return { student: p, here: all.find((x) => x.course.id === courseId)!, others: all.filter((x) => x.course.id !== courseId) };
}

export async function submissionsFor(v: Viewer, assignmentId: string) {
  const db = await getDb();
  const [a] = await db.select("assignments", { id: assignmentId });
  if (!a) return null;
  const [course] = await db.select("courses", { id: a.course_id });
  const w = await courseWork(db, a.course_id);
  const gm = new Map(w.grades.map((g) => [g.submission_id, g]));
  const rows = w.enrollments.filter((e) => e.status === "approved").map((e) => {
    const s = w.subs.find((x) => x.assignment_id === a.id && x.student_id === e.student_id && x.current_version > 0);
    const g = s ? gm.get(s.id) : undefined;
    const h = s ? w.holds.find((x) => x.submission_id === s.id && Date.now() - Date.parse(x.held_at) < HOLD_MS) : undefined;
    return { studentId: e.student_id, name: w.people.get(e.student_id) ?? "", sub: s ?? null, grade: g ?? null, gradedBy: g ? w.people.get(g.graded_by) ?? "" : "", heldBy: h ? w.people.get(h.grader_id) ?? "" : "" };
  }).sort((x, y) => x.name.localeCompare(y.name));
  return {
    assignment: a, course,
    graders: w.ag.filter((g) => g.assignment_id === a.id).map((g) => ({ id: g.grader_id, name: w.people.get(g.grader_id) ?? "" })),
    courseGraders: w.cgs.map((g) => ({ id: g.grader_id, name: w.people.get(g.grader_id) ?? "" })),
    rows, edit: editable(w, a, (await getViewer())?.time_zone ?? "Asia/Kolkata"),
  };
}

// ---------------- grader ----------------
/** Every submission on assignments the viewer grades, with its state. */
export const graderWork = cache(async () => {
  const db = await getDb();
  const { assignmentIds } = await getGraderCourseIds();
  if (!assignmentIds.length) return [];
  const [assignments, subs] = await Promise.all([db.select("assignments", { id: assignmentIds }), db.select("submissions", { assignment_id: assignmentIds })]);
  const sids = subs.map((s) => s.id);
  const [grades, holds] = await Promise.all([sids.length ? db.select("grades", { submission_id: sids }) : [], sids.length ? db.select("grading_holds", { submission_id: sids }) : []]);
  const gm = new Map(grades.map((g) => [g.submission_id, g]));
  const hm = new Map(holds.map((h) => [h.submission_id, h]));
  const am = byId(assignments);
  return subs.filter((s) => s.current_version > 0).map((s) => ({ sub: s, assignment: am.get(s.assignment_id)!, grade: gm.get(s.id) ?? null, state: stateOf(s, gm.get(s.id), hm.get(s.id), db.uid!) }));
});

export async function graderCourses() {
  const db = await getDb();
  const { courseIds, assignmentIds } = await getGraderCourseIds();
  const courses = courseIds.length ? await cards(db, await db.select("courses", { id: courseIds })) : [];
  const work = await graderWork();
  const as = assignmentIds.length ? await db.select("assignments", { id: assignmentIds }) : [];
  return courses.map((c) => ({ course: c, assignments: as.filter((a) => a.course_id === c.id).length, todo: work.filter((w) => w.assignment.course_id === c.id && w.state === "todo").length }));
}

export async function graderCourse(courseId: string) {
  const db = await getDb();
  const [course] = await db.select("courses", { id: courseId });
  if (!course) return null;
  const { assignmentIds } = await getGraderCourseIds();
  const as = (assignmentIds.length ? await db.select("assignments", { id: assignmentIds }) : []).filter((a) => a.course_id === courseId).sort((a, b) => a.due_at.localeCompare(b.due_at));
  const work = (await graderWork()).filter((w) => w.assignment.course_id === courseId);
  const nm = await names(db, work.map((w) => w.sub.student_id));
  const students = uniq(work.map((w) => w.sub.student_id)).map((sid) => {
    const mine = work.filter((w) => w.sub.student_id === sid);
    return { id: sid, name: nm.get(sid) ?? "", todo: mine.filter((w) => w.state === "todo").length, held: mine.filter((w) => w.state === "held").length };
  }).sort((a, b) => b.todo - a.todo || a.name.localeCompare(b.name));
  return { course, assignments: as, students };
}

export async function graderStudent(courseId: string, studentId: string) {
  const db = await getDb();
  const g = await graderCourse(courseId);
  if (!g) return null;
  const [p] = await db.select("profiles", { id: studentId });
  if (!p) return null;
  const work = (await graderWork()).filter((w) => w.sub.student_id === studentId);
  const [inst] = await db.select("profiles", { id: g.course.instructor_id });
  return {
    course: g.course, student: p, instructor: inst?.full_name ?? "your instructor",
    rows: g.assignments.map((a) => {
      const w = work.find((x) => x.assignment.id === a.id);
      return { assignment: a, sub: w?.sub ?? null, grade: w?.grade ?? null, state: (w?.state ?? "none") as SubState };
    }),
  };
}

/** The grading screen, for graders and instructors. */
export async function gradingView(v: Viewer, assignmentId: string, studentId: string) {
  const db = await getDb();
  const [a] = await db.select("assignments", { id: assignmentId });
  if (!a) return null;
  const [[course], rubric, [sub], [student]] = await Promise.all([
    db.select("courses", { id: a.course_id }),
    db.select("rubric_criteria", { assignment_id: a.id }),
    db.select("submissions", { assignment_id: a.id, student_id: studentId }),
    db.select("profiles", { id: studentId }),
  ]);
  if (!sub || !sub.current_version || !student) return null;
  const [files, [grade], [hold]] = await Promise.all([
    db.select("submission_files", { submission_id: sub.id, version: sub.current_version }),
    db.select("grades", { submission_id: sub.id }),
    db.select("grading_holds", { submission_id: sub.id }),
  ]);
  const nm = await names(db, [grade?.graded_by, hold?.grader_id, course.instructor_id].filter(Boolean) as string[]);
  return {
    assignment: a, course, rubric: rubric.sort((x, y) => x.position - y.position) as RubricCriterion[], sub, student,
    files: files.filter((f) => f.check_status === "ok" && !f.deleted_at) as SubmissionFile[],
    grade: grade ?? null, gradedBy: grade ? nm.get(grade.graded_by) ?? "" : "",
    heldBy: hold && hold.grader_id !== v.id && Date.now() - Date.parse(hold.held_at) < HOLD_MS ? nm.get(hold.grader_id) ?? "Another grader" : "",
    instructor: nm.get(course.instructor_id) ?? "",
    teaches: v.role === "admin" || course.instructor_id === v.id,
  };
}

// ---------------- admin ----------------
export async function adminOverview() {
  const db = await getDb();
  const [courses, profiles, invites, assignments, ag, stuck] = await Promise.all([
    db.select("courses"), db.select("profiles"), db.select("staff_invites"), db.select("assignments"), db.select("assignment_graders"),
    db.rpc("outbox_stuck_count", {}),
  ]);
  const live = new Set(courses.filter((c) => c.status === "running" || c.status === "open").map((c) => c.id));
  const graded = new Set(ag.map((x) => x.assignment_id));
  return {
    running: courses.filter((c) => c.status === "running").length,
    students: profiles.filter((p) => p.role === "student" && p.status === "active").length,
    invites: invites.filter((i) => !i.used_at && !i.revoked_at),
    noGrader: assignments.filter((a) => live.has(a.course_id) && !graded.has(a.id)).length,
    stuck,
  };
}

export async function adminPeople() {
  const db = await getDb();
  const [profiles, contacts, invites] = await Promise.all([db.select("profiles"), db.staffContacts(), db.select("staff_invites")]);
  const em = new Map(contacts.map((c) => [c.user_id, c.email]));
  const people = profiles.map((p) => ({ kind: "user" as const, id: p.id, name: p.full_name, email: p.role === "student" ? "" : em.get(p.id) ?? "", role: p.role, status: p.status as "active" | "deactivated" | "invited", expires: "", invited: "" }));
  const pending = invites.filter((i) => !i.used_at && !i.revoked_at).map((i) => ({ kind: "invite" as const, id: i.id, name: "", email: i.email, role: i.role as Tables["profiles"]["role"], status: "invited" as const, expires: i.expires_at, invited: i.created_at }));
  const order = { admin: 0, instructor: 1, grader: 2, student: 3 };
  return [...people, ...pending].sort((a, b) => order[a.role] - order[b.role] || (a.name || a.email).localeCompare(b.name || b.email));
}

export async function auditLog() {
  const db = await getDb();
  return (await db.select("audit_log")).sort((a, b) => b.at.localeCompare(a.at));
}

export async function reportCourses() {
  const db = await getDb();
  return (await cards(db, (await db.select("courses")).filter((c) => c.status !== "draft" && c.status !== "open"))).sort((a, b) => b.starts_on.localeCompare(a.starts_on));
}

export type { Assignment, Course };
