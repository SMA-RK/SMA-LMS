import { redirect } from "next/navigation";
import { GoogleButton } from "@/components/GoogleButton";
import { AuthShell } from "@/components/AuthShell";
import { I } from "@/components/ui";
import { isMock } from "@/lib/data";
import { getViewer } from "@/lib/queries";

export default async function Login({ searchParams }: { searchParams: Promise<{ reason?: string; error?: string }> }) {
  const sp = await searchParams;
  const v = await getViewer();
  if (v && v.status === "active") redirect("/");
  const msg = sp.reason === "deactivated" ? "Your account is deactivated. Ask your SMALearn admin if this is a mistake." : sp.error;
  return (
    <AuthShell>
      <h1>Sign in</h1>
      {msg && <div className="banner">{msg}</div>}
      <GoogleButton mock={isMock()} />
      <div className="fine">
        <div><I n="person_badge_plus" /><span>New student? Sign in with Google to create your account, then request a seat in a course.</span></div>
        <div><I n="envelope" /><span>Instructors and graders: open the invite link from your email.</span></div>
      </div>
      {isMock() && <p className="demo-hint">Demo data. Switch roles with the bar below.</p>}
    </AuthShell>
  );
}
