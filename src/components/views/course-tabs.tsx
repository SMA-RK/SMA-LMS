// The course page's tabs (prototype CT.*), shared by students, instructors and admins.
import { LengthField } from "@/components/LengthField";
import Link from "next/link";
import type { Viewer, CourseCard } from "@/lib/queries";
import * as Q from "@/lib/queries";
import * as A from "@/lib/actions";
import { ActBtn, SheetForm } from "@/components/client";
import { Banner, BtnLink, Empty, Fl, I, List, Pill, Row, SecH, Seg, Av, GradeBadge, Tile, Tiles } from "@/components/ui";
import { ScheduleFields, SessionCard } from "./common";
import { AnnounceForm, AssignmentActions, AssignmentSheet, CourseFileDrop, NoteDrop, RequestsPicker } from "./course-client";
import { COURSE_TZ, courseWhen, shiftSlot, fmtDay, fmtDue, fmtLongDate, fmtSize, fmtTime, fmtWhen, parseSchedule, plural, relTime, startsLabel, tzLabel, utcToZoned } from "@/lib/format";

type Ctx = { v: Viewer; cv: { course: CourseCard; teaches: boolean; adminView: boolean; enrolled: boolean }; sp: Record<string, string> };

/**
 * The course's landing page: the next class, what to finish setting up, and one
 * tile per section with what is in it. The tiles are the way into each section;
 * the sections themselves don't repeat what is here.
 */
