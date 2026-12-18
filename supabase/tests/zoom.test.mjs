// Unit tests for the Zoom client and attendance matching, with Zoom faked.
// Run: npm run test:zoom
import { classParticipants, encodeUuid, meetingIdFrom, resetZoomToken } from "../../src/lib/zoom.ts";
import { tally, syncSession, classLength } from "../../src/lib/attendance.ts";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✓ " + m); } else { fail++; console.log("  ✗ " + m); } };
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

process.env.ZOOM_ACCOUNT_ID = "acc"; process.env.ZOOM_CLIENT_ID = "id"; process.env.ZOOM_CLIENT_SECRET = "secret";
const start = "2027-01-04T16:00:00.000Z";
const at = (m) => new Date(Date.parse(start) + m * 60_000).toISOString();

console.log("Zoom link and UUID handling");
ok(meetingIdFrom("https://us06web.zoom.us/j/88120044171?pwd=abc") === "88120044171", "meeting ID is read from a zoom.us/j/ link");
ok(meetingIdFrom("https://zoom.us/my/priya") === null, "a personal link name has no meeting ID");
ok(encodeUuid("/ab//c==") === encodeURIComponent(encodeURIComponent("/ab//c==")) && encodeUuid("abc==") === "abc%3D%3D", "UUIDs with / or // are encoded twice");

console.log("Fetching participants (Zoom faked)");
function fakeZoom({ reportStatus = 200, rateLimitOnce = false } = {}) {
  const calls = [];
  let limited = false;
  const f = async (url, init) => {
    calls.push(url);
    if (url.startsWith("https://zoom.us/oauth/token")) {
      ok(init.headers.authorization === "Basic " + Buffer.from("id:secret").toString("base64"), "token request uses the client ID and secret");
      return json(200, { access_token: "T", expires_in: 3600 });
    }
    if (url.includes("/past_meetings/88120044171/instances")) return json(200, { meetings: [{ uuid: "old==", start_time: "2027-01-03T16:00:00Z" }, { uuid: "/u//1==", start_time: "2027-01-04T15:58:10Z" }] });
    if (url.includes("/report/meetings/")) {
      if (rateLimitOnce && !limited) { limited = true; return json(429, { message: "slow down" }, { "retry-after": "0" }); }
      if (reportStatus !== 200) return json(reportStatus, { code: 4711, message: "Invalid access token, does not contain scopes" });
      if (!url.includes("next_page_token")) return json(200, { next_page_token: "p2", participants: [{ name: "Emily Chen", user_email: "Emily.Chen@gmail.com", join_time: at(1), leave_time: at(40), duration: 39 * 60 }] });
      return json(200, { next_page_token: "", participants: [{ name: "Emily Chen", user_email: "emily.chen@gmail.com", join_time: at(35), leave_time: at(90), duration: 55 * 60 }] });
    }
    if (url.includes("/past_meetings/") && url.includes("/participants")) return json(200, { participants: [{ name: "Emily Chen", user_email: "emily.chen@gmail.com", join_time: at(0), leave_time: at(80), duration: 80 * 60 }] });
    return json(404, { message: "not found " + url });
  };
  return { f, calls };
}
resetZoomToken();
let z = fakeZoom({ rateLimitOnce: true });
let got = await classParticipants("88120044171", start, z.f);
ok(got.instance === "/u//1==", "the instance that started closest to the class is used");
ok(z.calls.some((u) => u.includes(encodeURIComponent(encodeURIComponent("/u//1==")))), "that instance's UUID is double-encoded in the URL");
ok(got.participants.length === 2 && got.participants[0].email === "emily.chen@gmail.com", "both pages of the report are read and emails are lower-cased");
ok(z.calls.filter((u) => u.includes("/report/")).length === 3, "a rate-limited request is retried");
resetZoomToken();
z = fakeZoom({ reportStatus: 403 });
got = await classParticipants("88120044171", start, z.f);
ok(got.participants.length === 1 && got.participants[0].seconds === 4800, "without report access it falls back to past-meeting participants");
resetZoomToken();
z = fakeZoom();
ok((await classParticipants("88120044171", "2027-02-01T16:00:00Z", z.f)) === null, "a class with no Zoom record returns nothing");

