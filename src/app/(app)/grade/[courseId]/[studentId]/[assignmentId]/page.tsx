import { notFound } from "next/navigation";
import { Hd } from "@/components/PageHeader";
import { getViewer, gradingView } from "@/lib/queries";
import { claimSubmission } from "@/lib/actions";
import { readObject } from "@/lib/storage";
import type { SubmissionFile } from "@/lib/data/types";
import { TopBar } from "@/components/client";
import { Banner, BtnLink, Empty, I, GradeBadge } from "@/components/ui";
import { GradeForm, PreviewTabs } from "@/components/views/GradeForm";
import { firstName, fmtSize, fmtWhen } from "@/lib/format";

const TEXT = new Set(["py", "sql", "csv", "txt", "md", "r", "json", "tsv", "html", "css", "js", "ts", "java", "c", "cpp", "yaml", "yml"]);
const MAX_LINES = 400;

type NbCell = { cell_type: string; source: string | string[]; outputs?: { text?: string | string[]; data?: Record<string, string | string[]>; ename?: string; evalue?: string }[]; execution_count?: number | null };
const joinSrc = (s: string | string[] | undefined) => (Array.isArray(s) ? s.join("") : s ?? "");

async function preview(f: SubmissionFile) {
  const ext = f.file_type || (f.file_name.split(".").pop() ?? "").toLowerCase();
  const pre = (s: string) => <pre>{s}</pre>;
  if (ext === "pdf") return <iframe title={f.file_name} src={`/files/sub/${f.id}?inline=1`} style={{ width: "100%", height: 560, border: 0, display: "block" }} />;
  if (["png", "jpg", "jpeg", "gif"].includes(ext)) return <div style={{ padding: 16 }}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/files/sub/${f.id}?inline=1`} alt={f.file_name} style={{ maxWidth: "100%" }} /></div>;
  if (ext === "zip") {
    const l = f.zip_listing ?? [];
    return pre(`${f.file_name} · ${l.length} files\n\n${l.map((e) => `  ${e.name.padEnd(40)} ${fmtSize(e.size)}`).join("\n")}`);
  }
  const bytes = ext === "ipynb" || TEXT.has(ext) ? await readObject("submissions", f.storage_path) : null;
  if (!bytes) return <div className="card empty" style={{ border: 0 }}><I n="doc" /><b>No preview for .{ext}</b><div>Download it to look at it.</div></div>;
  const text = new TextDecoder().decode(bytes);
  if (ext === "ipynb") {
    try {
      const nb = JSON.parse(text) as { cells?: NbCell[] };
      return (
        <pre>
          {(nb.cells ?? []).map((c, i) => {
            const outs = (c.outputs ?? []).map((o) => o.ename ? `${o.ename}: ${o.evalue}` : joinSrc(o.text ?? o.data?.["text/plain"])).filter(Boolean).join("\n");
            return (
              <span key={i}>
                <div className="cell"><small style={{ color: "var(--ink2)" }}>{c.cell_type === "code" ? `In [${c.execution_count ?? " "}]` : "Markdown"}</small>{"\n"}{joinSrc(c.source)}</div>
                {outs && <div className="cell o"><small style={{ color: "var(--ink2)" }}>Out [{c.execution_count ?? " "}]</small>{"\n"}{outs}</div>}
              </span>
            );
          })}
        </pre>
      );
    } catch {
      return pre("This notebook couldn’t be read.");
    }
  }
  const lines = text.split("\n");
  return pre(lines.slice(0, MAX_LINES).join("\n") + (lines.length > MAX_LINES ? `\n…  ${lines.length - MAX_LINES} more lines` : ""));
}

export default async function GradePage({ params }: { params: Promise<{ courseId: string; studentId: string; assignmentId: string }> }) {
  const { courseId, studentId, assignmentId } = await params;
  const v = (await getViewer())!;
  if (v.role === "student") notFound();
  // Graders hold the submission while they have it open; instructors don't.
  const claim = v.role === "grader" ? await claimSubmission(await subId(v, assignmentId, studentId)).catch(() => null) : null;
  const d = await gradingView(v, assignmentId, studentId);
  const back = v.role === "grader" ? { href: `/grade/${courseId}/${studentId}`, label: "Back" } : { href: `/assignments/${assignmentId}/submissions`, label: "Submissions" };
  if (!d) {
    return (
      <div className="wrapc">
        <TopBar back={back} />
        <Empty ic="exclamationmark_circle" t="This submission isn’t available" s="Another grader may have finished it."><BtnLink href={back.href} cls="s">Back</BtnLink></Empty>
      </div>
    );
  }
  const { assignment: a, sub: s, student, grade: g } = d;
  const stu = firstName(student.full_name);
  const held = (claim && !claim.ok) || d.heldBy;
  const approved = g?.status === "approved";
  const tabs = await Promise.all(d.files.map(async (f) => ({ name: f.file_name, href: `/files/sub/${f.id}`, node: await preview(f) })));

  return (
    <div className="wrapc">
      <Hd back={back} t={student.full_name} s={`${a.title} · submitted ${fmtWhen(s.submitted_at!, v.time_zone)}${s.is_late ? " · late" : ""}`} eye={d.course.name} />
      {held ? <Banner icon="lock">{d.heldBy || "Another grader"} has this open. You can look, but wait for them to finish before grading.</Banner>
        : !d.teaches ? <div className="hold"><I n="lock" /> Other graders can’t open this while you have it.</div>
        : g?.status === "draft" ? <Banner>Draft from {d.gradedBy}. Approve it to release it to {stu}, or change the scores first.</Banner>
        : approved ? <Banner icon="checkmark_seal">Released to {stu}. Changing it sends them the new grade.</Banner> : null}
      <div className="gv">
        {s.repo_url ? (
          <div className="card pad">
            <div className="eyebrow" style={{ display: "flex", gap: 6, alignItems: "center" }}><I n="chevron_left_slash_chevron_right" /> Handed in on GitHub</div>
            <p style={{ margin: "8px 0 4px", font: "500 17px/1.4 var(--font)", wordBreak: "break-all" }}>{s.repo_url.replace("https://github.com/", "")}</p>
            <p className="note" style={{ margin: "0 0 14px" }}>{stu} keeps pushing to this repository. Look at its history up to the due date.</p>
            <a className="btn s" href={s.repo_url} target="_blank" rel="noopener"><I n="arrow_up_right" />Open on GitHub</a>
          </div>
        ) : tabs.length ? <PreviewTabs tabs={tabs} /> : <Empty ic="doc" t="No files" />}
        {held || (!d.teaches && approved) ? (
          <div className="card pad"><p style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>{approved ? <>Released grade <GradeBadge score={g!.score} points={a.points} /></> : "Grading is locked while another grader has it."}</p></div>
        ) : (
          <GradeForm submissionId={s.id} points={a.points} student={stu} teaches={d.teaches} isDraft={g?.status === "draft"}
            rubric={d.rubric.map((r) => ({ id: r.id, label: r.label, max: r.max_points }))} initial={g?.criterion_scores ?? null} feedback={g?.feedback ?? ""}
            next={back.href} />
        )}
      </div>
    </div>
  );
}

async function subId(v: { id: string }, assignmentId: string, studentId: string) {
  const { getDb } = await import("@/lib/data");
  const [s] = await (await getDb()).select("submissions", { assignment_id: assignmentId, student_id: studentId });
  return s?.id ?? "";
}
