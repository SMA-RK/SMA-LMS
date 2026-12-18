import { NextResponse, type NextRequest } from "next/server";
import { flushOutbox } from "@/lib/email";
import { isMock } from "@/lib/data";
import { cleanAbandonedUploads } from "@/lib/cleanup";

// Daily job (Vercel Cron sends "Authorization: Bearer $CRON_SECRET"):
// 1. send any emails still waiting, 2. remind students 30 and 7 days before a
// closed course's uploads are deleted, 3. delete uploads (submissions and students' notes) past their date,
// 4. clear uploads abandoned mid-way (tab closed before "Submit" finished).
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return new NextResponse("Unauthorized", { status: 401 });
  if (isMock()) return NextResponse.json({ ok: true, mock: true });
  const { createAdminClient } = await import("@/lib/supabase/admin");
  const sb = createAdminClient();
  const today = new Date().toISOString().slice(0, 10);
  const plus = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

  // reminders
  let reminded = 0;
  for (const days of [30, 7]) {
    const { data: courses } = await sb.from("courses").select("id, name, files_expire_on").eq("status", "closed").eq("files_expire_on", plus(days));
    for (const c of courses ?? []) {
      const { data: en } = await sb.from("enrollments").select("student_id").eq("course_id", c.id).in("status", ["approved", "removed"]);
      const rows = (en ?? []).map((e) => ({ to_user_id: e.student_id, template: "files-expiring", data: { course: c.name, course_id: c.id, days, on: c.files_expire_on }, dedupe_key: `files-expiring:${c.id}:${e.student_id}:${days}` }));
      if (rows.length) { await sb.from("email_outbox").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }); reminded += rows.length; }
    }
  }

  // retention: delete students' own notes and submission files of courses past files_expire_on
  let deleted = 0;
  const { data: expired } = await sb.from("courses").select("id").eq("status", "closed").lte("files_expire_on", today);
  for (const c of expired ?? []) {
    const { data: notes } = await sb.from("student_notes").select("id, storage_path").eq("course_id", c.id).limit(1000);
    if (notes?.length) {
      const { error } = await sb.storage.from("notes").remove(notes.map((n) => n.storage_path));
      if (!error) { await sb.from("student_notes").delete().in("id", notes.map((n) => n.id)); deleted += notes.length; }
    }
    const { data: as } = await sb.from("assignments").select("id").eq("course_id", c.id);
    const aids = (as ?? []).map((a) => a.id);
    if (!aids.length) continue;
    const { data: subs } = await sb.from("submissions").select("id").in("assignment_id", aids);
    const sids = (subs ?? []).map((s) => s.id);
    if (!sids.length) continue;
    const { data: files } = await sb.from("submission_files").select("id, storage_path").in("submission_id", sids).is("deleted_at", null).limit(1000);
    if (!files?.length) continue;
    await sb.storage.from("submissions").remove(files.map((f) => f.storage_path));
    await sb.from("submission_files").update({ deleted_at: new Date().toISOString() }).in("id", files.map((f) => f.id));
    deleted += files.length;
  }

  const abandoned = await cleanAbandonedUploads(sb);

  const mail = await flushOutbox(200);
  return NextResponse.json({ ok: true, reminded, deleted, abandoned, ...mail });
}