export async function Home({ v, cv }: Ctx) {
  const c = cv.course;
  const stu = !cv.teaches;
  const tz = v.time_zone; // the viewer's device zone; every time on the page is in it
  const [h, sessions, files, anns, badges, zoomUrl] = await Promise.all([
    Q.courseHome(c.id), Q.courseSessions(c.id), Q.courseFiles(c.id), Q.courseAnnouncements(c.id), Q.courseBadges(v, [c.id]), stu ? null : Q.courseZoomUrl(c.id),
  ]);
  const b = badges.get(c.id);
  const base = `/courses/${c.id}`;
  const upcoming = sessions.filter((s) => s.status === "scheduled" && Date.parse(s.starts_at) + s.duration_min * 60_000 > Date.now());
  // Next class, short enough for one line of a tile: "Today, 9:30 PM" or "Mon 21 Dec, 9:30 PM"; the time zone goes underneath.
  const nextWhen = h.next ? (() => { const l = startsLabel(h.next.starts_at, tz, h.next.duration_min); return l === "Live now" ? "Live now" : `${l === "Today" || l === "Tomorrow" ? l : fmtDay(h.next.starts_at, tz)}, ${fmtTime(h.next.starts_at, tz)}`; })() : null;
  const zone = tzLabel(tz);
  const recordings = files.filter((f) => f.kind === "recording").length;
  const content = `${plural(files.length - recordings, "file")}${recordings ? ` · ${plural(recordings, "recording")}` : ""}`;
  const live = c.status !== "draft" && c.status !== "closed";

  // Each tile reads as a sentence: the section, the one fact worth knowing, then quiet context.
  let tiles: React.ReactNode;
  if (stu) {
    const work = await Q.courseAssignmentsStudent(v, c.id);
    const open = work.filter((w) => !w.submission && Date.parse(w.assignment.due_at) > Date.now());
    const graded = work.filter((w) => w.grade?.status === "approved").length;
    tiles = (
      <Tiles>
        <Tile href={`${base}/assignments`} t="Assignments" ic="doc_text" badge={b?.assignments} tone={open.length ? "o" : ""}
          v={open.length ? `${open.length} to hand in` : work.length ? "All handed in" : "None yet"}
          s={open.length ? `Next due ${fmtDue(open[0].assignment.due_at, tz)}` : work.length ? plural(work.length, "assignment") : "Your instructor adds them here"} />
        <Tile href={`${base}/sessions`} t="Sessions" ic="calendar" badge={b?.sessions} v={nextWhen ?? "Nothing scheduled"} s={upcoming.length ? `${zone} · ${plural(upcoming.length, "class", "classes")} to go` : c.meet_time ? courseWhen(c, tz) : undefined} />
        <Tile href={`${base}/files`} t="Course content" ic="folder" badge={b?.files} v={files.length ? content : "Nothing yet"} s={files.length ? "Slides, notes and recordings" : "Slides and recordings land here"} />
        <Tile href={`${base}/announcements`} t="Announcements" ic="bell" badge={b?.announcements} v={h.latest ? `Posted ${relTime(h.latest.created_at)}` : "None yet"} s={anns.length ? plural(anns.length, "announcement") : "From your instructor"} />
        <Tile href={`${base}/grades`} t="Grades" ic="checkmark_seal" badge={b?.grades} v={graded ? `${graded} released` : "None yet"} s="Released after your instructor reviews them" />
      </Tiles>
    );
  } else {
    const work = await Q.courseAssignmentsStaff(c.id);
    const drafts = work.reduce((t, w) => t + w.drafts, 0), ungraded = work.reduce((t, w) => t + w.ungraded, 0);
    tiles = (
      <Tiles>
        <Tile href={`${base}/assignments`} t="Assignments" ic="doc_text"
          v={ungraded ? `${ungraded} to grade` : work.length ? "All graded" : "None yet"} s={work.length ? plural(work.length, "assignment") : "Create the first one"} />
        <Tile href={`${base}/sessions`} t="Sessions" ic="calendar" v={nextWhen ?? "Nothing scheduled"} s={upcoming.length ? `${zone} · ${plural(upcoming.length, "class", "classes")} to go` : c.meet_time ? courseWhen(c, tz) : "Set the weekly schedule"} />
        <Tile href={`${base}/files`} t="Course content" ic="folder" v={files.length ? content : "Nothing yet"} s={files.length ? "Slides, notes and recordings" : "Upload slides and notes"} />
        <Tile href={`${base}/announcements`} t="Announcements" ic="bell" v={h.latest ? `Posted ${relTime(h.latest.created_at)}` : "None yet"} s={anns.length ? plural(anns.length, "announcement") : "Post one to the class"} />
        <Tile href={`${base}/grades`} t="Grades" ic="checkmark_seal" badge={b?.grades} tone={drafts ? "o" : ""} v={drafts ? `${drafts} to release` : "All released"} s={drafts ? "Drafts from your graders" : "Export them from Grades"} />
        <Tile href={`${base}/people${b?.people ? "?ppl=requests" : ""}`} t="People" ic="person_2" badge={b?.people} v={`${c.taken} of ${c.seats} seats`} s={`${plural(h.graders, "grader")}${b?.people ? ` · ${plural(b.people, "request")}` : ""}`} />
      </Tiles>
    );
  }

  const scheduled = !!(c.meet_days.length && c.meet_time);
  const setup = !stu && c.status !== "closed" && (!c.has_zoom || !h.assignments || !h.graders || !scheduled);
  return (
    <>
      {h.next && live && <div style={{ marginBottom: 24 }}><SessionCard session={h.next} course={c} tz={tz} student={stu} email={v.email} showCourse={false} /></div>}
      {setup && (
        <>
          <SecH t="Get this course ready" />
          <List>
            {/* Every step opens the place where it's done, finished or not. */}
            <ZoomForm course={c} url={zoomUrl} row={<Row t="Add the Zoom link" s={c.has_zoom ? "Done · change it any time" : "Students join sessions from it"} ic={c.has_zoom ? "checkmark_circle" : "circle"} ict={c.has_zoom ? "g" : ""} button />} />
            <Row t="Add a grader" s={h.graders ? `${h.graders} added` : "Optional. Without one, you grade everything"} ic={h.graders ? "checkmark_circle" : "circle"} ict={h.graders ? "g" : ""} href={`${base}/people?ppl=graders`} />
            <Row t="Create the first assignment" s={h.assignments ? `${h.assignments} created` : "Students are emailed when it’s published"} ic={h.assignments ? "checkmark_circle" : "circle"} ict={h.assignments ? "g" : ""} href={`${base}/assignments`} />
            <Row t="Set the weekly schedule" s={scheduled ? courseWhen(c, tz) : "Classes appear on the calendar from it"} ic={scheduled ? "checkmark_circle" : "circle"} ict={scheduled ? "g" : ""} href={`${base}/sessions`} />
          </List>
        </>
      )}
      <SecH t="In this course" />
      {tiles}
      {h.latest && (
        <>
          <SecH t="Latest announcement"><Link href={`${base}/announcements`}>See all</Link></SecH>
          <div className="card"><div className="ann"><b>{h.latest.title}</b><p>{h.latest.body}</p><small>{relTime(h.latest.created_at)}</small></div></div>
        </>
      )}
      {stu && (
        <>
          <SecH t="Instructor" />
          <List><Row t={c.instructor} s="Instructor" av={c.instructor} /></List>
        </>
      )}
      {!stu && !cv.adminView && c.status !== "closed" && (
        <>
          <SecH t="Course status" />
          <List>
            <Row t={c.status === "open" ? "Open for enrollment" : c.status === "running" ? "Running" : "Draft"} s="Closing makes the course read-only for students" ic="book" chev={false}
              rt={<ActBtn action={A.closeCourse.bind(null, c.id)} label="Close course" cls="d sm" confirm={{ title: `Close ${c.name}?`, msg: `Students keep read-only access. Their uploads are deleted after ${(await Q.getSettings()).retention_days} days, with reminders first.`, ok: "Close course" }} />} />
          </List>
        </>
      )}
      {cv.adminView && c.status !== "closed" && <p className="note">Only {c.instructor} can close this course.</p>}
    </>
  );
}

function ZoomForm({ course, url = null, row }: { course: CourseCard; url?: string | null; row?: React.ReactNode }) {
  return (
    <SheetForm trigger={{ label: course.has_zoom ? "Edit" : "Add", cls: "t sm" }} row={row} title="Zoom link" ok="Save" action={A.setZoomUrl.bind(null, course.id)}>
      <Fl label="Meeting link" name="url" hint="One recurring meeting, signed-in users only">
        <input className="inp" name="url" type="url" defaultValue={url ?? ""} placeholder="https://zoom.us/j/…" />
      </Fl>
    </SheetForm>
  );
}

