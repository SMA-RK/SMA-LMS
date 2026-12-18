// Shared pieces used by several screens.
import { createCourse, messageStudent } from "@/lib/actions";
import { LengthField } from "@/components/LengthField";
import { domains, getViewer } from "@/lib/queries";
import { InfoSheet, JoinGate, SessionWhen, SheetForm, ZoomLink } from "@/components/client";
import { getSettings } from "@/lib/queries";
import { Banner, BtnLink, Fl, I } from "@/components/ui";
import { changesClocks, COURSE_TZ, shiftSlot, firstName, fmtDay, fmtDue, fmtTime, fmtWhen, startsLabel, tzLabel, WEEKDAYS } from "@/lib/format";
import type { Assignment, Session } from "@/lib/data/types";

/** Join / Start session: a sheet explaining Zoom sign-in, with the meeting link. */
export function JoinButton({ topic, student, email, cls = "p l", sessionId, openMin = 10 }: { topic: string; student: boolean; email?: string; cls?: string; sessionId: string; openMin?: number }) {
  return (
    <InfoSheet trigger={{ label: student ? "Join session" : "Start session", cls, icon: "videocam" }} title={student ? "Join session" : "Start session"}>
      <div style={{ textAlign: "center", padding: "6px 0 4px" }}>
        <div className="ico o" style={{ width: 56, height: 56, margin: "0 auto 14px" }}><I n="videocam" /></div>
        <div style={{ font: "600 20px/1.3 var(--display)" }}>{topic}</div>
        <p style={{ color: "var(--ink2)", margin: "6px 0 18px" }}>
          {student ? <>Sign in to Zoom as <b style={{ color: "var(--ink)" }}>{email}</b></> : `You’ll join as host. Students can join from ${openMin} minutes before the start.`}
        </p>
        <ZoomLink href={`/join/${sessionId}`} label={student ? "Open Zoom" : "Open Zoom as host"} />
      </div>
    </InfoSheet>
  );
}

/**
 * The big class card: "Starting in 10 minutes · Topic · Course · time" with Join session.
 * A cancelled class shows as "Session cancelled" with the instructor's note and no Join button.
 */
export async function SessionCard({ session: s, course, tz, student, email, showCourse = true }: {
  session: Session; course: { name: string; has_zoom: boolean }; tz: string; student: boolean; email?: string; showCourse?: boolean;
}) {
  const openMin = (await getSettings()).join_open_min;
  const at = Date.now();
  const when = `${fmtTime(s.starts_at, tz)} ${tzLabel(tz)}`;
  const label = startsLabel(s.starts_at, tz, s.duration_min);
  const day = label === "Today" || label === "Tomorrow" ? label : fmtDay(s.starts_at, tz);
  if (s.status === "cancelled") {
    return (
      <div className="next off">
        <div>
          <div className="when"><I n="xmark_circle" />Session cancelled · {day}</div>
          <h3>{s.topic}</h3>
          <p>{showCourse ? `${course.name} · ` : ""}{when}{s.note ? ` · ${s.note}` : ""}</p>
        </div>
      </div>
    );
  }
  // Before joining opens, students see when it will.
  const locked = <button type="button" className="btn s l" disabled><I n="lock" />Opens {openMin} min before start</button>;
  const card = (
    <div className="next">
      <div>
        <SessionWhen at={at} start={s.starts_at} minutes={s.duration_min} fallback={label === "Today" ? "Today" : label === "Tomorrow" ? "Tomorrow" : "Next session"} />
        <h3>{s.topic}</h3>
        <p>{showCourse ? `${course.name} · ` : ""}{label === "Today" || label === "Tomorrow" || label?.startsWith("Starting") || label === "Live now" ? when : fmtWhen(s.starts_at, tz)}</p>
      </div>
      <div className="actions">
        {course.has_zoom
          ? (student
            ? <JoinGate at={at} start={s.starts_at} minutes={s.duration_min} openMin={openMin} before={locked}><JoinButton topic={s.topic} student email={email} sessionId={s.id} openMin={openMin} /></JoinGate>
            : <JoinButton topic={s.topic} student={false} sessionId={s.id} openMin={openMin} />)
          : <span className="note" style={{ margin: 0 }}>No Zoom link yet</span>}
      </div>
    </div>
  );
  // Once the class is over the card goes away, for staff as well as students.
  return <JoinGate at={at} start={s.starts_at} minutes={s.duration_min} openMin={0} before={card}>{card}</JoinGate>;
}

