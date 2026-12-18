import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/data";
import { signedDownloadUrl } from "@/lib/storage";

// A student's own note. The row read goes through RLS (only the owner sees it), then a 60-second link.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [n] = await (await getDb()).select("student_notes", { id });
  if (!n) return new NextResponse("Not found", { status: 404 });
  return NextResponse.redirect(new URL(await signedDownloadUrl("notes", n.storage_path, n.title, n.title.endsWith(".pdf")), req.url));
}
