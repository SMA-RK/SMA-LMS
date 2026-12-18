import ExcelJS from "exceljs";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/data";
import { attendanceData, attStat, getViewer } from "@/lib/queries";

// Excel export for staff. Built from rows the caller can read, so RLS applies.
// Student email addresses are never included.
export async function GET(req: NextRequest) {
  const v = await getViewer();
  if (!v || (v.role !== "admin" && v.role !== "instructor")) return new NextResponse("Not allowed", { status: 403 });
  const db = await getDb();
  const want = req.nextUrl.searchParams.get("course") ?? "all";
  if (want === "all" && v.role !== "admin") return new NextResponse("Not allowed", { status: 403 });
  const courses = (want === "all" ? await db.select("courses") : await db.select("courses", { id: want })).filter((c) => v.role === "admin" || c.instructor_id === v.id);
  if (!courses.length) return new NextResponse("Not found", { status: 404 });
  const ids = courses.map((c) => c.id);
  const [enr, as, profiles] = await Promise.all([db.select("enrollments", { course_id: ids }), db.select("assignments", { course_id: ids }), db.select("profiles")]);
  const subs = as.length ? await db.select("submissions", { assignment_id: as.map((a) => a.id) }) : [];
  const grades = subs.length ? await db.select("grades", { submission_id: subs.map((s) => s.id) }) : [];
  const name = new Map(profiles.map((p) => [p.id, p.full_name]));
  const cname = new Map(courses.map((c) => [c.id, c.name]));
  const aMap = new Map(as.map((a) => [a.id, a]));
  const gMap = new Map(grades.map((g) => [g.submission_id, g]));

  const wb = new ExcelJS.Workbook();
  const sheet = (title: string, cols: string[], rows: (string | number | null)[][]) => {
    const ws = wb.addWorksheet(title);
    ws.addRow(cols).font = { bold: true };
    rows.forEach((r) => ws.addRow(r));
    ws.columns.forEach((c) => (c.width = 22));
  };
  sheet("Courses", ["Course", "Instructor", "Starts", "Ends", "Seats", "Status"], courses.map((c) => [c.name, name.get(c.instructor_id) ?? "", c.starts_on, c.ends_on, c.seats, c.status]));
  sheet("Students", ["Course", "Student", "Status", "Requested"], enr.map((e) => [cname.get(e.course_id) ?? "", name.get(e.student_id) ?? "", e.status, e.requested_at.slice(0, 10)]));
  sheet("Grades", ["Course", "Assignment", "Student", "Submitted", "Late", "Score", "Out of", "Status", "Graded by"], subs.filter((s) => s.current_version > 0).map((s) => {
    const a = aMap.get(s.assignment_id)!, g = gMap.get(s.id);
    return [cname.get(a.course_id) ?? "", a.title, name.get(s.student_id) ?? "", s.submitted_at?.slice(0, 16).replace("T", " ") ?? "", s.is_late ? "yes" : "", g?.score ?? null, a.points, g?.status ?? "ungraded", g ? name.get(g.graded_by ?? "") ?? "" : ""];
  }));
  const att = await attendanceData(ids);
  sheet("Attendance summary", ["Course", "Student", "Classes attended", "Classes held", "Attendance %"], enr.filter((e) => e.status === "approved").map((e) => {
    const a = attStat(att, e.course_id, e.student_id);
    return [cname.get(e.course_id) ?? "", name.get(e.student_id) ?? "", a.present, a.held, a.pct];
  }));
  const heldIds = new Set(att.counted);
  sheet("Attendance by class", ["Course", "Class (UTC)", "Topic", "Student", "Status", "Minutes in Zoom", "Recorded by"], att.sessions.filter((s) => heldIds.has(s.id)).flatMap((s) =>
    enr.filter((e) => e.course_id === s.course_id && e.status === "approved").map((e) => {
      const r = att.rows.find((x) => x.session_id === s.id && x.student_id === e.student_id);
      return [cname.get(s.course_id) ?? "", s.starts_at.slice(0, 16).replace("T", " "), s.topic, name.get(e.student_id) ?? "", r?.status ?? "absent", r?.minutes ?? 0, r?.source === "manual" ? "instructor" : r?.source === "zoom" ? "Zoom" : ""];
    })));
  const buf = await wb.xlsx.writeBuffer();
  const file = (want === "all" ? "smalearn-everything" : courses[0].name.replace(/\W+/g, "-").toLowerCase()) + ".xlsx";
  return new NextResponse(new Uint8Array(buf as ArrayBuffer), {
    headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${file}"` },
  });
}