/**
 * An assignment card on the student's Home, under the class card: due within a
 * day, or overdue and still not submitted (it stays until they submit).
 */
export function DueCard({ a, course, tz }: { a: Assignment; course: string; tz: string }) {
  const ms = Date.parse(a.due_at) - Date.now();
  const late = ms <= 0, hrs = Math.max(1, Math.round(ms / 3600_000));
  return (
    <div className={late ? "next late" : "next"}>
      <div>
        <div className="when"><I n={late ? "exclamationmark_circle" : "clock"} />{late ? "Overdue" : `Due in ${hrs} hour${hrs === 1 ? "" : "s"}`}</div>
        <h3>{a.title}</h3>
        <p>{course} · {late ? `was due ${fmtDue(a.due_at, tz)}` : `due ${fmtDue(a.due_at, tz)}`}{late ? " · late work is accepted" : ""}</p>
      </div>
      <div className="actions"><BtnLink href={`/assignments/${a.id}`} cls="p l">Submit</BtnLink></div>
    </div>
  );
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Weekly class schedule: weekday chips, start time and length, in the viewer's zone (`tz`). */
export function ScheduleFields({ days, time, duration, tz }: { days: number[]; time: string; duration: number; tz: string }) {
  const zone = tzLabel(tz);
  return (
    <>
      <Fl label="Class days" name="days">
        <div className="daypick">
          {WEEKDAYS.map((d, i) => (
            <label key={d}><input type="checkbox" name="days" value={i + 1} defaultChecked={days.includes(i + 1)} /><span className="chip">{d}</span></label>
          ))}
        </div>
      </Fl>
      <div className="two">
        <Fl label={`Start time (${zone})`} name="time"><input className="inp" type="time" name="time" defaultValue={time.slice(0, 5)} step={900} /></Fl>
        <Fl label="Length" name="duration">
          <LengthField value={duration} />
        </Fl>
      </div>
      {changesClocks(tz) && <Banner>Classes keep a fixed India time. When clocks change in your time zone, they move by one hour for you. After each change, open Weekly schedule and save the time you want again.</Banner>}
    </>
  );
}
export async function NewCourseButton({ cls = "p" }: { cls?: string }) {
  const [ds, v] = await Promise.all([domains(), getViewer()]);
  const tz = v?.time_zone ?? COURSE_TZ;
  const slot = shiftSlot([1, 2, 3, 4, 5], "21:30", COURSE_TZ, tz); // suggest the usual 9:30 PM IST slot, in the viewer's zone
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + ((8 - now.getUTCDay()) % 7 || 7) + 21));
  const end = new Date(start.getTime() + 53 * 86_400_000); // Friday of week 8
  return (
    <SheetForm trigger={{ label: "New course", cls, icon: "plus" }} title="New course" ok="Create" action={createCourse} go>
      <Fl label="Course name" name="name"><input className="inp" name="name" placeholder="AI/ML Batch 9" /></Fl>
      <Fl label="Subject">
        <select className="inp" name="domain_id">{ds.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
      </Fl>
      <div className="two">
        <Fl label="Starts"><input className="inp" type="date" name="starts_on" defaultValue={ymd(start)} /></Fl>
        <Fl label="Ends" name="ends_on"><input className="inp" type="date" name="ends_on" defaultValue={ymd(end)} /></Fl>
      </div>
      <ScheduleFields days={slot.days} time={slot.time} duration={90} tz={tz} />
      <Fl label="Seats" name="seats"><input className="inp" name="seats" inputMode="numeric" defaultValue="40" /></Fl>
      <Fl label={<>Description <span style={{ fontWeight: 400 }}>(shown to students)</span></>}><textarea className="inp" name="description" placeholder="One or two sentences on what they’ll learn." /></Fl>
      <Fl label="Open for enrollment">
        <select className="inp" name="status"><option value="open">Open for requests</option><option value="draft">Draft</option></select>
      </Fl>
    </SheetForm>
  );
}

export function MessageButton({ courseId, studentId, name }: { courseId: string; studentId: string; name: string }) {
  return (
    <SheetForm trigger={{ label: "Message", cls: "t sm" }} title={`Message ${firstName(name)}`} ok="Send" action={messageStudent.bind(null, courseId, studentId)}>
      <Fl label="To"><input className="inp" readOnly value={name} /></Fl>
      <Fl label="Message" name="body"><textarea className="inp" name="body" defaultValue={`Hi ${firstName(name)}, I noticed a couple of assignments are missing. Is everything okay? Happy to help you catch up.`} /></Fl>
    </SheetForm>
  );
}
