// Attendance from Zoom: match participants to students and save the result.
// tally() is pure so the unit tests can check it without Zoom or a database.

import { classParticipants, meetingIdFrom, zoomConfigured, ZoomError, type Participant } from "./zoom.ts";

export type RosterRow = { student_id: string; full_name: string; email: string };
export type Matched = { student_id: string; minutes: number; first_join: string | null };
export type Unmatched = { name: string; email: string | null; minutes: number };

const key = (n: string) => n.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();

/** Minutes covered by a set of join/leave intervals, counting overlaps once (two devices, rejoins). */
function coveredMinutes(ps: Participant[]) {
  const iv = ps.filter((p) => p.join_time && p.leave_time).map((p) => [Date.parse(p.join_time!), Date.parse(p.leave_time!)] as const).sort((a, b) => a[0] - b[0]);
  let total = 0, s = -1, e = -1;
  for (const [a, b] of iv) {
    if (a > e) { if (e > s) total += e - s; s = a; e = b; } else e = Math.max(e, b);
  }
  if (e > s) total += e - s;
  const noTimes = ps.filter((p) => !(p.join_time && p.leave_time)).reduce((t, p) => t + p.seconds * 1000, 0);
  return Math.round((total + noTimes) / 60_000);
}

/**
 * Match Zoom participants to enrolled students: by sign-in email first, then by
 * exact full name when exactly one student has it. Repeated joins are combined.
 */
export function tally(participants: Participant[], roster: RosterRow[]): { matched: Matched[]; unmatched: Unmatched[] } {
  const byEmail = new Map(roster.map((r) => [r.email.toLowerCase(), r.student_id]));
  const nameCount = new Map<string, number>();
  for (const r of roster) nameCount.set(key(r.full_name), (nameCount.get(key(r.full_name)) ?? 0) + 1);
  const byName = new Map(roster.filter((r) => nameCount.get(key(r.full_name)) === 1).map((r) => [key(r.full_name), r.student_id]));
  const mine = new Map<string, Participant[]>(), other = new Map<string, Participant[]>();
  for (const p of participants) {
    const sid = (p.email && byEmail.get(p.email)) || byName.get(key(p.name));
    const m = sid ? mine : other, k = sid ?? (p.email || key(p.name) || "unknown");
    m.set(k, [...(m.get(k) ?? []), p]);
  }
  const first = (ps: Participant[]) => ps.map((p) => p.join_time).filter(Boolean).sort()[0] ?? null;
  return {
    matched: [...mine].map(([student_id, ps]) => ({ student_id, minutes: coveredMinutes(ps), first_join: first(ps) })),
    unmatched: [...other].map(([, ps]) => ({ name: ps[0].name || "Unknown", email: ps[0].email, minutes: coveredMinutes(ps) })).sort((a, b) => b.minutes - a.minutes),
  };
}

/** The calls a sync needs: the database (as service role in production) and Zoom. */
export type SyncDeps = {
  session(id: string): Promise<{ id: string; starts_at: string; duration_min: number; status: string; zoom_url: string | null } | null>;
  roster(sessionId: string): Promise<RosterRow[]>;
  apply(sessionId: string, rows: Matched[], unmatched: Unmatched[], instance: string, classMin: number | null): Promise<number>;
  /** The admin's attendance threshold, in percent. */
  minPct(): Promise<number>;
  participants?: (meetingId: string, startsAt: string) => Promise<{ instance: string; participants: Participant[] } | null>;
};

/**
 * How long the class really ran: from the first person joining to the last person leaving
 * (the host included), in whole minutes. Null when Zoom gave no join and leave times.
 */
export function classLength(ps: Participant[]): number | null {
  const joins = ps.map((p) => p.join_time && Date.parse(p.join_time)).filter((t): t is number => !!t);
  const leaves = ps.map((p) => p.leave_time && Date.parse(p.leave_time)).filter((t): t is number => !!t);
  if (!joins.length || !leaves.length) return null;
  const min = Math.round((Math.max(...leaves) - Math.min(...joins)) / 60_000);
  return min > 0 ? min : null;
}

