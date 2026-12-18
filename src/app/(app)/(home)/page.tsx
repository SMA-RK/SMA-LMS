import { redirect } from "next/navigation";
import { Hd } from "@/components/PageHeader";
import { badgeTotal, courseBadges, getViewer, instructorHome, studentHome } from "@/lib/queries";
import { ActBtn } from "@/components/client";
import { BtnLink, Empty, List, Row, SecH, Tile, Tiles } from "@/components/ui";
import { DueCard, JoinButton, MessageButton, SessionCard } from "@/components/views/common";
import { withdrawRequest } from "@/lib/actions";
import { courseSlot, tzLabel, firstName, fmtDue, fmtTime, fmtToday, fmtWhen, greeting, plural, startsLabel } from "@/lib/format";
import Link from "next/link";

export default async function Home() {
  const v = (await getViewer())!;
  if (v.role === "grader") redirect("/grade");
  if (v.role === "admin") redirect("/admin");
  return v.role === "student" ? <StudentHome /> : <InstructorHome />;
}

async function StudentHome() {
  const v = (await getViewer())!;
  const h = await studentHome(v);
  const tz = v.time_zone;
  const attention = [
    ...h.updates.flatMap((u) => [
      u.sessions > 0 && <Row key={"s" + u.course.id} t={`Class schedule updated`} s={`${plural(u.sessions, "change")} this week · ${u.course.name}`} ic="calendar_badge_exclamationmark" ict="o" href={`/courses/${u.course.id}/sessions`} />,
      u.announcements > 0 && <Row key={"a" + u.course.id} t={plural(u.announcements, "new announcement")} s={u.course.name} ic="bell" ict="o" href={`/courses/${u.course.id}/announcements`} />,
      u.grades > 0 && <Row key={"g" + u.course.id} t={plural(u.grades, "new grade")} s={u.course.name} ic="checkmark_seal" ict="g" href={`/courses/${u.course.id}/grades`} />,
      u.files > 0 && <Row key={"f" + u.course.id} t={`${plural(u.files, "new item")} in course content`} s={u.course.name} ic="folder" href={`/courses/${u.course.id}/files`} />,
    ].filter(Boolean)),
  ];
  const badges = await courseBadges(v, h.mine.map((c) => c.id));
  // Overdue work is named as overdue, never as "coming up".
  const late = h.overdue.length, ahead = h.upcoming;
  const work = late && ahead ? `You have ${plural(late, "assignment")} overdue and ${ahead} coming up.`
    : late ? `You have ${plural(late, "assignment")} overdue.`
    : ahead ? `You have ${plural(ahead, "assignment")} coming up.` : null;
  const nl = h.next ? startsLabel(h.next.session.starts_at, tz, h.next.session.duration_min) : null;
  const summary = nl === "Today" || nl === "Live now" || nl?.startsWith("Starting") ? "You have class today." : work ? work : h.mine.length ? "You’re all caught up." : "Let’s find you a course.";
  return (
    <div className="wrapc">
      <Hd bar="Home" t={<>{greeting(tz)}, {firstName(v.full_name)}<span className="sub">{summary}</span></>} eye={fmtToday(tz)} />
      {h.cancelled.length > 0 && <div style={{ display: "grid", gap: 12, marginBottom: 12 }}>{h.cancelled.map((s) => <SessionCard key={s.id} session={s} course={s.course} tz={tz} student />)}</div>}
      {h.next ? <SessionCard session={h.next.session} course={h.next.course} tz={tz} student email={v.email} />
        : h.mine.length || h.overdue.length || h.soon.length ? null : (
        <Empty ic="book" t="No courses yet"><BtnLink href="/courses">Browse courses</BtnLink></Empty>
      )}
      {h.overdue.length + h.soon.length > 0 && <div style={{ display: "grid", gap: 12, marginTop: 12 }}>{[...h.overdue, ...h.soon].map((a) => <DueCard key={a.id} a={a} course={a.course.name} tz={tz} />)}</div>}
      {attention.length > 0 && (
        <>
          <SecH t="Needs your attention" />
          <List>{attention}</List>
        </>
      )}
      {h.due.length > 0 && (
        <>
          <SecH t="Coming up" />
          <List>{h.due.map((a) => <Row key={a.id} t={a.title} s={`Due ${fmtDue(a.due_at, tz)} · ${a.courseName}`} ic="doc_text" ict="o" href={`/assignments/${a.id}`} />)}</List>
        </>
      )}
      {(h.mine.length > 0 || h.requested.length > 0) && (
        <>
          <SecH t="My courses"><Link href="/courses">Browse courses</Link></SecH>
          {h.mine.length > 0 && (
            <Tiles>
              {h.mine.map((c) => <Tile key={c.id} href={`/courses/${c.id}`} t={c.name} badge={badgeTotal(badges.get(c.id))} v={courseSlot(c, tz).time || "Schedule coming soon"} s={[courseSlot(c, tz).days, c.instructor].filter(Boolean).join(" · ")} />)}
            </Tiles>
          )}
          {h.requested.length > 0 && (
            <div className="mt2"><List>
              {h.requested.map((c) => <Row key={c.id} t={c.name} s="Waiting for approval" ic="hourglass" rt={<ActBtn action={withdrawRequest.bind(null, c.id)} label="Withdraw" cls="t sm" />} chev={false} />)}
            </List></div>
          )}
        </>
      )}
    </div>
  );
}

