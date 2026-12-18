import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/data";
import { getViewer } from "@/lib/queries";
import { readObject, saveExport, type Bucket } from "@/lib/storage";
import { fmtWhen } from "@/lib/format";

// A student's whole course as one .zip, laid out as:
//   <Course>/README.txt
//   <Course>/Course content/<the instructor's folders and files>
//   <Course>/My notes/<their notes>
//   <Course>/Assignments/01 <title>/<their files, grade and feedback, or GitHub link>
// Every row and file is read as the student (RLS and Storage policies), so the zip
// holds only what they can already open. It is stored in the private exports bucket
// and handed out on a 60-second link, so its size isn't capped by the response limit.

// Supabase's Free plan stores files of up to 50 MB, and the zip is stored before it's handed out.
// Files that would take it past this are left out and listed in README.txt. Raise it on Supabase Pro.
const MAX_TOTAL = 45 * 1_048_576;
const STORED = /\.(zip|pdf|png|jpe?g|gif|mp4|mov|docx|xlsx|pptx|gz|7z)$/i; // already compressed: store as is

/** A name that is safe as a file or folder on Windows, macOS and Linux. */
/** A name that may carry folders ("src/model.py"): each part made safe, the folders kept. */
const safePath = (s: string) => s.split("/").filter(Boolean).map((p) => safe(p)).join("/");
const safe = (s: string) => s.replace(/\s*:\s*/g, " - ").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 120) || "untitled";

export async function GET(req: NextRequest) {
  const v = await getViewer();
  if (!v || v.role !== "student") return new NextResponse("Only students can download a course this way.", { status: 403 });
  const courseId = req.nextUrl.searchParams.get("course") ?? "";
  const db = await getDb();
  const [[course], [en]] = await Promise.all([db.select("courses", { id: courseId }), db.select("enrollments", { course_id: courseId, student_id: v.id })]);
  if (!course || !en || (en.status !== "approved" && en.status !== "removed")) return new NextResponse("Not found", { status: 404 });

  const [files, notes, assignments] = await Promise.all([
    en.status === "approved" ? db.select("course_files", { course_id: courseId }) : [],
    db.select("student_notes", { course_id: courseId }).catch(() => []),
    en.status === "approved" ? db.select("assignments", { course_id: courseId }) : [],
  ]);
  const published = assignments.filter((a) => a.published_at).sort((a, b) => a.due_at.localeCompare(b.due_at));
  const subs = published.length ? (await db.select("submissions", { student_id: v.id, assignment_id: published.map((a) => a.id) })).filter((s) => s.current_version > 0) : [];
  const [subFiles, grades] = subs.length
    ? await Promise.all([db.select("submission_files", { submission_id: subs.map((s) => s.id) }), db.select("grades", { submission_id: subs.map((s) => s.id) })])
    : [[], []];

  const zip = new JSZip();
  const root = zip.folder(safe(course.name))!;
  const used = new Set<string>();
  let total = 0, missing = 0;
  const skipped: string[] = [];
  /** Adds a file at a unique path ("name (2).ext" on a clash). */
  const put = (path: string, data: Uint8Array | string) => {
    let p = path, n = 2;
    while (used.has(p.toLowerCase())) { const dot = path.lastIndexOf("."); p = dot > path.lastIndexOf("/") ? `${path.slice(0, dot)} (${n++})${path.slice(dot)}` : `${path} (${n++})`; }
    used.add(p.toLowerCase());
    root.file(p, data, { compression: STORED.test(p) || typeof data === "string" && data.length < 512 ? "STORE" : "DEFLATE" });
  };
  const add = async (bucket: Bucket, storagePath: string, path: string) => {
    const bytes = await readObject(bucket, storagePath);
    if (!bytes) { missing++; return; }
    if (total + bytes.length > MAX_TOTAL) { skipped.push(path); return; }
    total += bytes.length;
    put(path, bytes);
  };

  {
    // Course content, in the instructor's folders. Recording links go in one text file.
    for (const f of files.filter((f) => f.kind === "note" && f.storage_path)) {
      const dir = f.folder ? f.folder.split("/").map(safe).join("/") + "/" : "";
      await add("course-files", f.storage_path!, `Course content/${dir}${safe(f.title)}`);
    }
    const recs = files.filter((f) => f.kind === "recording");
    if (recs.length) put("Course content/Recording links.txt", recs.map((r) => `${r.title}\n${r.url}\n`).join("\n"));

    for (const n of notes) await add("notes", n.storage_path, `My notes/${safePath(n.title)}`);

    // Assignments: one numbered folder each, in due-date order.
    const width = String(published.length).length;
    for (const [i, a] of published.entries()) {
      const s = subs.find((x) => x.assignment_id === a.id);
      const g = s ? grades.find((x) => x.submission_id === s.id && x.status === "approved") : undefined;
      const dir = `Assignments/${String(i + 1).padStart(width, "0")} ${safe(a.title)}`;
      const lines = [a.title, `Due ${fmtWhen(a.due_at, v.time_zone)}`, ""];
      if (!s) lines.push("Not handed in.");
      else {
        lines.push(`Handed in ${fmtWhen(s.submitted_at!, v.time_zone)}${s.is_late ? " (late)" : ""}`);
        if (s.repo_url) lines.push(`GitHub repository: ${s.repo_url}`);
        lines.push(g ? `Grade: ${g.score} / ${a.points} (${Math.round((g.score / a.points) * 100)}%)` : "Grade: not released yet");
        if (g?.feedback) lines.push("", "Feedback:", g.feedback);
      }
      put(`${dir}/About this assignment.txt`, lines.join("\n") + "\n");
      if (s?.repo_url) put(`${dir}/GitHub repository.url`, `[InternetShortcut]\nURL=${s.repo_url}\n`);
      for (const f of subFiles.filter((x) => s && x.submission_id === s.id && x.version === s.current_version && x.check_status === "ok" && !x.deleted_at)) {
        await add("submissions", f.storage_path, `${dir}/${safePath(f.file_name)}`);
      }
    }
  }

  put("README.txt", [
    course.name,
    `Downloaded ${fmtWhen(new Date().toISOString(), v.time_zone)} by ${v.full_name}`,
    "",
    "Course content   slides, notes and data your instructor shared, in their folders",
    "My notes         the notes you uploaded to this course",
    "Assignments      one folder per assignment: what you handed in, your grade and feedback",
    "                 (for GitHub assignments, a link to your repository)",
    ...(skipped.length ? ["", `Too big to fit in one download (over ${MAX_TOTAL / 1_048_576} MB), so these were left out. Download them one by one from the course:`, ...skipped.map((p) => "  " + p)] : []),
    ...(missing ? ["", `${missing} file${missing === 1 ? " was" : "s were"} no longer stored and couldn’t be included.`] : []),
  ].join("\n") + "\n");

  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
  const name = `${safe(course.name)}.zip`;
  return NextResponse.redirect(new URL(await saveExport(`course-zips/${v.id}/${course.id}.zip`, bytes, name), req.url));
}