export async function Assignments({ v, cv }: Ctx) {
  const c = cv.course;
  if (!cv.teaches) {
    const rows = await Q.courseAssignmentsStudent(v, c.id);
    if (!rows.length) return <Empty ic="doc_text" t="No assignments yet" />;
    return (
      <List>
        {rows.map(({ assignment: a, submission: s, grade: g }) => {
          const past = Date.parse(a.due_at) < Date.now();
          const rt = g?.status === "approved" ? <GradeBadge score={g.score} points={a.points} /> : s ? <Pill c="g">Submitted</Pill> : past ? <Pill>Not submitted</Pill> : <Pill c="o">Due {fmtDay(a.due_at, v.time_zone)}</Pill>;
          return <Row key={a.id} t={a.title} s={`Due ${fmtDue(a.due_at, v.time_zone)} · ${a.points} points`} ic="doc_text" ict={past ? "" : "o"} rt={rt} href={`/assignments/${a.id}`} />;
        })}
      </List>
    );
  }
  const [rows, people, settings] = await Promise.all([Q.courseAssignmentsStaff(c.id), Q.coursePeople(c.id), Q.getSettings()]);
  const defaultMb = settings.max_upload_mb;
  return (
    <>
      {c.status !== "closed" && <div className="actions right" style={{ margin: "-8px 0 14px" }}><AssignmentSheet courseId={c.id} graders={people.graders} defaultMb={defaultMb} /></div>}
      {rows.length ? (
        <List>
          {rows.map(({ assignment: a, graders, drafts, ungraded, edit }) => (
            <div key={a.id} className="rowx">
            <Row t={a.title} s={`Due ${fmtDue(a.due_at, v.time_zone)} ${tzLabel(v.time_zone)} · Graders: ${graders.join(", ") || "you"}`} ic="doc_text" href={`/assignments/${a.id}/submissions`}
              rt={drafts ? <Pill c="o">{drafts} to approve</Pill> : ungraded ? <Pill>{ungraded} ungraded</Pill> : <Pill c="g">Up to date</Pill>} />
            {c.status !== "closed" && <AssignmentActions courseId={c.id} graders={people.graders} a={edit} defaultMb={defaultMb} />}
            </div>
          ))}
        </List>
      ) : <Empty ic="doc_text" t="No assignments yet" />}
    </>
  );
}

export async function Sessions({ v, cv, sp }: Ctx) {
  const c = cv.course;
  const stu = !cv.teaches;
  if (!stu && sp.s) return <AttendanceDetail courseId={c.id} sessionId={sp.s} tz={v.time_zone} />;
  const tz = v.time_zone; // the viewer's device zone; every time on the page is in it
  const [sessions, seenAt, zoomUrl] = await Promise.all([Q.courseSessions(c.id), stu ? Q.lastSeen(v, c.id, "sessions") : undefined, stu ? null : Q.courseZoomUrl(c.id)]);
  const notOver = (s: { starts_at: string; duration_min: number }) => Date.parse(s.starts_at) + s.duration_min * 60_000 > Date.now();
  const upcoming = sessions.filter(notOver);
  const past = sessions.length - upcoming.length;
  const all = sp.all === "1";
  const shown = all ? upcoming : upcoming.filter((s) => Date.parse(s.starts_at) < Date.now() + 14 * 864e5);
  const restorable = upcoming.filter((s) => s.status === "cancelled").length;
  const today = (iso: string, minutes?: number) => startsLabel(iso, tz, minutes);
  const changed = (s: { updated_at: string }) => stu && seenAt !== undefined && s.updated_at > seenAt;
  const pill = (s: (typeof sessions)[number]) => {
    const l = today(s.starts_at, s.duration_min);
    if (s.status === "cancelled") return <Pill c="r">Cancelled</Pill>;
    if (l === "Live now") return <Pill c="g">Live now</Pill>;
    if (l === "Today" || l?.startsWith("Starting")) return <Pill c="o">Today</Pill>;
    if (changed(s)) return <Pill c="o">Updated</Pill>;
    return null;
  };
  const when = (iso: string) => `${fmtDay(iso, tz)} · ${fmtTime(iso, tz)} ${tzLabel(tz)}`;
  const sub = (s: (typeof sessions)[number]) => [s.topic, s.status === "cancelled" && s.note ? s.note : null, changed(s) && s.status !== "cancelled" ? "Time or topic changed" : null].filter(Boolean).join(" · ");
  const list = shown.length ? (
    <List>
      {shown.map((s) => {
        const row = <Row key={s.id} t={when(s.starts_at)} s={sub(s)} ic={s.status === "cancelled" ? "xmark_circle" : "calendar"} ict={s.status === "cancelled" ? "r" : today(s.starts_at) === "Today" ? "o" : ""} dim={s.status === "cancelled"} button={!stu} rt={pill(s)} chev={!stu} />;
        return stu ? row : <SessionForm key={s.id} courseId={c.id} session={s} row={row} tz={tz} length={c.meet_duration_min} />;
      })}
    </List>
  ) : <Empty ic="calendar" t="No upcoming classes" />;
  const more = upcoming.length - shown.length;
  return (
    <>
      {!stu && (
        <>
          <List>
            <ZoomForm course={c} url={zoomUrl} row={<Row t="Zoom meeting link" s={zoomUrl ?? "Not set"} ic="link" ict="o" button />} />
            <ScheduleForm course={c} tz={tz} row={<Row t="Weekly schedule" s={c.meet_days.length && c.meet_time ? `${courseWhen(c, tz)} · ${c.meet_duration_min} min · ${fmtLongDate(c.starts_on)} to ${fmtLongDate(c.ends_on)}` : "Not set"} ic="calendar" ict="o" button />} />
            <CancelForm courseId={c.id} tz={tz} row={<Row t="Cancel classes" s="One date or a range" ic="xmark_circle" ict="r" button />} />
            {restorable > 0 && <RestoreForm courseId={c.id} tz={tz} row={<Row t="Restore cancelled classes" s={`${plural(restorable, "upcoming class", "upcoming classes")} cancelled`} ic="arrow_counterclockwise" ict="o" button />} />}
          </List>
        </>
      )}
      <SecH t={all ? "All upcoming classes" : "Next two weeks"}>{!stu && <SessionForm courseId={c.id} tz={tz} length={c.meet_duration_min} />}</SecH>
      {list}
      {more > 0 && <p className="note"><Link href={`/courses/${c.id}/sessions?all=1`}>Show all {upcoming.length} upcoming classes</Link></p>}
      {stu ? <MyAttendance v={v} courseId={c.id} /> : <CourseAttendance courseId={c.id} tz={tz} />}
    </>
  );
}

