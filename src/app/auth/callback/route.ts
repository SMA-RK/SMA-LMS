import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

// Google sends people back here. A new account is a student (handle_new_user
// trigger). If they came from a staff invite link, the invite cookie holds the
// token: accept_invite checks it matches their Google email and sets the role.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  if (!code) return NextResponse.redirect(`${origin}/login?error=Missing+sign-in+code`);
  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(error?.message ?? "Sign-in failed")}`);

  const jar = await cookies();
  const token = jar.get("smelearn_invite")?.value;
  if (token) {
    jar.delete("smelearn_invite");
    const { data: r, error: e } = await createAdminClient().rpc("accept_invite", {
      p_token_hash: createHash("sha256").update(token).digest("hex"),
      p_user_id: data.user.id,
    });
    if (e || !(r as { ok?: boolean } | null)?.ok) {
      // The database text still says the old product name (migration 0002); show the current one.
      const reason = ((r as { reason?: string } | null)?.reason ?? e?.message ?? "This invite couldn’t be used.").replaceAll("SMELearn", "SMALearn");
      return NextResponse.redirect(`${origin}/invite/${encodeURIComponent(token)}?error=${encodeURIComponent(reason)}`);
    }
  }
  return NextResponse.redirect(`${origin}/`);
}