console.log("Matching and minutes");
const roster = [
  { student_id: "s1", full_name: "Emily Chen", email: "emily.chen@gmail.com" },
  { student_id: "s2", full_name: "Kevin Nguyen", email: "kevin@gmail.com" },
  { student_id: "s3", full_name: "Aisha Patel", email: "aisha@gmail.com" },
  { student_id: "s4", full_name: "Sam Lee", email: "sam1@gmail.com" },
  { student_id: "s5", full_name: "Sam Lee", email: "sam2@gmail.com" },
];
const P = (name, email, a, b) => ({ name, email, join_time: at(a), leave_time: at(b), seconds: (b - a) * 60 });
const t = tally([
  P("Emily Chen", "emily.chen@gmail.com", 1, 40), P("Emily (iPad)", "emily.chen@gmail.com", 30, 90), // two devices, overlapping
  P("kevin nguyen", null, 5, 20), P("Kevin Nguyen", null, 50, 70), // rejoined, matched by name
  P("Sam Lee", null, 0, 90), // two students share this name: not matched
  P("Guest", null, 0, 60),
], roster);
const m = Object.fromEntries(t.matched.map((x) => [x.student_id, x]));
ok(m.s1?.minutes === 89, "overlapping joins from two devices count once (89 min)");
ok(m.s2?.minutes === 35, "rejoins are added up and matched by name when there's no email (35 min)");
ok(!m.s3 && !m.s4 && !m.s5, "absent students and ambiguous names aren't matched");
ok(t.unmatched.length === 2 && t.unmatched[0].name === "Sam Lee", "unmatched people are listed for the instructor");
ok(m.s1.first_join === at(1), "first join time is kept");

console.log("Sync flow");
let applied = null;
const deps = (over = {}) => ({
  session: async () => ({ id: "x", starts_at: "2026-01-05T16:00:00.000Z", duration_min: 90, status: "scheduled", zoom_url: "https://zoom.us/j/88120044171", ...over }),
  roster: async () => roster,
  minPct: async () => 50,
  apply: async (_id, rows, un, inst, classMin) => { applied = { rows, un, inst, classMin }; return roster.length; },
  participants: async () => ({ instance: "i1", participants: [P("Emily Chen", "emily.chen@gmail.com", 0, 90)] }),
});
ok((await syncSession("x", deps())).startsWith("Attendance updated: 1 student"), "a sync saves matched students");
ok(applied.rows[0].student_id === "s1" && applied.inst === "i1", "the instance and rows are passed to the database");
ok((await syncSession("x", deps({ starts_at: new Date(Date.now() + 3600_000).toISOString() }))).includes("once the class has taken place"), "a class that hasn't started isn't synced");
ok((await syncSession("x", deps({ starts_at: new Date(Date.now() - 10 * 60_000).toISOString() }))).startsWith("Attendance updated"), "a class that ended early can be synced before its scheduled end");

console.log("Real class length");
ok(classLength([P("Host", "host@x.com", 2, 25), P("Emily Chen", "emily.chen@gmail.com", 5, 20)]) === 23, "length runs from the first join to the last leave (host included)");
ok(classLength([{ name: "A", email: null, join_time: null, leave_time: null, seconds: 600 }]) === null, "no join and leave times: no length (the scheduled length is used)");
applied = null;
const msg = await syncSession("x", { ...deps(), participants: async () => ({ instance: "i2", participants: [P("Host", "h@x.com", 0, 20), P("Emily Chen", "emily.chen@gmail.com", 1, 12)] }) });
ok(applied.classMin === 20 && msg.includes("ran 20 min") && msg.includes("needs 10+ of 20 min"), "an early end passes the real length (20 of 90 min) to the database");
await syncSession("x", { ...deps(), participants: async () => ({ instance: "i3", participants: [P("Host", "h@x.com", 0, 120), P("Emily Chen", "emily.chen@gmail.com", 0, 120)] }) });
ok(applied.classMin === 120, "a class that ran over passes its real length; the database caps it at the scheduled 90");
let err = "";
try { await syncSession("x", deps({ zoom_url: "https://zoom.us/my/priya" })); } catch (e) { err = e.message; }
ok(/no meeting ID/.test(err), "a link without a meeting ID gives a clear message");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