/** "80% · 8/10" tinted like grades; a dash before any attendance is recorded. */
export function AttCell({ a }: { a: { present: number; held: number; pct: number | null } }) {
  if (a.pct == null) return <span style={{ color: "var(--ink3)" }} title="No attendance recorded yet">—</span>;
  return <span className={`gb ${a.pct >= 80 ? "hi" : a.pct >= 60 ? "mid" : "lo"}`} title={`Attended ${a.present} of ${a.held} classes`}><b>{a.pct}%</b><span>· {a.present}/{a.held}</span></span>;
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const attPill = (st: string | null | undefined) => st === "present" ? <Pill c="g">Present</Pill> : st === "absent" ? <Pill c="r">Absent</Pill> : <Pill>Not recorded</Pill>;

async function MyAttendance({ v, courseId }: { v: Viewer; courseId: string }) {
  const a = await Q.myAttendance(v, courseId);
  if (!a.list.length) return null;
  return (
    <>
      <SecH t="Your attendance" />
      <p className="note" style={{ marginTop: -6 }}>{a.counted ? `${a.present} of ${plural(a.counted, "class", "classes")} (${pct(a.present, a.counted)}%)` : "Nothing recorded yet"} · join Zoom as {v.email}</p>
      <List>
        {a.list.slice(0, 10).map(({ session: s, row }) => (
          <Row key={s.id} t={`${fmtDay(s.starts_at, v.time_zone)} · ${s.topic}`} s={row?.minutes ? `${row.minutes} min in class` : row?.clicked_at ? "You pressed Join" : undefined} ic="checkmark_circle" ict={row?.status === "present" ? "g" : row?.status === "absent" ? "r" : ""} rt={attPill(row?.status)} chev={false} />
        ))}
      </List>
    </>
  );
}

async function CourseAttendance({ courseId, tz }: { courseId: string; tz: string }) {
  const a = await Q.courseAttendance(courseId);
  if (!a.past.length) return null;
  return (
    <>
      <SecH t="Attendance by class" />
      <List>
        {a.past.slice(0, 10).map(({ session: s, present, marked, clicked }) => (
          <Row key={s.id} t={`${fmtDay(s.starts_at, tz)} · ${s.topic}`} href={`/courses/${courseId}/sessions?s=${s.id}`}
            s={marked ? `${present} of ${a.enrolled} present${s.attendance_synced_at ? "" : " · marked by hand"}` : clicked ? `Not synced yet · ${clicked} pressed Join` : "Not synced yet"}
            ic="person_2" ict={marked ? "g" : ""} rt={marked ? <b className="num-m">{pct(present, a.enrolled)}%</b> : null} />
        ))}
      </List>
      {a.syncedCount > 0 && (
        <>
          <SecH t="Attendance by student" />
          <List>
            {a.students.map((st) => (
              <Row key={st.id} t={st.name} av={st.name} s={`${st.present} of ${plural(st.counted, "class", "classes")}`} href={`/courses/${courseId}/students/${st.id}`}
                rt={<AttCell a={{ present: st.present, held: st.counted, pct: st.counted ? pct(st.present, st.counted) : null }} />} />
            ))}
          </List>
        </>
      )}
    </>
  );
}

async function AttendanceDetail({ courseId, sessionId, tz }: { courseId: string; sessionId: string; tz: string }) {
  const d = await Q.sessionAttendance(sessionId);
  if (!d || d.session.course_id !== courseId) return <Empty ic="calendar" t="Class not found" />;
  const s = d.session;
  const need = Math.ceil((s.duration_min * d.minPct) / 100);
  const present = d.students.filter((x) => x.row?.status === "present").length;
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link href={`/courses/${courseId}/sessions`}>‹ All sessions</Link></p>
      <SecH t={`${fmtDay(s.starts_at, tz)} · ${fmtTime(s.starts_at, tz)} ${tzLabel(tz)} · ${s.topic}`}>
        <ActBtn action={A.syncAttendance.bind(null, s.id)} label={s.attendance_synced_at ? "Sync again" : "Sync from Zoom"} cls="s sm" />
      </SecH>
      <p className="note" style={{ marginTop: -6 }}>
        {present} of {d.students.length} present · {s.attendance_synced_at ? `synced ${relTime(s.attendance_synced_at)}` : "not synced yet"} · present = {d.minPct}% of how long the class really ran in Zoom (at most {s.duration_min} min, so {need}+ min if it ran the full time) · your own marks are never changed by a sync
      </p>
      <List>
        {d.students.map(({ id, name, row }) => (
          <Row key={id} t={name} av={name} chev={false}
            s={[row?.minutes ? `${row.minutes} min in Zoom${row.first_join ? ` · joined ${fmtTime(row.first_join, tz)}` : ""}` : s.attendance_synced_at ? "Not found in Zoom" : null, row?.clicked_at ? `pressed Join ${fmtTime(row.clicked_at, tz)}` : null, row?.source === "manual" ? "marked by you" : null].filter(Boolean).join(" · ") || "No record yet"}
            rt={<span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>{attPill(row?.status)}
              <ActBtn action={A.setAttendance.bind(null, s.id, id, row?.status === "present" ? "absent" : "present")} label={row?.status === "present" ? "Mark absent" : "Mark present"} cls="t sm" /></span>} />
        ))}
      </List>
      {s.zoom_unmatched.length > 0 && (
        <>
          <SecH t="In Zoom but not matched" />
          <p className="note" style={{ marginTop: -6 }}>If one of these is a student, mark them present above.</p>
          <List>{s.zoom_unmatched.map((u, i) => <Row key={i} t={u.name} s={`${u.email ?? "No email"} · ${u.minutes} min`} ic="questionmark_circle" chev={false} />)}</List>
        </>
      )}
    </>
  );
}