async function InstructorHome() {
  const v = (await getViewer())!;
  const h = await instructorHome(v);
  const tz = v.time_zone;
  const items = [
    ...h.tonight.slice(0, 1).map(({ session, course }) => (
      course.has_zoom
        ? <Row key={"s" + session.id} t={startsLabel(session.starts_at, tz) === "Tomorrow" ? "Next session" : "Start today’s session"} s={`${course.name} · ${session.topic} · ${fmtTime(session.starts_at, tz)} ${tzLabel(tz)}`} ic="videocam" ict="o" chev={false} rt={<JoinButton topic={session.topic} student={false} cls="p sm" sessionId={session.id} />} />
        : <Row key={"s" + session.id} t="Add the Zoom link" s={`Needed for ${course.name} · ${session.topic} · ${fmtTime(session.starts_at, tz)} ${tzLabel(tz)}`} ic="videocam" ict="o" href={`/courses/${course.id}`} />
    )),
    ...h.drafts.map(({ assignment, count }) => (
      <Row key={"d" + assignment.id} t={`Approve ${plural(count, "grade")}`} s={assignment.title} ic="checkmark_seal" ict="o" href={`/assignments/${assignment.id}/submissions?f=approve`} />
    )),
    ...h.requests.map(({ course, count }) => (
      <Row key={"r" + course.id} t={plural(count, "join request")} s={course.name} ic="person_badge_plus" ict="o" href={`/courses/${course.id}/people?ppl=requests`} />
    )),
  ];
  const badges = await courseBadges(v, h.mine.map((c) => c.id));
  const tasks = items.length - Math.min(1, h.tonight.length);
  const summary = tasks ? `${plural(tasks, "thing needs", "things need")} you today.` : h.tonight.length ? "Just class today." : "Nothing needs you today.";
  return (
    <div className="wrapc">
      <Hd bar="Today" t={<>{greeting(tz)}, {firstName(v.full_name)}<span className="sub">{summary}</span></>} eye={fmtToday(tz)} />
      {items.length ? <List>{items}</List> : <Empty ic="checkmark_circle" t="You’re all set" s="New grades to approve and join requests show up here." />}
      {h.missing.length > 0 && (
        <>
          <SecH t="Worth a check-in" />
          <List>{h.missing.map((m) => <Row key={m.id} t={m.name} s={`Hasn’t submitted ${m.titles.join(", ")}`} av={m.name} chev={false} rt={<MessageButton courseId={m.courseId} studentId={m.id} name={m.name} />} />)}</List>
        </>
      )}
      {h.mine.length > 0 && (
        <>
          {/* New courses are created from Courses; Home only gives the way into each one. */}
          <SecH t="Teaching"><Link href="/courses">All courses</Link></SecH>
          <Tiles>
            {h.mine.map((c) => <Tile key={c.id} href={`/courses/${c.id}`} t={c.name} badge={badgeTotal(badges.get(c.id))} v={courseSlot(c, tz).time || "No schedule yet"} s={[courseSlot(c, tz).days, `${c.taken} of ${c.seats} seats`].filter(Boolean).join(" · ")} />)}
          </Tiles>
        </>
      )}
    </div>
  );
}

