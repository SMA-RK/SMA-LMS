import { zoomConfigured } from "@/lib/zoom";
import { Hd } from "@/components/PageHeader";
import { getSettings, getViewer, myCourses } from "@/lib/queries";
import { isMock } from "@/lib/data";
import * as A from "@/lib/actions";
import { SelectSave, Switch, ThemeSeg } from "@/components/client";
import { Av, I, List, Row } from "@/components/ui";
import { DeleteAccount, SignOutButton } from "@/components/views/SignOutRow";
import { cap, fmtRange, tzLabel } from "@/lib/format";

export default async function Settings() {
  const v = (await getViewer())!;
  const P = v.prefs ?? {};
  const [S, courses] = await Promise.all([getSettings(), v.role === "student" ? myCourses(v) : []]);
  // Grade emails go out only when the server can send mail; until then the switch is shown but off-limits.
  const emailReady = !isMock() && !!process.env.RESEND_API_KEY && !!process.env.SUPABASE_SERVICE_ROLE_KEY;
  return (
    <div className="wrapc">
      <Hd t="Settings" />
      <h2>Profile</h2>
      <div className="card pad form">
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <Av n={v.full_name} size={52} />
          <div style={{ flex: 1, minWidth: 0 }}><b style={{ fontSize: 17 }}>{v.full_name}</b><div style={{ color: "var(--ink2)", fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cap(v.role)} · {v.email}</div></div>
          <SignOutButton />
        </div>
        <div className="fl"><span>Time zone</span>
          <div className="tz-read"><I n="clock" /><b>{tzLabel(v.time_zone)}</b><small>Set by this device. Every time in SMELearn follows it.</small></div>
        </div>
      </div>
      <h2>Appearance</h2>
      <List><Row t="Theme" chev={false} rt={<ThemeSeg />} className="stack" /></List>
      {v.role === "admin" && (
        <>
          <h2>Connections</h2>
          <List>
            <Row t="Zoom" s={zoomConfigured() ? "Connected" : "Not connected · attendance is manual"} ic="videocam" ict={zoomConfigured() ? "g" : ""} chev={false} />
            <Row t="Email" s={process.env.RESEND_API_KEY ? "Connected" : "Not connected · emails wait in the outbox"} ic="envelope" ict={process.env.RESEND_API_KEY ? "g" : ""} chev={false} />
          </List>
          <h2>Policies</h2>
          <List>
            <Row t="Delete uploads after a course ends" chev={false}
              rt={<SelectSave label="Retention" value={String(S.retention_days)} options={["30", "60", "90", "180"].map((d) => [d, `${d} days`])} action={async (x) => { "use server"; return A.updateSettings({ retention_days: Number(x) }); }} />} />
            <Row t="Students can join a class from" chev={false}
              rt={<SelectSave label="Join window" value={String(S.join_open_min ?? 10)} options={["5", "10", "15", "30"].map((d) => [d, `${d} min before`])} action={async (x) => { "use server"; return A.setJoinWindow(Number(x)); }} />} />
            <Row t="Present after this share of class time" chev={false}
              rt={<SelectSave label="Attendance threshold" value={String(S.attendance_min_pct ?? 50)} options={["25", "50", "60", "75", "90"].map((d) => [d, `${d}%`])} action={async (x) => { "use server"; return A.setAttendanceThreshold(Number(x)); }} />} />
            <Row t="Instructor approves grades before students see them" s="Always on" chev={false} />
          </List>
        </>
      )}
      {courses.length > 0 && (
        <>
          <h2>Your files</h2>
          <List>
            {courses.map((c) => (
              <a key={c.id} className="row ic" href={`/api/course-zip?course=${c.id}`} download>
                <span className="ico o"><I n="arrow_down_circle" /></span>
                <span className="tx"><span className="t1" style={{ display: "block" }}>{c.name}</span><span className="t2" style={{ display: "block" }}>Course content, your notes and your assignments, as one .zip · {fmtRange(c.starts_on, c.ends_on)}</span></span>
                <span className="rt"><i className="f7-icons chev">arrow_down_to_line</i></span>
              </a>
            ))}
          </List>
        </>
      )}
      <h2>Notifications</h2>
      <List>
        {v.role === "student" ? (
          <>
            {emailReady
              ? <Row t="Email me when a grade is ready" chev={false} rt={<Switch on={P.gradeMail ?? true} label="Grade emails" action={async (x) => { "use server"; return A.updatePrefs({ gradeMail: x }); }} />} />
              : <Row t="Email me when a grade is ready" s="Coming soon" dim chev={false} rt={<Switch on={false} disabled label="Grade emails (coming soon)" action={async () => { "use server"; return { ok: true }; }} />} />}
            <Row t="Session reminders" s="Coming soon" chev={false} />
          </>
        ) : (
          <Row t="Daily summary" s="Coming soon" chev={false} />
        )}
      </List>
      {v.role === "student" && <p className="note" style={{ marginTop: 32 }}>Files you upload are kept for {S.retention_days} days after a course ends. You’ll get reminder emails before they’re deleted.</p>}
      {/* Far from Sign out on purpose, with a typed confirmation behind it. */}
      <div className="danger-zone">
        <DeleteAccount student={v.role === "student"} />
      </div>
    </div>
  );
}