function ScheduleForm({ course: c, row, tz }: { course: CourseCard; row: React.ReactNode; tz: string }) {
  // Stored in IST; shown and edited in the viewer's own zone (the action converts back).
  const ist = c.meet_time ? { days: c.meet_days, time: c.meet_time.slice(0, 5) } : parseSchedule(c.schedule_text) ?? { days: [1, 2, 3, 4, 5], time: "21:30" };
  const guess = shiftSlot(ist.days, ist.time, COURSE_TZ, tz);
  return (
    <SheetForm trigger={{ label: "Edit" }} row={row} title="Weekly schedule" ok="Save schedule" action={A.setCourseSchedule.bind(null, c.id)}>
      <ScheduleFields days={guess.days} time={guess.time} duration={c.meet_duration_min} tz={tz} />
      <small className="note" style={{ margin: 0 }}>{fmtLongDate(c.starts_on)} to {fmtLongDate(c.ends_on)}</small>
    </SheetForm>
  );
}

/** Cancel every class on one date or a range. Putting classes back is its own action (RestoreForm). */
function CancelForm({ courseId, row, tz }: { courseId: string; row: React.ReactNode; tz: string }) {
  const tomorrow = utcToZoned(new Date(Date.now() + 864e5).toISOString(), tz).ymd;
  return (
    <SheetForm trigger={{ label: "Cancel classes" }} row={row} title="Cancel classes" ok="Cancel classes" cancel="Keep classes" danger action={A.cancelSessions.bind(null, courseId)}>
      <input type="hidden" name="mode" value="cancel" />
      <div className="two">
        <Fl label="Date" name="from"><input className="inp" type="date" name="from" defaultValue={tomorrow} /></Fl>
        <Fl label="Until" opt name="to"><input className="inp" type="date" name="to" /></Fl>
      </div>
      <Fl label="Note for students" opt name="note"><input className="inp" name="note" maxLength={200} placeholder="e.g. Public holiday. We resume on Monday." /></Fl>
      <small className="note" style={{ margin: 0 }}>Students see the cancellation on Home and Sessions.</small>
    </SheetForm>
  );
}

