import { notFound, redirect } from "next/navigation";
import { Hd } from "@/components/PageHeader";
import { getSettings, getViewer, studentAssignment } from "@/lib/queries";
import { BtnLink, Empty, I, List, Row, FileRow } from "@/components/ui";
import { UploadBox, DeleteSubmission, LinkBox } from "@/components/views/UploadBox";
import { fmtDue, fmtSize, fmtWhen } from "@/lib/format";

export default async function AssignmentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ replace?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const v = (await getViewer())!;
  if (v.role !== "student") redirect(`/assignments/${id}/submissions`);
  const d = await studentAssignment(v, id);
  if (!d || !d.assignment.published_at) notFound();
  const { assignment: a, course: c, submission: s, files, grade: g, rubric } = d;
  const tz = v.time_zone;
  const past = Date.parse(a.due_at) < Date.now();
  const blocked = past && a.late_policy === "block";
  const closed = c.status === "closed";
  const gh = a.submit_via === "github";
  const types = a.allowed_types.length ? a.allowed_types.map((t) => "." + t).join(", ") : "Any file type";
  // Replacing is only offered before the due date; the database refuses it after (migration 0011).
  const edit = !s || (sp.replace === "1" && !past);
  const max = a.max_upload_mb ?? (await getSettings()).max_upload_mb;
  const back = `/courses/${c.id}/assignments`;

  const fileList = gh ? (
    s?.repo_url ? (
      <>
        <h2>Your repository</h2>
        <List>
          <a className="row ic" href={s.repo_url} target="_blank" rel="noopener">
            <span className="ico o"><I n="chevron_left_slash_chevron_right" /></span>
            <span className="tx"><span className="t1" style={{ display: "block" }}>{s.repo_url.replace("https://github.com/", "")}</span><span className="t2" style={{ display: "block" }}>On GitHub</span></span>
            <span className="rt"><i className="f7-icons chev">arrow_up_right</i></span>
          </a>
        </List>
      </>
    ) : null
  ) : (
    <>
      <h2>Your files</h2>
      <List>
        {files.map((f) => <FileRow key={f.id} name={f.file_name} meta={fmtSize(f.size_bytes)} href={`/files/sub/${f.id}`} />)}
      </List>
    </>
  );

  let body: React.ReactNode;
  if (g && s) {
    body = (
      <>
        <div className="card pad">
          <div className="eyebrow" style={{ color: "var(--green)" }}><I n="checkmark_seal" /> Graded</div>
          <div style={{ font: "600 40px/1 var(--display)", letterSpacing: "-.035em", fontVariantNumeric: "tabular-nums", margin: "6px 0 4px" }}>
            {g.score}<span style={{ fontSize: 24, color: "var(--ink2)" }}>/{a.points}</span><span style={{ fontSize: 15, color: "var(--ink2)", marginLeft: 10, letterSpacing: 0 }}>{Math.round((g.score / a.points) * 100)}%</span>
          </div>
          {g.feedback && <p style={{ margin: "10px 0 0", whiteSpace: "pre-wrap" }}>{g.feedback}</p>}
        </div>
        {g.criterion_scores && rubric.length > 0 && (
          <>
            <h2>Rubric</h2>
            <List>{rubric.map((r) => <Row key={r.id} t={r.label} rt={<><b style={{ color: "var(--ink)" }}>{g.criterion_scores![r.id] ?? "–"}</b>/{r.max_points}</>} />)}</List>
          </>
        )}
        {fileList}
      </>
    );
  } else if (s && !edit) {
    body = (
      <>
        <div className="card pad" style={{ display: "flex", gap: 16, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
          <div>
            <div className="eyebrow" style={{ color: "var(--green)", display: "flex", gap: 6, alignItems: "center" }}>
              <I n="checkmark_circle" /> Submitted {fmtWhen(s.submitted_at!, tz)}{s.is_late ? " · late" : ""}
            </div>
            <div style={{ color: "var(--ink2)" }}>{gh
              ? (past ? "Your grader looks at the repository now. The due date has passed, so the link can’t be changed." : `Keep pushing to it. You can change or remove the link until ${fmtDue(a.due_at, tz)}.`)
              : past ? "Your grader will look at it soon. The due date has passed, so it can’t be changed." : `Your grader will look at it soon. You can replace or delete it until ${fmtDue(a.due_at, tz)}.`}</div>
          </div>
          {!past && !closed && (
            <div className="actions">
              <DeleteSubmission assignmentId={a.id} />
              <BtnLink href={`/assignments/${a.id}?replace=1`} cls="s">{gh ? "Change link" : "Replace files"}</BtnLink>
            </div>
          )}
        </div>
        {fileList}
      </>
    );
  } else if (closed) {
    body = <Empty ic="lock" t="This course is closed" />;
  } else if (blocked) {
    body = <Empty ic="clock" t="Submissions are closed" s="Late work isn’t accepted" />;
  } else {
    body = gh ? <LinkBox assignmentId={a.id} current={s?.repo_url} late={past} onCancel={s ? `/assignments/${a.id}` : undefined} />
      : <UploadBox assignmentId={a.id} types={a.allowed_types} maxMb={max} late={past} replacing={!!s} onCancel={s ? `/assignments/${a.id}` : undefined} />;
  }

  return (
    <div className="wrapc">
      <Hd back={{ href: back, label: c.name }} t={a.title} s={`Due ${fmtDue(a.due_at, tz)} · ${a.points} points`} eye={c.name} />
      <div className="card pad" style={{ marginBottom: 24 }}>
        <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{a.instructions || "See the session notes."}</p>
        <p className="note" style={{ margin: "10px 0 0" }}>{gh ? "Hand in a GitHub repository link" : `Accepted files: ${types}`}{a.late_policy === "block" ? " · Late work isn’t accepted" : ""}</p>
      </div>
      {body}
    </div>
  );
}
