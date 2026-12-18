import { notFound, redirect } from "next/navigation";
import { Hd } from "@/components/PageHeader";
import { courseFor, getViewer, studentOverview, type WorkState } from "@/lib/queries";
import { removeStudent } from "@/lib/actions";
import { ActBtn } from "@/components/client";
import { Banner, Empty, GradeBadge, List, Pill, Row, SecH, Tile, Tiles } from "@/components/ui";
import { MessageButton } from "@/components/views/common";
import { fmtDay, fmtDue, fmtTime, fmtWhen, plural, tzLabel } from "@/lib/format";

/**
 * Staff: one student in one place. Their assignments with grades, their
 * attendance, and how they're doing in the other courses the viewer teaches
 * them in. Nothing from courses the viewer doesn't teach (see studentOverview).
 */
export default async function StudentOverviewPage({ params }: { params: Promise<{ id: string; studentId: string }> }) {
  const { id, studentId } = await params;
  const v = (await getViewer())!;
  if (v.role === "grader") redirect(`/grade/${id}/${studentId}`);
  const cv = await courseFor(v, id);
  if (!cv?.teaches) notFound();
  const d = await studentOverview(v, id, studentId);
  if (!d) notFound();
  const { student: s, here: h, others } = d;
  const tz = v.time_zone;
  const c = cv.course;

  const label: Record<WorkState, React.ReactNode> = {
    graded: null, draft: null,
    submitted: <Pill c="o">To grade</Pill>,
    missing: <Pill c="r">Missing</Pill>,
    upcoming: <Pill>Not due yet</Pill>,
  };

  return (
    <div className="wrapc">
      <Hd back={{ href: `/courses/${id}/people`, label: "People" }} t={s.full_name} s={`${tzLabel(s.time_zone)} Time`} eye={c.name} />
      {!h.removed && c.status !== "closed" && (
        <div className="actions" style={{ margin: "-8px 0 24px" }}>
          <MessageButton courseId={id} studentId={s.id} name={s.full_name} />
          <ActBtn action={removeStudent.bind(null, id, s.id)} label="Remove from course" cls="d sm" confirm={{ title: `Remove ${s.full_name}?`, msg: `They lose access to ${c.name}. Their submissions and grades are kept.`, ok: "Remove" }} />
        </div>
      )}
      {h.removed && <Banner n icon="person_crop_circle_badge_xmark">Removed from this course. Their work and grades are kept.</Banner>}

      <Tiles cols={3}>
        <Tile href="#work" ic="doc_text" t="Assignments" tone={h.missing ? "r" : ""}
          v={h.dueSoFar ? `${h.handedIn} of ${h.dueSoFar} handed in` : h.work.length ? "None due yet" : "None yet"}
          s={h.missing ? `${plural(h.missing, "assignment")} missing` : h.toGrade ? `${plural(h.toGrade, "submission")} to grade` : h.dueSoFar ? "Nothing missing" : undefined} />
        <Tile href="#work" ic="checkmark_seal" t="Grades"
          v={h.average == null ? "No grades yet" : `${h.average}% average`}
          s={h.average == null ? (h.toGrade ? `${plural(h.toGrade, "submission")} being graded` : undefined) : `From ${plural(h.released, "released grade")}`} />
        <Tile href="#attendance" ic="person_crop_circle_badge_checkmark" t="Attendance"
          v={h.attendance.pct == null ? "Nothing recorded yet" : `${h.attendance.present} of ${h.attendance.held} classes`}
          s={h.attendance.pct == null ? undefined : `${h.attendance.pct}% attended`} />
      </Tiles>

      <section id="work">
        <SecH t="Assignments" />
        {h.work.length ? (
          <List>
            {h.work.map(({ assignment: a, sub, grade, state }) => {
              const open = !!sub;
              return (
                <Row key={a.id} t={a.title} ic="doc_text" ict={state === "missing" ? "r" : state === "submitted" ? "o" : ""} dim={state === "upcoming"}
                  s={sub ? `Handed in ${fmtWhen(sub.submitted_at!, tz)}${sub.is_late ? " · late" : ""}` : `Due ${fmtDue(a.due_at, tz)} ${tzLabel(tz)}`}
                  rt={grade ? <GradeBadge score={grade.score} points={a.points} draft={grade.status === "draft"} /> : label[state]}
                  href={open ? `/grade/${id}/${s.id}/${a.id}` : undefined} chev={open} />
              );
            })}
          </List>
        ) : <Empty ic="doc_text" t="No assignments yet" />}
      </section>

      <section id="attendance">
        <SecH t="Attendance" />
        {h.classes.length ? (
          <List>
            {h.classes.map(({ session: x, status, minutes }) => (
              <Row key={x.id} t={`${fmtDay(x.starts_at, tz)} · ${fmtTime(x.starts_at, tz)} ${tzLabel(tz)}`} chev={false}
                s={[x.topic, minutes ? `${minutes} min in class` : null].filter(Boolean).join(" · ")}
                ic={status === "present" ? "checkmark_circle" : "xmark_circle"} ict={status === "present" ? "g" : "r"}
                rt={status === "present" ? <Pill c="g">Present</Pill> : <Pill c="r">Absent</Pill>} />
            ))}
          </List>
        ) : <Empty ic="calendar" t="No classes recorded yet" />}
      </section>

      {others.length > 0 && (
        <section>
          <SecH t={v.role === "admin" ? "Their other courses" : "Other courses you teach them in"} />
          <List>
            {others.map((o) => (
              <Row key={o.course.id} t={o.course.name} ic="book" href={`/courses/${o.course.id}/students/${s.id}`}
                s={[
                  o.average == null ? "No grades yet" : `${o.average}% average`,
                  o.attendance.pct == null ? null : `${o.attendance.present} of ${o.attendance.held} classes`,
                  o.missing ? `${o.missing} missing` : null,
                  o.removed ? "removed" : o.course.status === "closed" ? "closed" : null,
                ].filter(Boolean).join(" · ")} />
            ))}
          </List>
        </section>
      )}
    </div>
  );
}