/** Put cancelled classes on one date or a range back on the calendar. */
function RestoreForm({ courseId, row, tz }: { courseId: string; row: React.ReactNode; tz: string }) {
  const tomorrow = utcToZoned(new Date(Date.now() + 864e5).toISOString(), tz).ymd;
  return (
    <SheetForm trigger={{ label: "Restore classes" }} row={row} title="Restore cancelled classes" ok="Restore classes" action={A.cancelSessions.bind(null, courseId)}>
      <input type="hidden" name="mode" value="restore" />
      <div className="two">
        <Fl label="Date" name="from"><input className="inp" type="date" name="from" defaultValue={tomorrow} /></Fl>
        <Fl label="Until" opt name="to"><input className="inp" type="date" name="to" /></Fl>
      </div>
      <small className="note" style={{ margin: 0 }}>Only cancelled classes on these dates come back. Others are left alone.</small>
    </SheetForm>
  );
}

function SessionForm({ courseId, session, row, tz, length }: { courseId: string; session?: { id: string; starts_at: string; topic: string; status: string; duration_min: number }; row?: React.ReactNode; tz: string; length: number }) {
  const z = session ? utcToZoned(session.starts_at, tz) : { ymd: utcToZoned(new Date(Date.now() + 86_400_000).toISOString(), tz).ymd, hhmm: "21:30" };
  return (
    <SheetForm trigger={{ label: "Add session", cls: "t sm", icon: "plus" }} row={row} title={session ? fmtDay(session.starts_at, tz) : "Add session"} ok={session ? "Save" : "Add"} action={A.saveSession.bind(null, courseId, session?.id ?? null)}>
      <Fl label="Topic" name="topic"><input className="inp" name="topic" defaultValue={session?.topic} placeholder="e.g. Office hours" /></Fl>
      <div className="two">
        <Fl label="Date" name="date"><input className="inp" type="date" name="date" defaultValue={z.ymd} /></Fl>
        <Fl label={`Start time (${tzLabel(tz)})`}><input className="inp" type="time" name="time" defaultValue={z.hhmm} step={60} /></Fl>
      </div>
      <Fl label="Length" name="duration" hint="Only this class. The weekly schedule keeps its own length."><LengthField value={session?.duration_min ?? length} /></Fl>
      {session && (session.status === "cancelled"
        ? <ActBtn action={A.setSessionStatus.bind(null, session.id, "scheduled")} label="Restore session" cls="s w" />
        : <ActBtn action={A.setSessionStatus.bind(null, session.id, "cancelled")} label="Cancel this session" cls="d w" />)}
    </SheetForm>
  );
}

/** Course content, as folders. ?dir= is the folder being viewed. Students also keep their own notes here. */
export async function Files({ cv, sp }: Ctx) {
  const c = cv.course;
  const ins = cv.teaches;
  const [all, notes] = await Promise.all([Q.courseFiles(c.id), ins ? [] : Q.myNotes(c.id)]);
  const dir = (sp.dir ?? "").replace(/^\/+|\/+$/g, "");
  const base = `/courses/${c.id}/files`;
  const link = (d: string) => (d ? `${base}?dir=${encodeURIComponent(d)}` : base);
  const under = (f: { folder: string }) => (dir ? f.folder === dir || f.folder.startsWith(dir + "/") : true);
  const here = all.filter((f) => f.folder === dir);
  // the folders directly inside this one, with how many files each holds
  const subs = new Map<string, number>();
  for (const f of all.filter(under)) {
    const rest = dir ? f.folder.slice(dir.length + 1) : f.folder;
    if (f.folder !== dir && rest) { const name = rest.split("/")[0]; subs.set(name, (subs.get(name) ?? 0) + 1); }
  }
  if (dir && !here.length && !subs.size) return <><Crumbs dir={dir} link={link} /><Empty ic="folder" t="This folder is empty or was removed" /></>;
  const open = c.status !== "closed";
  return (
    <>
      {ins && open && (
        <>
          <CourseFileDrop courseId={c.id} into={dir} />
          <div className="actions" style={{ justifyContent: "space-between", margin: "12px 0 16px" }}>
            <span>{dir && <ActBtn action={A.removeCourseFolder.bind(null, c.id, dir)} label="Remove this folder" cls="d sm" confirm={{ title: `Remove ${dir.split("/").pop()}?`, msg: "Everything in it goes too, including folders inside it. Students won’t see them any more.", ok: "Remove" }} />}</span>
            <SheetForm trigger={{ label: "Add recording link", cls: "s sm", icon: "link" }} title="Recording link" ok="Add" action={A.addRecordingLink.bind(null, c.id)}>
              <Fl label="Title" name="title"><input className="inp" name="title" placeholder="Recording – Ensembles" /></Fl>
              <Fl label="Link" name="url" hint="Google Drive or unlisted YouTube"><input className="inp" name="url" type="url" placeholder="https://drive.google.com/…" /></Fl>
            </SheetForm>
          </div>
        </>
      )}
      {!ins && (
        <div className="actions" style={{ justifyContent: "flex-end", margin: "-8px 0 16px" }}>
          <a className="btn s sm" href={`/api/course-zip?course=${c.id}`} download><I n="arrow_down_circle" />Download everything (.zip)</a>
        </div>
      )}
      {dir && <Crumbs dir={dir} link={link} />}
      {here.length || subs.size ? (
        <List>
          {[...subs].sort(([a], [b]) => a.localeCompare(b)).map(([name, n]) => (
            <Row key={"d:" + name} t={name} s={plural(n, "file")} ic="folder" href={link(dir ? `${dir}/${name}` : name)} />
          ))}
          {here.map((f) => {
            const href = f.kind === "recording" ? f.url! : `/files/course/${f.id}`;
            const meta = f.kind === "recording" ? `Recording link · ${relTime(f.created_at)}` : `${fmtSize(f.size_bytes)} · ${relTime(f.created_at)}`;
            return ins ? (
              <Row key={f.id} t={<a href={href} target="_blank" rel="noopener" style={{ color: "inherit" }}>{f.title}</a>} s={meta} ic={f.kind === "recording" ? "play_rectangle" : "doc_richtext"} ict="o" chev={false}
                rt={<ActBtn action={A.removeCourseFile.bind(null, f.id)} label="Remove" cls="d sm" confirm={{ title: `Remove ${f.title}?`, msg: "Students won’t see it any more.", ok: "Remove" }} />} />
            ) : (
              <a key={f.id} className="row ic" href={href} target="_blank" rel="noopener">
                <span className="ico o"><I n={f.kind === "recording" ? "play_rectangle" : "doc_richtext"} /></span>
                <span className="tx"><span className="t1" style={{ display: "block" }}>{f.title}</span><span className="t2" style={{ display: "block" }}>{meta}</span></span>
                <span className="rt"><i className="f7-icons chev">{f.kind === "recording" ? "arrow_up_right" : "arrow_down_circle"}</i></span>
              </a>
            );
          })}
        </List>
      ) : <Empty ic="folder" t="Nothing here yet" />}
      {!ins && !dir && (
        <section>
          <SecH t="Your notes" />
          {open && <NoteDrop courseId={c.id} />}
          {notes.length > 0 && (
            <div style={{ marginTop: open ? 12 : 0 }}>
              <List>
                {notes.map((n) => (
                  <Row key={n.id} t={<a href={`/files/note/${n.id}`} style={{ color: "inherit" }}>{n.title}</a>} s={`${fmtSize(n.size_bytes)} · ${relTime(n.created_at)}`} ic="doc_text" chev={false}
                    rt={<ActBtn action={A.removeNote.bind(null, n.id)} label="Delete" cls="d sm" confirm={{ title: `Delete ${n.title}?`, msg: "It’s removed from your notes and your course download.", ok: "Delete" }} />} />
                ))}
              </List>
            </div>
          )}
          {!open && !notes.length && <Empty ic="doc_text" t="No notes" />}
        </section>
      )}
    </>
  );
}