export async function syncSession(sessionId: string, d: SyncDeps): Promise<string> {
  const s = await d.session(sessionId);
  if (!s) throw new ZoomError("Class not found.");
  if (s.status === "cancelled") return "This class was cancelled.";
  // Zoom lists a meeting only once it has ended, so there's no need to wait for the scheduled end.
  if (Date.parse(s.starts_at) > Date.now()) return "Attendance is available once the class has taken place.";
  const meetingId = meetingIdFrom(s.zoom_url);
  if (!meetingId) throw new ZoomError("The course’s Zoom link has no meeting ID. Use a link like zoom.us/j/1234567890.");
  if (!d.participants && !zoomConfigured()) throw new ZoomError("Zoom isn’t connected yet. Add the Zoom keys to the server settings.");
  const got = await (d.participants ?? classParticipants)(meetingId, s.starts_at);
  if (!got) return "Zoom has no record of this class yet. If the meeting has just ended, try again in a few minutes.";
  const { matched, unmatched } = tally(got.participants, await d.roster(sessionId));
  const ran = classLength(got.participants);
  await d.apply(sessionId, matched, unmatched, got.instance, ran);
  const base = ran ? Math.min(ran, s.duration_min) : s.duration_min;
  const need = Math.max(1, Math.ceil((base * (await d.minPct())) / 100));
  return `Attendance updated: ${matched.length} student${matched.length === 1 ? "" : "s"} found in Zoom${unmatched.length ? `, ${unmatched.length} not matched` : ""}. ` +
    (ran ? `The class ran ${ran} min in Zoom${ran > s.duration_min ? ` (counted as the scheduled ${s.duration_min})` : ""}, so present needs ${need}+ of ${base} min.` : `Zoom gave no times, so present needs ${need}+ of the scheduled ${base} min.`);
}

/** Service-role dependencies for the live database. */
export async function liveDeps(): Promise<SyncDeps> {
  const { createAdminClient } = await import("./supabase/admin");
  const sb = createAdminClient();
  return {
    async session(id) {
      const { data } = await sb.from("sessions").select("id, course_id, starts_at, duration_min, status").eq("id", id).maybeSingle();
      if (!data) return null;
      const { data: z } = await sb.from("course_zoom").select("url").eq("course_id", data.course_id).maybeSingle();
      return { id: data.id, starts_at: data.starts_at, duration_min: data.duration_min, status: data.status, zoom_url: z?.url ?? null };
    },
    async roster(id) {
      const { data, error } = await sb.rpc("attendance_roster", { p_session_id: id });
      if (error) throw error;
      return (data ?? []) as RosterRow[];
    },
    async minPct() {
      const { data } = await sb.from("app_settings").select("attendance_min_pct").eq("id", 1).maybeSingle();
      return data?.attendance_min_pct ?? 50;
    },
    async apply(id, rows, unmatched, instance, classMin) {
      const { data, error } = await sb.rpc("apply_attendance", { p_session_id: id, p_rows: rows, p_unmatched: unmatched, p_instance: instance, p_class_min: classMin });
      if (error) throw error;
      return data as number;
    },
  };
}

/** Classes that ended 15 minutes to 3 days ago and haven't been synced: for the scheduled job. */
export async function syncDue(): Promise<{ synced: number; skipped: number; errors: string[] }> {
  if (!zoomConfigured()) return { synced: 0, skipped: 0, errors: ["Zoom not configured"] };
  const { createAdminClient } = await import("./supabase/admin");
  const sb = createAdminClient();
  const { data } = await sb.from("sessions").select("id, starts_at, duration_min").eq("status", "scheduled").is("attendance_synced_at", null)
    .gte("starts_at", new Date(Date.now() - 3 * 864e5).toISOString()).lte("starts_at", new Date(Date.now() - 15 * 60_000).toISOString()).limit(40);
  const deps = await liveDeps();
  let synced = 0, skipped = 0;
  const errors: string[] = [];
  for (const s of data ?? []) {
    if (Date.parse(s.starts_at) + (s.duration_min + 30) * 60_000 > Date.now()) { skipped++; continue; }
    try { const msg = await syncSession(s.id, deps); if (msg.startsWith("Attendance updated")) synced++; else skipped++; }
    catch (e) { errors.push(`${s.id}: ${(e as Error).message}`); }
  }
  return { synced, skipped, errors };
}
