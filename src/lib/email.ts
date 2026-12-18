import "server-only";
// Email through Resend's HTTP API. Database functions queue emails in
// email_outbox; flushOutbox() sends them (right after each action, and from the
// daily cron as a backstop). Staff invites are sent directly because the link
// carries the raw token, which is never stored.

import { isMock } from "./data";

const SITE = () => process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3100";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function layout(title: string, body: string, cta?: { href: string; label: string }) {
  return `<!doctype html><html><body style="margin:0;background:#f5f5f7;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1d1d1f">
<div style="max-width:520px;margin:0 auto;padding:32px 20px"><div style="font-weight:700;font-size:18px;margin-bottom:20px">SMALearn</div>
<div style="background:#fff;border-radius:16px;padding:28px"><h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>
<div style="font-size:15px;line-height:1.55;color:#3a3a3c">${body}</div>
${cta ? `<a href="${esc(cta.href)}" style="display:inline-block;margin-top:20px;background:#0a84ff;color:#fff;text-decoration:none;font-weight:600;padding:11px 20px;border-radius:980px">${esc(cta.label)}</a>` : ""}
</div><p style="font-size:12px;color:#86868b;margin-top:16px">You get this because you use SMALearn. Change email settings in Settings.</p></div></body></html>`;
}

type Msg = { subject: string; html: string };
type D = Record<string, unknown>;
const TEMPLATES: Record<string, (d: D, name: string) => Msg> = {
  "enrollment-approved": (d, n) => ({ subject: `You’re in: ${d.course}`, html: layout(`You’re in ${d.course}`, `Hi ${esc(n)}, your seat is confirmed. Sessions, assignments and files are on the course page.`, { href: `${SITE()}/courses/${d.course_id}`, label: "Open the course" }) }),
  "enrollment-rejected": (d, n) => ({ subject: `About your request for ${d.course}`, html: layout(`About ${d.course}`, `Hi ${esc(n)}, this batch couldn’t take you this time. Have a look at other open courses.`, { href: `${SITE()}/courses`, label: "Browse courses" }) }),
  "assignment-published": (d) => ({ subject: `New assignment: ${d.title}`, html: layout(String(d.title), "A new assignment is up.", { href: `${SITE()}/assignments/${d.assignment_id}`, label: "Open the assignment" }) }),
  "grade-released": (d) => ({ subject: `Your grade for ${d.assignment} is ready`, html: layout("Your grade is ready", `Your grade and feedback for <b>${esc(d.assignment)}</b> are on the portal.`, { href: `${SITE()}/assignments/${d.assignment_id}`, label: "See your grade" }) }),
  "instructor-message": (d) => ({ subject: `Message from ${d.from} · ${d.course}`, html: layout(`From ${d.from}`, `<p style="white-space:pre-wrap;margin:0">${esc(d.body)}</p>`) }),
  "files-expiring": (d) => ({ subject: `Your ${d.course} files are deleted in ${d.days} days`, html: layout("Download your files", `Files you uploaded to <b>${esc(d.course)}</b> are deleted on ${esc(d.on)}. Download anything you want to keep.`, { href: `${SITE()}/courses/${d.course_id}/assignments`, label: "Open the course" }) }),
};

export async function sendEmail(to: string, msg: Msg): Promise<{ ok: boolean; error?: string }> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.log(`[email not sent: RESEND_API_KEY missing] to=${to} subject=${msg.subject}`);
    return { ok: false, error: "RESEND_API_KEY is not set" };
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.EMAIL_FROM || "SMALearn <onboarding@resend.dev>", to, subject: msg.subject, html: msg.html }),
  }).catch((e: Error) => ({ ok: false, status: 0, text: async () => e.message }) as const);
  return r.ok ? { ok: true } : { ok: false, error: `Resend ${r.status}: ${(await r.text()).slice(0, 200)}` };
}

export async function sendInviteEmail(to: string, role: string, inviter: string, link: string) {
  if (isMock()) return { ok: true };
  return sendEmail(to, {
    subject: `${inviter} invited you to SMALearn`,
    html: layout("You’re invited to SMALearn", `${esc(inviter)} invited you to join as ${role === "instructor" ? "an instructor" : "a grader"}. Sign in with the Google account for <b>${esc(to)}</b>. The link works once, for 7 days.`, { href: link, label: "Accept the invite" }),
  });
}
export const inviteLink = (token: string) => `${SITE()}/invite/${token}`;

/** Send queued emails. Uses the service role; safe to call often. */
export async function flushOutbox(limit = 50) {
  if (isMock() || !process.env.SUPABASE_SERVICE_ROLE_KEY) return { sent: 0, failed: 0 };
  const { createAdminClient } = await import("./supabase/admin");
  const sb = createAdminClient();
  const { data, error } = await sb.rpc("outbox_claim", { p_limit: limit });
  if (error) { console.error("outbox_claim", error.message); return { sent: 0, failed: 0 }; }
  let sent = 0, failed = 0;
  const rows = (data ?? []) as { id: string; to_email: string | null; to_name: string | null; template: string; data: D }[];
  // Students can turn grade emails off in Settings.
  const muted = new Set<string>();
  const gradeIds = rows.filter((m) => m.template === "grade-released").map((m) => m.id);
  if (gradeIds.length) {
    const { data: ob } = await sb.from("email_outbox").select("id, to_user_id").in("id", gradeIds);
    const { data: ps } = await sb.from("profiles").select("id, prefs").in("id", (ob ?? []).map((o) => o.to_user_id).filter(Boolean));
    const off = new Set((ps ?? []).filter((p) => (p.prefs as { gradeMail?: boolean } | null)?.gradeMail === false).map((p) => p.id));
    for (const o of ob ?? []) if (off.has(o.to_user_id)) muted.add(o.id);
  }
  for (const m of rows) {
    if (muted.has(m.id)) { await sb.rpc("outbox_mark", { p_id: m.id, p_ok: true, p_error: "Not sent: the student turned off grade emails" }); continue; }
    const t = TEMPLATES[m.template];
    const r = !m.to_email ? { ok: false, error: "No address" } : !t ? { ok: false, error: `Unknown template ${m.template}` } : await sendEmail(m.to_email, t(m.data, (m.to_name ?? "").split(" ")[0] || "there"));
    await sb.rpc("outbox_mark", { p_id: m.id, p_ok: r.ok, p_error: r.ok ? null : r.error ?? null });
    if (r.ok) sent++; else failed++;
  }
  return { sent, failed };
}