function Crumbs({ dir, link }: { dir: string; link: (d: string) => string }) {
  const parts = dir.split("/");
  return (
    <nav className="crumbs" aria-label="Folder">
      <Link href={link("")}>Course content</Link>
      {parts.map((p, i) => (
        <span key={i} style={{ display: "contents" }}>
          <I n="chevron_right" />
          {i === parts.length - 1 ? <b>{p}</b> : <Link href={link(parts.slice(0, i + 1).join("/"))}>{p}</Link>}
        </span>
      ))}
    </nav>
  );
}

export async function Announcements({ cv }: Ctx) {
  const c = cv.course;
  const list = await Q.courseAnnouncements(c.id);
  const ins = cv.teaches;
  return (
    <>
      {ins && c.status !== "closed" && <AnnounceForm courseId={c.id} />}
      {list.length ? (
        <div className="card">
          {list.map((a) => (
            <div className="ann" key={a.id}>
              <div style={{ display: "flex", gap: 12, justifyContent: "space-between" }}>
                <b>{a.title}</b>
                {ins && <ActBtn action={A.deleteAnnouncement.bind(null, a.id)} label="Delete" cls="d sm" confirm={{ title: "Delete this announcement?", msg: "Students won’t see it any more.", ok: "Delete" }} />}
              </div>
              <p>{a.body}</p>
              <small>{a.author} · {relTime(a.created_at)}</small>
            </div>
          ))}
        </div>
      ) : <Empty ic="bell" t="No announcements" />}
    </>
  );
}

export async function Grades({ v, cv }: Ctx) {
  const c = cv.course;
  if (!cv.teaches) return <StudentCourseGrades v={v} courseId={c.id} />;
  const gb = await Q.gradebook(c.id);
  const short = (t: string) => t.split(":")[0];
  return (
    <>
      <div className="actions" style={{ justifyContent: "space-between", margin: "-8px 0 14px" }}>
        <span className="note" style={{ margin: 0 }}>
          {gb.drafts.length ? <><span className="draft">{plural(gb.drafts.length, "draft grade")}</span> to approve</> : "All grades released"}
        </span>
        <div className="actions">
          <BtnLink href={`/api/export?course=${c.id}`} cls="s" icon="arrow_down_doc">Export</BtnLink>
          {gb.drafts.length > 0 && <ActBtn action={A.approveGrades.bind(null, gb.drafts)} label={`Approve ${gb.drafts.length}`} confirm={{ title: `Release ${plural(gb.drafts.length, "grade")}?`, msg: "Students see them straight away and get an email.", ok: "Release", red: false }} />}
        </div>
      </div>
      {gb.students.length ? (
        <div className="tw">
          <table>
            <thead><tr><th>Student</th>{gb.assignments.map((a) => <th key={a.id} className="num" title={a.title}>{short(a.title)}</th>)}</tr></thead>
            <tbody>
              {gb.students.map((s) => (
                <tr key={s.id}>
                  <td><Link href={`/courses/${c.id}/students/${s.id}`}>{s.name}</Link></td>
                  {gb.assignments.map((a) => {
                    const x = gb.cell(a.id, s.id);
                    const past = Date.parse(a.due_at) < Date.now();
                    return (
                      <td key={a.id} className="num">
                        {!x ? <span style={{ color: "var(--ink2)", fontSize: 13 }}>{past ? "Missing" : "Not submitted"}</span> : (
                          <span className="gcell">
                            {x.grade ? <Link href={`/grade/${c.id}/${s.id}/${a.id}`} aria-label={`${x.grade.status === "draft" ? "Draft grade" : "Grade"} ${x.grade.score} of ${a.points}`}><GradeBadge score={x.grade.score} points={a.points} draft={x.grade.status === "draft"} /></Link>
                              : <Link href={`/grade/${c.id}/${s.id}/${a.id}`} style={{ color: "var(--ink2)", fontSize: 13 }}>Ungraded</Link>}
                            <Link className="btn s sm" href={`/grade/${c.id}/${s.id}/${a.id}`} aria-label={`View ${s.name}’s submission for ${a.title}`}>View</Link>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty ic="person_2" t="No students yet" />}
    </>
  );
}

export async function StudentCourseGrades({ v, courseId }: { v: Viewer; courseId: string }) {
  const g = await Q.courseStudentGrades(v, courseId);
  return (
    <>
      {g.released.length ? (
        <List>{g.released.map(({ assignment: a, grade }) => <Row key={a.id} t={a.title} s={grade.feedback} rt={<GradeBadge score={grade.score} points={a.points} />} href={`/assignments/${a.id}`} />)}</List>
      ) : <Empty ic="checkmark_seal" t="No grades yet" />}
      {g.pending.length > 0 && <p className="note">{plural(g.pending.length, "assignment")} being graded</p>}
    </>
  );
}

export async function People({ cv, sp }: Ctx) {
  const c = cv.course;
  const p = await Q.coursePeople(c.id);
  const seg = sp.ppl ?? (p.requests.length ? "requests" : "students");
  const head = (
    <div className="actions" style={{ justifyContent: "space-between", margin: "-8px 0 16px" }}>
      <Seg name="ppl" base={`/courses/${c.id}/people`} cur={seg} opts={[["requests", `Requests${p.requests.length ? ` (${p.requests.length})` : ""}`], ["students", `Students (${p.students.length})`], ["graders", `Graders (${p.graders.length})`]]} />
      {seg === "graders" && (
        <SheetForm trigger={{ label: "Add grader", icon: "plus" }} title="Add grader" ok="Add" action={A.addCourseGrader.bind(null, c.id)}>
          <Fl label="Email" name="email" hint="Their grader account email. New graders are invited by an admin first."><input className="inp" name="email" type="email" placeholder="name@gmail.com" /></Fl>
        </SheetForm>
      )}
    </div>
  );
  if (seg === "requests")
    return <>{head}{p.requests.length ? <RequestsPicker seatsLeft={c.seats - c.taken} seats={c.seats} requests={p.requests.map((r) => ({ id: r.id, name: r.name, sub: `${tzLabel(r.tz)} Time · requested ${relTime(r.requested_at)}` }))} /> : <Empty ic="checkmark_circle" t="No requests" />}</>;
  if (seg === "graders")
    return (
      <>{head}{p.graders.length ? (
        <List>{p.graders.map((g) => <Row key={g.id} t={g.name} s={plural(g.assignments, "assignment")} av={g.name} chev={false}
          rt={<ActBtn action={A.removeCourseGrader.bind(null, c.id, g.id)} label="Remove" cls="d sm" confirm={g.assignments ? { title: `Remove ${g.name}?`, msg: `They’re grading ${plural(g.assignments, "assignment")}. Other graders on those keep going; if they were the only one, you’ll grade it.`, ok: "Remove" } : undefined} />} />)}</List>
      ) : <Empty ic="person_crop_circle_badge_checkmark" t="No graders yet" />}</>
    );
  return (
    <>
      {head}
      {p.students.length ? (
        <List>
          {p.students.map((s) => (
            <Row key={s.id} t={s.name} av={s.name} href={`/courses/${c.id}/students/${s.id}`}
              s={[s.avg === "—" ? "No grades yet" : `${s.avg} average`, s.att.pct == null ? null : `attended ${s.att.present} of ${s.att.held} classes`].filter(Boolean).join(" · ")} />
          ))}
        </List>
      ) : <Empty ic="person_2" t="No students yet" />}
    </>
  );
}

export { Banner };
