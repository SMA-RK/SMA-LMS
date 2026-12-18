// Runs the migrations in an in-process Postgres (PGlite) and walks the whole
// SMALearn flow through the real SQL functions and row-level security, as each
// role would through Supabase. Usage: npm run test:db
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const dir = new URL("..", import.meta.url).pathname;
const db = new PGlite();
const sha = (t) => createHash("sha256").update(t).digest("hex");
let failures = 0, passes = 0;
const ok = (cond, msg) => { if (cond) passes++; else { failures++; console.error("  ✗ " + msg); } };

await db.exec(readFileSync(dir + "tests/supabase-stub.sql", "utf8"));
for (const f of readdirSync(dir + "migrations").filter((f) => f.endsWith(".sql")).sort()) {
  try { await db.exec(readFileSync(dir + "migrations/" + f, "utf8")); console.log("✓ applied " + f); }
  catch (e) { console.error("✗ " + f + ": " + e.message); process.exit(1); }
}

/** Run as a signed-in user (role authenticated, auth.uid() = uid), or as service_role / anon. */
async function as(who, sql, params = []) {
  await db.exec("begin");
  try {
    if (who === "service") await db.exec("set local role service_role");
    else if (who === "anon") await db.exec("set local role anon");
    else { await db.exec("set local role authenticated"); await db.query("select set_config('request.jwt.claim.sub', $1, true)", [who]); }
    const r = await db.query(sql, params);
    await db.exec("commit");
    return r.rows;
  } catch (e) { await db.exec("rollback"); throw e; }
}
const rpc = async (who, fn, args = {}) => {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `p_${k} => $${i + 1}`).join(", ")}) as r`;
  return (await as(who, sql, keys.map((k) => (args[k] !== null && typeof args[k] === "object" && !Array.isArray(args[k]) ? JSON.stringify(args[k]) : args[k]))))[0]?.r;
};
const rpcRows = async (who, fn, args = {}) => {
  const keys = Object.keys(args);
  return as(who, `select * from public.${fn}(${keys.map((k, i) => `p_${k} => $${i + 1}`).join(", ")})`, keys.map((k) => args[k]));
};
const fails = async (p, re, msg) => {
  try { await p; ok(false, msg + " (expected an error)"); }
  catch (e) { ok(re.test(e.message), `${msg}: got "${e.message}"`); }
};
async function signUp(email, name) {
  const [u] = (await db.query("insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id", [email, JSON.stringify({ full_name: name })])).rows;
  return u.id;
}

console.log("\nSign-up and invites");
const admin = await signUp("admin@smatech.example", "Meera Joshi");
await db.exec(`update public.profiles set role = 'admin' where id = '${admin}'`); // first admin is set by SQL
const [p0] = await as(admin, "select role, full_name from public.profiles where id = $1", [admin]);
ok(p0.role === "admin" && p0.full_name === "Meera Joshi", "new user gets a profile from the Google name");
const stu = await signUp("emily@gmail.com", "Emily Chen");
const [sp] = (await db.query("select role from public.profiles where id = $1", [stu])).rows;
ok(sp.role === "student", "any Google sign-in without an invite is a student");

await fails(rpc(stu, "create_invite", { email: "x@gmail.com", role: "instructor", token_hash: sha("t0") }), /permission/, "students can't invite");
await rpc(admin, "create_invite", { email: "Priya.R@gmail.com", role: "instructor", token_hash: sha("tok-priya") });
await fails(rpc(admin, "create_invite", { email: "priya.r@gmail.com", role: "instructor", token_hash: sha("t2") }), /Already invited/, "duplicate invite");
const look = await rpc("anon", "invite_lookup", { token_hash: sha("tok-priya") });
ok(look?.state === "ok" && look.email === "priya.r@gmail.com", "invite page can look up a link before sign-in");
const wrong = await signUp("someone.else@gmail.com", "Someone Else");
const bad = await rpc("service", "accept_invite", { token_hash: sha("tok-priya"), user_id: wrong });
ok(bad.ok === false && /p•••@gmail\.com/.test(bad.reason), "invite refuses a different Google account");
const inst = await signUp("priya.r@gmail.com", "Priya Raman");
ok((await rpc("service", "accept_invite", { token_hash: sha("tok-priya"), user_id: inst })).ok, "invite accepted by the matching account");
ok((await db.query("select role from public.profiles where id = $1", [inst])).rows[0].role === "instructor", "invite sets the instructor role");
ok((await rpc("service", "accept_invite", { token_hash: sha("tok-priya"), user_id: inst })).ok === false, "an invite works only once");
await fails(rpc(inst, "accept_invite", { token_hash: "x", user_id: inst }), /permission denied/, "accept_invite is server-only");

await rpc(admin, "create_invite", { email: "arjun@gmail.com", role: "grader", token_hash: sha("tok-arjun") });
const grader = await signUp("arjun@gmail.com", "Arjun Mehta");
await rpc("service", "accept_invite", { token_hash: sha("tok-arjun"), user_id: grader });
await fails(rpc(admin, "set_role", { user_id: stu, role: "instructor" }), /join by invite/, "a student can't be made an instructor directly");
await fails(rpc(admin, "set_role", { user_id: admin, role: "student" }), /last admin/, "last admin is protected");

console.log("Onboarding and privacy");
await fails(rpc(stu, "complete_onboarding", { full_name: "E", phone: null, time_zone: "America/Chicago" }), /full name/, "name check");
try { await rpc(stu, "complete_onboarding", { full_name: "E", phone: null, time_zone: "x" }); } catch (e) { ok(true, ""); }
await rpc(stu, "complete_onboarding", { full_name: "Emily Chen", phone: "+1 555 0100", time_zone: "America/Chicago" });
const [mc] = await rpcRows(stu, "my_contact");
ok(mc.email === "emily@gmail.com" && mc.phone === "+1 555 0100", "my_contact returns my own email and phone");
await fails(as(stu, "select * from private.contacts"), /permission denied/, "contacts table is not readable");
const staffMail = await rpcRows(admin, "admin_staff_contacts");
ok(staffMail.some((c) => c.email === "priya.r@gmail.com") && !staffMail.some((c) => c.email === "emily@gmail.com"), "admin sees staff emails, never student emails");
const stu2 = await signUp("kevin@gmail.com", "Kevin Nguyen");
ok((await as(stu2, "select id from public.profiles where id = $1", [stu])).length === 0, "students can't see other students");

console.log("Courses and enrollment");
const [{ id: dom }] = (await db.query("insert into public.domains (name) values ('AI/ML') returning id")).rows;
await fails(rpc(stu, "upsert_course", { name: "X", domain_id: dom, starts_on: "2027-01-04", ends_on: "2027-02-26", seats: 2, schedule_text: "", description: "", status: "open" }), /Only instructors/, "students can't create courses");
try { await rpc(inst, "upsert_course", { name: "AI/ML Batch 8", domain_id: dom, starts_on: "2027-01-04", ends_on: "2027-01-01", seats: 2, schedule_text: "", description: "", status: "open" }); ok(false, "date check"); }
catch (e) { ok(/after the start/.test(e.message), "end date must be after start"); }
const course = await rpc(inst, "upsert_course", { name: "AI/ML Batch 8", domain_id: dom, starts_on: "2027-01-04", ends_on: "2027-02-26", seats: 2, schedule_text: "Mon–Fri · 9:30 PM IST", description: "", status: "open" });
await fails(rpc(inst, "set_zoom_url", { course_id: course, url: "https://example.com/x" }), /Zoom/, "zoom link check");
await rpc(inst, "set_zoom_url", { course_id: course, url: "https://us02web.zoom.us/j/123" });
const seats = await rpcRows(stu, "seat_counts", { course_ids: [course] });
ok(seats[0]?.taken === 0, "students see seat counts");
await rpc(stu, "request_enrollment", { course_id: course });
await rpc(stu2, "request_enrollment", { course_id: course });
const reqs = await as(inst, "select id, student_id from public.enrollments where course_id = $1", [course]);
ok(reqs.length === 2, "instructor sees requests");
ok((await as(stu, "select * from public.enrollments")).length === 1, "a student sees only their own enrollment");
await fails(rpc(grader, "decide_enrollment", { enrollment_ids: reqs.map((r) => r.id), approve: true }), /permission/, "graders can't approve students");
ok((await rpc(inst, "decide_enrollment", { enrollment_ids: reqs.map((r) => r.id), approve: true })) === 2, "instructor approves");
const stu3 = await signUp("aisha@gmail.com", "Aisha Patel");
await fails(rpc(stu3, "request_enrollment", { course_id: course }), /full/, "full course refuses requests");
ok((await db.query("select count(*)::int n from public.email_outbox where template = 'enrollment-approved'")).rows[0].n === 2, "approval emails queued");

console.log("Assignments");
await fails(rpc(inst, "add_course_grader", { course_id: course, email: "new.person@gmail.com" }), /Ask an admin/, "instructors can't invite new staff");
await rpc(inst, "add_course_grader", { course_id: course, email: "ARJUN@gmail.com" });
const asg = await rpc(inst, "upsert_assignment", {
  course_id: course, title: "Week 1: NumPy", instructions: "Notebook please", due_at: new Date(Date.now() + 7 * 864e5).toISOString(),
  allowed_types: ["ipynb", "py"], late_policy: "accept", graders: [grader], rubric: [{ label: "Correctness", max_points: 6 }, { label: "Style", max_points: 4 }], publish: true,
});
ok((await as(stu, "select points from public.assignments where id = $1", [asg]))[0]?.points == 10, "student sees the published assignment, points from the rubric");
ok((await as(grader, "select id from public.assignments")).length === 1, "grader sees the assignment they grade");

console.log("Submission upload");
const anyType = await rpc(inst, "upsert_assignment", { course_id: course, title: "Open upload", instructions: "", due_at: new Date(Date.now() + 864e5).toISOString(), allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "Done", max_points: 1 }], publish: true });
await fails(rpc(stu, "begin_submission", { assignment_id: anyType, files: [{ name: "setup.exe", size: 10, type: "x" }] }), /programs can’t be uploaded/, "programs refused even on any-type assignments");
await fails(rpc(stu, "begin_submission", { assignment_id: asg, files: [{ name: "a.exe", size: 10, type: "x" }] }), /takes \.ipynb, \.py/, "wrong file type refused");
await fails(rpc(stu, "begin_submission", { assignment_id: asg, files: [{ name: "big.ipynb", size: 21 * 1048576, type: "x" }] }), /over 20 MB/, "file over the size limit refused");
await fails(rpc(stu3, "begin_submission", { assignment_id: asg, files: [{ name: "a.ipynb", size: 10, type: "x" }] }), /not enrolled/, "non-enrolled student can't submit");
await fails(rpc(stu, "begin_submission", { assignment_id: asg, files: [{ name: "work/../../x.ipynb", size: 10, type: "x" }] }), /name can’t be used/, "a folder name that climbs out is refused");
await fails(rpc(stu, "begin_submission", { assignment_id: asg, files: Array.from({ length: 51 }, (_, i) => ({ name: `src/f${i}.py`, size: 10, type: "x" })) }), /between 1 and 50/, "more than 50 files refused");
const b = await rpc(stu, "begin_submission", { assignment_id: asg, files: [{ name: "my work.ipynb", size: 1200, type: "application/json" }] });
const path = b.files[0].storage_path;
ok(path.split("/")[2] === stu && b.version === 1, "upload path is reserved under the student's own folder");
await as(stu, "insert into storage.objects (bucket_id, name) values ('submissions', $1)", [path]);
await fails(as(stu2, "insert into storage.objects (bucket_id, name) values ('submissions', $1)", [path.replace(stu, stu2)]), /row-level security/, "a student can't upload to an unreserved path");
ok((await as(grader, "select id from public.submission_files")).length === 0, "graders don't see files still being checked");
const fin = await rpc(stu, "finish_submission", { submission_id: b.submission_id, version: 1, checks: [{ file_id: b.files[0].id, ok: true, note: null, zip_listing: null }] });
ok(fin.ok, "checks recorded, submission done");
ok((await as(grader, "select name from storage.objects where bucket_id = 'submissions'")).length === 1, "grader can read the uploaded file");
ok((await as(stu2, "select name from storage.objects where bucket_id = 'submissions'")).length === 0, "another student can't read it");

console.log("Grading");
const sub = b.submission_id;
ok((await rpc(grader, "claim_submission", { submission_id: sub })).ok, "grader takes the hold");
await db.query(`insert into auth.users (email) values ('sara@gmail.com')`);
const [{ id: g2 }] = (await db.query("select id from auth.users where email = 'sara@gmail.com'")).rows;
await db.exec(`update public.profiles set role = 'grader' where id = '${g2}'; insert into public.course_graders values ('${course}', '${g2}'); insert into public.assignment_graders values ('${asg}', '${g2}')`);
const held = await rpc(g2, "claim_submission", { submission_id: sub });
ok(held.ok === false && held.held_by === "Arjun Mehta", "a second grader is told who has it");
const crit = await as(inst, "select id, label from public.rubric_criteria where assignment_id = $1 order by position", [asg]);
await fails(rpc(grader, "save_grade", { submission_id: sub, criterion_scores: { [crit[0].id]: 7, [crit[1].id]: 3 }, feedback: "" }), /Correctness: enter 0 to 6/, "score over the criterion max");
await fails(rpc(g2, "save_grade", { submission_id: sub, criterion_scores: { [crit[0].id]: 5, [crit[1].id]: 3 }, feedback: "" }), /grading this right now/, "held submission can't be graded by another grader");
await rpc(grader, "save_grade", { submission_id: sub, criterion_scores: { [crit[0].id]: 5, [crit[1].id]: 3 }, feedback: "Nice work" });
ok((await as(stu, "select * from public.grades")).length === 0, "student can't see a draft grade");
await fails(rpc(grader, "approve_grades", { submission_ids: [sub] }), /instructor/, "graders can't release grades");
ok((await rpc(inst, "approve_grades", { submission_ids: [sub] })) === 1, "instructor approves");
const [gr] = await as(stu, "select score, feedback, status from public.grades");
ok(gr?.score == 8 && gr.status === "approved", "student sees the released grade");
ok((await db.query("select count(*)::int n from public.email_outbox where template = 'grade-released'")).rows[0].n === 1, "grade email queued");
ok((await as(admin, "select summary from public.audit_log where kind = 'grades'")).length >= 2, "grade changes are in the activity log");
ok((await as(inst, "select * from public.audit_log")).length === 0, "only admins read the activity log");

console.log("Editing and deleting assignments");
const edit = (over = {}) => rpc(inst, "upsert_assignment", { id: asg, course_id: course, title: "Week 1: NumPy arrays", instructions: "Notebook", due_at: new Date(Date.now() + 8 * 864e5).toISOString(),
  allowed_types: ["ipynb", "py"], late_policy: "accept", graders: [grader, g2], rubric: [{ label: "Correctness", max_points: 6 }, { label: "Style", max_points: 4 }], publish: true, ...over });
const mailsBefore = (await db.query("select count(*)::int n from public.email_outbox where template = 'assignment-published'")).rows[0].n;
await edit();
ok((await as(stu, "select title from public.assignments where id = $1", [asg]))[0]?.title === "Week 1: NumPy arrays", "the instructor can edit an assignment and students see it");
ok((await as(inst, "select id from public.rubric_criteria where assignment_id = $1 order by position", [asg])).map((r) => r.id).join() === crit.map((r) => r.id).join(), "editing keeps the rubric lines that grades point at");
ok((await db.query("select count(*)::int n from public.email_outbox where template = 'assignment-published'")).rows[0].n === mailsBefore, "editing sends no second 'published' email");
await fails(edit({ rubric: [{ label: "Correctness", max_points: 10 }] }), /can’t change once/, "the rubric is locked once work is graded");
await rpc(inst, "upsert_assignment", { id: anyType, course_id: course, title: "Open upload", instructions: "", due_at: new Date(Date.now() + 864e5).toISOString(), allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "Done", max_points: 5 }], publish: true });
ok((await as(stu, "select points from public.assignments where id = $1", [anyType]))[0]?.points == 5, "an ungraded assignment's rubric can change");
await fails(rpc(stu, "upsert_assignment", { id: asg, course_id: course, title: "x", instructions: "", due_at: new Date(Date.now() + 864e5).toISOString(), allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "x", max_points: 1 }], publish: true }), /permission/, "students can't edit an assignment");
await db.query("update public.submissions set is_late = true, submitted_at = now() where id = $1", [sub]);
const newDue = new Date(Date.now() + 10 * 864e5).toISOString();
await edit({ due_at: newDue });
ok((await db.query("select is_late from public.submissions where id = $1", [sub])).rows[0].is_late === false, "extending the due date clears 'late' on work that is now on time");
ok((await db.query("select data->>'due_at' d from public.email_outbox where template = 'assignment-published' and status = 'queued' and data->>'assignment_id' = $1", [asg])).rows.every((r) => Date.parse(r.d) === Date.parse(newDue)), "waiting emails carry the new date");
await fails(rpc(grader, "delete_assignment", { id: asg }), /permission/, "graders can't delete an assignment");
await fails(rpc(stu, "delete_assignment", { id: asg }), /permission/, "students can't delete an assignment");
const temp = await rpc(inst, "upsert_assignment", { course_id: course, title: "Temporary", instructions: "", due_at: newDue, allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "Done", max_points: 1 }], publish: true });
const tb = await rpc(stu, "begin_submission", { assignment_id: temp, files: [{ name: "t.txt", size: 5, type: "text/plain" }] });
await rpc(stu, "finish_submission", { submission_id: tb.submission_id, version: 1, checks: [{ file_id: tb.files[0].id, ok: true, note: null, zip_listing: null }] });
const [tc] = await as(inst, "select id from public.rubric_criteria where assignment_id = $1", [temp]);
await rpc(inst, "save_grade", { submission_id: tb.submission_id, criterion_scores: { [tc.id]: 1 }, feedback: "" });
const gone = await rpc(inst, "delete_assignment", { id: temp });
ok(gone.length === 1 && gone[0] === tb.files[0].storage_path, "deleting returns the uploaded files to remove");
ok((await db.query("select (select count(*) from public.submissions where assignment_id = $1)::int + (select count(*) from public.grades where submission_id = $2)::int + (select count(*) from public.assignments where id = $1)::int n", [temp, tb.submission_id])).rows[0].n === 0, "its submissions and grades go with it");
ok((await db.query("select detail from public.audit_log where action = 'assignments.delete'")).rows[0]?.detail?.includes("1 submission"), "the deletion is in the activity log");
ok((await db.query("select count(*)::int n from public.email_outbox where status = 'queued' and data->>'assignment_id' = $1", [temp])).rows[0].n === 0, "waiting emails about it are dropped");

console.log("Students change or delete their own submission until the due date (0011)");
const own = await rpc(inst, "upsert_assignment", { course_id: course, title: "Week 2: Pandas", instructions: "", due_at: new Date(Date.now() + 3 * 864e5).toISOString(), allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "Done", max_points: 1 }], publish: true, max_upload_mb: 10 });
ok((await as(stu, "select max_upload_mb from public.assignments where id = $1", [own]))[0]?.max_upload_mb === 10, "the instructor sets the upload limit on the assignment");
await fails(rpc(stu, "begin_submission", { assignment_id: own, files: [{ name: "big.csv", size: 11 * 1048576, type: "x" }] }), /over 10 MB/, "the assignment's own limit is enforced");
await fails(rpc(inst, "upsert_assignment", { course_id: course, title: "x", instructions: "", due_at: newDue, allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "x", max_points: 1 }], publish: true, max_upload_mb: 500 }), /10, 20 or 50/, "only 10, 20 or 50 MB");
const submitOwn = async (who, name) => {
  const x = await rpc(who, "begin_submission", { assignment_id: own, files: [{ name, size: 5, type: "text/csv" }] });
  await rpc(who, "finish_submission", { submission_id: x.submission_id, version: x.version, checks: [{ file_id: x.files[0].id, ok: true, note: null, zip_listing: null }] });
  return x;
};
const o1 = await submitOwn(stu, "v1.csv");
const o2 = await submitOwn(stu, "v2.csv");
ok(o2.version === 2, "a student can replace their files before the due date");
await submitOwn(stu2, "theirs.csv");
await fails(rpc(stu2, "withdraw_submission", { assignment_id: anyType }), /nothing to delete/, "nothing to delete where you haven't submitted");
await fails(as(stu, "delete from public.submissions where id = $1", [o1.submission_id]), /permission denied/, "students can't delete rows directly");
const removed = await rpc(stu, "withdraw_submission", { assignment_id: own });
ok(removed.length === 2 && removed.includes(o1.files[0].storage_path) && removed.includes(o2.files[0].storage_path), "deleting returns every version's files to remove");
ok((await db.query("select count(*)::int n from public.submissions where id = $1", [o1.submission_id])).rows[0].n === 0, "the submission is gone");
ok((await db.query("select count(*)::int n from public.submissions where assignment_id = $1 and student_id = $2", [own, stu2])).rows[0].n === 1, "another student's submission is untouched");
const [wl] = (await db.query("select summary, detail, actor_id from public.audit_log where action = 'submissions.withdraw'")).rows;
ok(wl?.summary.endsWith("deleted their submission for Week 2: Pandas") && wl.detail.endsWith("2 files") && wl.actor_id === stu, "the deletion is in the activity log, with who did it");
const o3 = await submitOwn(stu, "again.csv");
ok(o3.version === 1, "a student can submit again after deleting");
const [oc] = await as(inst, "select id from public.rubric_criteria where assignment_id = $1", [own]);
await rpc(inst, "save_grade", { submission_id: o3.submission_id, criterion_scores: { [oc.id]: 1 }, feedback: "" });
await fails(rpc(stu, "withdraw_submission", { assignment_id: own }), /being graded/, "graded work can't be deleted");
await db.query("update public.assignments set due_at = now() - interval '1 hour' where id = $1", [own]);
await fails(rpc(stu2, "withdraw_submission", { assignment_id: own }), /due date has passed/, "after the due date a submission can't be deleted");
await fails(rpc(stu2, "begin_submission", { assignment_id: own, files: [{ name: "late.csv", size: 5, type: "x" }] }), /can’t be changed/, "after the due date a submission can't be replaced");
await db.query("delete from public.submissions where assignment_id = $1", [own]);
const lateFirst = await rpc(stu2, "begin_submission", { assignment_id: own, files: [{ name: "late.csv", size: 5, type: "x" }] });
ok(lateFirst.version === 1, "a first, late submission is still taken where late work is accepted");

console.log("Weekly schedule and cancelling classes");
await fails(rpc(stu, "set_course_schedule", { course_id: course, days: [1, 2, 3, 4, 5], time: "21:30", duration_min: 90, schedule_text: "x" }), /permission/, "students can't set the schedule");
await fails(rpc(inst, "set_course_schedule", { course_id: course, days: [], time: "21:30", duration_min: 90, schedule_text: "x" }), /Pick at least one day/, "a schedule needs at least one day");
await fails(rpc(inst, "set_course_schedule", { course_id: course, days: [1], time: "21:30", duration_min: 4, schedule_text: "x" }), /5 to 300/, "a class is at least 5 minutes");
const made = await rpc(inst, "set_course_schedule", { course_id: course, days: [1, 2, 3, 4, 5], time: "21:30", duration_min: 90, schedule_text: "Mon–Fri · 9:30 PM IST" });
const planned = (await db.query("select count(*)::int n from generate_series('2027-01-04'::date, '2027-02-26'::date, '1 day') d where extract(isodow from d) between 1 and 5")).rows[0].n;
ok(made === planned, `a Mon–Fri schedule creates one class per weekday (${made})`);
const first = (await db.query("select starts_at from public.sessions where course_id = $1 order by starts_at limit 1", [course])).rows[0].starts_at;
ok(new Date(first).toISOString() === "2027-01-04T16:00:00.000Z", "classes start at 9:30 PM India time (16:00 UTC)");
ok((await as(stu, "select id from public.sessions where course_id = $1", [course])).length === made, "enrolled students see every class");
const nCancel = await rpc(inst, "cancel_sessions", { course_id: course, from: "2027-01-11", to: "2027-01-15", cancel: true, note: "Holiday week" });
ok(nCancel === 5, "cancelling a date range cancels each class in it");
ok((await as(stu, "select note from public.sessions where course_id = $1 and status = 'cancelled'", [course])).every((r) => r.note === "Holiday week"), "students see the cancellation note");
await rpc(inst, "set_course_schedule", { course_id: course, days: [2, 4], time: "21:30", duration_min: 60, schedule_text: "Tue & Thu · 9:30 PM IST" });
const after2 = (await db.query("select count(*)::int n, count(*) filter (where status = 'cancelled')::int c, min(duration_min) m from public.sessions where course_id = $1", [course])).rows[0];
ok(after2.n === 16 && after2.c === 2 && after2.m === 60, "changing to Tue & Thu keeps the cancelled Tue and Thu, drops the rest and applies the new length");
ok(await rpc(inst, "cancel_sessions", { course_id: course, from: "2027-01-12", to: null, cancel: false }) === 1, "a single cancelled day can be put back");
await fails(rpc(inst, "cancel_sessions", { course_id: course, from: "2027-01-20", to: "2027-01-10", cancel: true }), /on or after/, "an end date before the start is refused");
const moving = (await db.query("select id from public.sessions where course_id = $1 and starts_at = '2027-01-19T16:00:00Z'", [course])).rows[0].id;
await rpc(inst, "upsert_session", { id: moving, course_id: course, topic: "Live class", starts_at: "2027-01-20T16:00:00Z" });
await fails(rpc(inst, "upsert_session", { course_id: course, topic: "Test", starts_at: "2027-01-21T16:00:00Z", duration_min: 2 }), /5 to 300/, "a single class is at least 5 minutes");
{ const t = await rpc(inst, "upsert_session", { course_id: course, topic: "Zoom test", starts_at: "2027-01-21T16:00:00Z", duration_min: 5 });
  ok((await db.query("select duration_min from public.sessions where id = $1", [t])).rows[0].duration_min === 5, "a single class can have its own length (5 minutes)");
  await db.query("delete from public.sessions where id = $1", [t]); }
await rpc(inst, "set_course_schedule", { course_id: course, days: [2, 4], time: "21:30", duration_min: 60, schedule_text: "Tue & Thu · 9:30 PM IST" });
const slots = (await as(stu, "select id, starts_at from public.sessions where course_id = $1 and starts_at in ('2027-01-19T16:00:00Z', '2027-01-20T16:00:00Z')", [course]));
ok(slots.length === 1 && slots[0].id === moving && new Date(slots[0].starts_at).toISOString() === "2027-01-20T16:00:00.000Z", "a rescheduled class stays moved and the schedule doesn't refill its old slot");
ok((await db.query("select count(*)::int n from public.sessions where course_id = $1", [course])).rows[0].n === 16, "saving the schedule again adds no extra class");
await rpc(stu, "mark_seen", { course_id: course, sections: ["sessions"] });
ok((await as(stu, "select section from public.section_seen where section = 'sessions'")).length === 1, "students can mark Sessions as seen");

console.log("Attendance");
const outsider = await signUp("outsider@gmail.com", "Out Sider");
const ses = (await db.query("insert into public.sessions (course_id, starts_at, duration_min, topic) values ($1, now() - interval '3 hours', 90, 'Past class') returning id", [course])).rows[0].id;
const enrolledIds = (await db.query("select student_id from public.enrollments where course_id = $1 and status = 'approved'", [course])).rows.map((r) => r.student_id);
const mk = async (offset) => (await db.query(`insert into public.sessions (course_id, starts_at, duration_min, topic) values ($1, now() + interval '${offset}', 90, 'Window') returning id`, [course])).rows[0].id;
const [early, soon, live] = [await mk("30 minutes"), await mk("8 minutes"), await mk("-20 minutes")];
ok((await as(stu, "select * from public.course_zoom")).length === 0, "students can't read the Zoom link from the table");
ok((await as(inst, "select url from public.course_zoom where course_id = $1", [course]))[0]?.url.includes("zoom.us"), "the instructor can read the Zoom link");
ok((await as(stu, "select has_zoom from public.courses where id = $1", [course]))[0]?.has_zoom === true, "students see that a link is posted");
ok((await db.query("select join_open_min from public.app_settings where id = 1")).rows[0].join_open_min === 10, "students can join from 10 minutes before by default");
await fails(rpc(stu, "join_session", { session_id: early }), /opens 10 minutes before/, "joining 30 minutes early is refused");
ok((await db.query("select count(*)::int n from public.attendance where session_id = $1", [early])).rows[0].n === 0, "a refused join is not recorded");
ok((await rpc(stu, "join_session", { session_id: soon })).includes("zoom.us"), "8 minutes before the start the student gets the link");
ok((await rpc(stu, "join_session", { session_id: live })).includes("zoom.us"), "during the class the student gets the link");
ok((await as(stu, "select clicked_at from public.attendance where session_id = $1", [live]))[0]?.clicked_at, "an allowed join is recorded for the student");
await fails(rpc(stu, "join_session", { session_id: ses }), /ended/, "after the end joining is refused");
ok((await rpc(inst, "join_session", { session_id: early })).includes("zoom.us"), "the instructor gets the link at any time");
await fails(rpc(outsider, "join_session", { session_id: live }), /permission/, "someone outside the course can't get the link");
await fails(rpc(inst, "set_join_window", { min: 15 }), /permission/, "only an admin sets the join window");
await rpc(admin, "set_join_window", { min: 30 });
ok((await rpc(stu, "join_session", { session_id: early })).includes("zoom.us"), "with a 30-minute window, 30 minutes early is allowed");
await rpc(admin, "set_join_window", { min: 10 });
await db.query("update public.sessions set status = 'cancelled' where id = $1", [soon]);
await fails(rpc(stu, "join_session", { session_id: soon }), /cancelled/, "a cancelled class can't be joined");
await rpc("service", "apply_attendance", { session_id: live, rows: JSON.stringify([{ student_id: stu, minutes: 60, first_join: null }]), unmatched: "[]", instance: "i" });
ok((await db.query("select clicked_at from public.attendance where session_id = $1 and student_id = $2", [live, stu])).rows[0].clicked_at, "a Zoom sync keeps the Join press");
await db.query("delete from public.sessions where id = any($1)", [[early, soon, live]]);
await fails(rpcRows(inst, "attendance_roster", { session_id: ses }), /permission denied/, "only the server can read the roster with emails");
const rosterRows = await rpcRows("service", "attendance_roster", { session_id: ses });
ok(rosterRows.length === enrolledIds.length && rosterRows.every((r) => r.email.includes("@")), "the server gets each enrolled student's sign-in email");
await fails(rpc(inst, "apply_attendance", { session_id: ses, rows: "[]", unmatched: "[]", instance: "x" }), /permission denied/, "only the server can save a Zoom sync");
const n = await rpc("service", "apply_attendance", { session_id: ses, rows: JSON.stringify([{ student_id: stu, minutes: 50, first_join: new Date().toISOString() }]), unmatched: JSON.stringify([{ name: "Guest", email: null, minutes: 30 }]), instance: "inst-1" });
ok(n === enrolledIds.length, "a sync writes a row for every enrolled student");
const att = Object.fromEntries((await db.query("select student_id, status, minutes, clicked_at from public.attendance where session_id = $1", [ses])).rows.map((r) => [r.student_id, r]));
ok(att[stu].status === "present" && att[stu].minutes === 50, "50 of 90 minutes is present at the 50% threshold");
ok(enrolledIds.filter((x) => x !== stu).every((x) => att[x].status === "absent"), "students not in Zoom are absent");
{ // the class ended after 20 of its 90 minutes: present is 10+ minutes of the real 20
  const other = enrolledIds.find((x) => x !== stu);
  await rpc("service", "apply_attendance", { session_id: ses, rows: JSON.stringify([{ student_id: stu, minutes: 12, first_join: null }, { student_id: other, minutes: 9, first_join: null }]), unmatched: "[]", instance: "inst-1", class_min: 20 });
  const r = Object.fromEntries((await db.query("select student_id, status from public.attendance where session_id = $1", [ses])).rows.map((x) => [x.student_id, x.status]));
  ok(r[stu] === "present" && r[other] === "absent", "a class ended early: 12 of a real 20 minutes is present, 9 is not");
  await rpc("service", "apply_attendance", { session_id: ses, rows: JSON.stringify([{ student_id: stu, minutes: 45, first_join: null }]), unmatched: "[]", instance: "inst-1", class_min: 150 });
  ok((await db.query("select status from public.attendance where session_id = $1 and student_id = $2", [ses, stu])).rows[0].status === "present", "a class that ran over still needs only half the scheduled 90 minutes");
  await rpc("service", "apply_attendance", { session_id: ses, rows: JSON.stringify([{ student_id: stu, minutes: 50, first_join: null }]), unmatched: "[]", instance: "inst-1" });
}
await rpc(inst, "set_attendance", { session_id: ses, student_id: stu, status: "absent" });
await rpc("service", "apply_attendance", { session_id: ses, rows: JSON.stringify([{ student_id: stu, minutes: 80, first_join: null }]), unmatched: "[]", instance: "inst-1" });
ok((await db.query("select status, source from public.attendance where session_id = $1 and student_id = $2", [ses, stu])).rows[0].status === "absent", "a sync never overrides the instructor's own mark");
ok((await as(stu2, "select student_id from public.attendance")).every((r) => r.student_id === stu2), "students see only their own attendance");
ok((await as(inst, "select * from public.attendance where session_id = $1", [ses])).length === enrolledIds.length, "the instructor sees the whole class");
await fails(rpc(stu, "set_attendance", { session_id: ses, student_id: stu, status: "present" }), /permission/, "students can't mark attendance");
await fails(rpc(inst, "set_attendance_threshold", { pct: 75 }), /permission/, "only admins change the threshold");
await rpc(admin, "set_attendance_threshold", { pct: 75 });
ok((await db.query("select attendance_min_pct from public.app_settings")).rows[0].attendance_min_pct === 75, "admins can change the threshold");
await rpc(admin, "set_attendance_threshold", { pct: 50 });

console.log("A student's page shows only courses the instructor teaches");
const inst2 = await signUp("karan.das@gmail.com", "Karan Das");
await db.exec(`update public.profiles set role = 'instructor' where id = '${inst2}'`);
const [{ id: dom2 }] = (await db.query("insert into public.domains (name) values ('SQL') returning id")).rows;
const course2 = await rpc(inst2, "upsert_course", { name: "SQL Batch 2", domain_id: dom2, starts_on: "2027-01-04", ends_on: "2027-02-26", seats: 10, schedule_text: "", description: "", status: "open" });
await rpc(stu, "request_enrollment", { course_id: course2 });
await rpc(inst2, "decide_enrollment", { enrollment_ids: (await as(inst2, "select id from public.enrollments where course_id = $1", [course2])).map((r) => r.id), approve: true });
const ses2 = (await db.query("insert into public.sessions (course_id, starts_at, duration_min, topic) values ($1, now() - interval '3 hours', 60, 'Joins') returning id", [course2])).rows[0].id;
await rpc(inst2, "set_attendance", { session_id: ses2, student_id: stu, status: "present" });
const seenBy = async (who) => ({
  courses: (await as(who, "select course_id from public.enrollments where student_id = $1", [stu])).map((r) => r.course_id),
  subs: (await as(who, "select a.course_id from public.submissions s join public.assignments a on a.id = s.assignment_id where s.student_id = $1", [stu])).map((r) => r.course_id),
  grades: (await as(who, "select g.submission_id from public.grades g join public.submissions s on s.id = g.submission_id where s.student_id = $1", [stu])).length,
  att: (await as(who, "select x.course_id from public.attendance t join public.sessions x on x.id = t.session_id where t.student_id = $1", [stu])).map((r) => r.course_id),
});
const k = await seenBy(inst2), p1 = await seenBy(inst), ad = await seenBy(admin);
ok((await as(inst2, "select full_name from public.profiles where id = $1", [stu]))[0]?.full_name === "Emily Chen", "an instructor can see a student in their course");
ok(k.courses.join() === course2 && p1.courses.join() === course, "each instructor sees the student's enrollment only in their own course");
ok(k.subs.length === 0 && k.grades === 0, "another instructor can't see the student's submissions or grades from a course they don't teach");
ok(p1.subs.length > 0 && p1.subs.every((c) => c === course) && p1.grades > 0, "the course's own instructor sees them");
ok(k.att.every((c) => c === course2) && p1.att.every((c) => c === course) && p1.att.length > 0 && k.att.length === 1, "attendance is visible only to the instructor of that course");
ok(ad.courses.length === 2 && ad.att.some((c) => c === course2), "admins see every course");
await db.query("delete from public.sessions where id = $1", [ses2]);

console.log("Folders in course content, students' own notes, GitHub assignments (0012)");
await rpc(inst, "add_course_file", { course_id: course, kind: "note", title: "a.pdf", storage_path: `${course}/a.pdf`, size_bytes: 10, folder: "Week 1/Slides/" });
await rpc(inst, "add_course_file", { course_id: course, kind: "note", title: "b.csv", storage_path: `${course}/b.csv`, size_bytes: 10, folder: "Week 1/Data" });
await rpc(inst, "add_course_file", { course_id: course, kind: "note", title: "c.pdf", storage_path: `${course}/c.pdf`, size_bytes: 10, folder: "Week 10" });
ok((await as(stu, "select folder from public.course_files where title = 'a.pdf'"))[0]?.folder === "Week 1/Slides", "an uploaded folder keeps its path, tidied");
await fails(rpc(inst, "add_course_file", { course_id: course, kind: "note", title: "x", storage_path: `${course}/x`, size_bytes: 1, folder: "Week 1/../../etc" }), /can’t be used/, "a folder path can't climb out with ..");
await fails(rpc(stu, "remove_course_folder", { course_id: course, folder: "Week 1" }), /permission/, "students can't remove folders");
const gonePaths = await rpc(inst, "remove_course_folder", { course_id: course, folder: "Week 1" });
ok(gonePaths.length === 2 && (await as(inst, "select title from public.course_files where title = 'c.pdf'")).length === 1, "removing a folder removes everything under it, and not 'Week 10'");
const notePath = `${stu}/${course}/n1-notes.md`;
await as(stu, "insert into storage.objects (bucket_id, name) values ('notes', $1)", [notePath]);
await fails(as(stu2, "insert into storage.objects (bucket_id, name) values ('notes', $1)", [`${stu}/${course}/sneaky.md`]), /row-level security/, "a student can't upload into someone else's notes");
await fails(as(stu3, "insert into storage.objects (bucket_id, name) values ('notes', $1)", [`${stu3}/${course}/x.md`]), /row-level security/, "a student can't add notes to a course they're not in");
const noteId = await rpc(stu, "add_student_note", { course_id: course, title: "notes.md", storage_path: notePath, size_bytes: 120 });
await fails(rpc(stu, "add_student_note", { course_id: course, title: "x.md", storage_path: `${stu2}/${course}/x.md`, size_bytes: 1 }), /permission/, "a note must sit in the student's own folder");
await fails(rpc(stu, "add_student_note", { course_id: course, title: "tool.exe", storage_path: `${stu}/${course}/t.exe`, size_bytes: 1 }), /programs/, "programs can't be kept as notes");
ok((await as(stu, "select id from public.student_notes")).length === 1, "a student sees their own notes");
ok((await as(inst, "select id from public.student_notes")).length === 0 && (await as(stu2, "select id from public.student_notes")).length === 0, "nobody else sees them, not even the instructor");
ok((await as(inst, "select name from storage.objects where bucket_id = 'notes'")).length === 0, "the instructor can't read the stored note");
await fails(rpc(stu2, "remove_student_note", { id: noteId }), /already gone/, "another student can't delete it");
const extra = await rpc(stu, "add_student_note", { course_id: course, title: "more.md", storage_path: `${stu}/${course}/n2-more.md`, size_bytes: 5 });
ok((await rpc(stu, "remove_student_note", { id: extra })) === `${stu}/${course}/n2-more.md`, "deleting a note returns its stored file");
const gh = await rpc(inst, "upsert_assignment", { course_id: course, title: "Capstone", instructions: "", due_at: new Date(Date.now() + 5 * 864e5).toISOString(), allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "Project", max_points: 10 }], publish: true, submit_via: "github" });
await fails(rpc(stu, "begin_submission", { assignment_id: gh, files: [{ name: "a.py", size: 5, type: "x" }] }), /GitHub link/, "a GitHub assignment refuses files");
await fails(rpc(stu, "submit_link", { assignment_id: asg, url: "https://github.com/emily/x" }), /takes files/, "a file assignment refuses a link");
await fails(rpc(stu, "submit_link", { assignment_id: gh, url: "https://gitlab.com/emily/x" }), /repository’s link/, "only GitHub repository links");
await rpc(stu, "submit_link", { assignment_id: gh, url: "https://github.com/emily-chen/capstone.git/" });
const [ghs] = await as(inst, "select repo_url, current_version, status from public.submissions where assignment_id = $1", [gh]);
ok(ghs?.repo_url === "https://github.com/emily-chen/capstone" && ghs.current_version === 1 && ghs.status === "submitted", "the link is handed in, tidied, and the instructor sees it");
await rpc(stu, "submit_link", { assignment_id: gh, url: "https://github.com/emily-chen/capstone-v2" });
ok((await as(stu, "select repo_url from public.submissions where assignment_id = $1", [gh]))[0]?.repo_url.endsWith("capstone-v2"), "the link can change before the due date");
await fails(rpc(inst, "upsert_assignment", { id: gh, course_id: course, title: "Capstone", instructions: "", due_at: new Date(Date.now() + 5 * 864e5).toISOString(), allowed_types: [], late_policy: "accept", graders: [], rubric: [{ label: "Project", max_points: 10 }], publish: true, submit_via: "files" }), /can’t change/, "how it's handed in can't change once students have");
await db.query("update public.assignments set due_at = now() - interval '1 hour' where id = $1", [gh]);
await fails(rpc(stu, "submit_link", { assignment_id: gh, url: "https://github.com/emily-chen/other" }), /due date has passed/, "after the due date the link can't change");

console.log("Resubmission, deactivation, closing");
const b2 = await rpc(stu, "begin_submission", { assignment_id: asg, files: [{ name: "v2.py", size: 50, type: "text/x-python" }] });
ok(b2.version === 2, "a resubmission gets version 2");
const fin2 = await rpc(stu, "finish_submission", { submission_id: b2.submission_id, version: 2, checks: [{ file_id: b2.files[0].id, ok: false, note: "Not valid UTF-8 text", zip_listing: null }] });
ok(fin2.ok === false && (await as(stu, "select current_version from public.submissions"))[0].current_version === 1, "a failed check keeps the earlier version");
await rpc(admin, "set_status", { user_id: stu2, status: "deactivated" });
ok((await as(stu2, "select * from public.courses")).length === 0, "a deactivated user sees nothing");
await fails(rpc(admin, "close_course", { course_id: course }), /Only the course’s instructor/, "admins can't close someone's course");
await rpc(inst, "close_course", { course_id: course });
const [cc] = await as(stu, "select status, files_expire_on from public.courses where id = $1", [course]);
ok(cc.status === "closed" && cc.files_expire_on, "closing sets the file expiry date");
await fails(rpc(stu, "begin_submission", { assignment_id: asg, files: [{ name: "a.py", size: 5, type: "x" }] }), /closed/, "closed course refuses uploads");

console.log("Announcements and new-item counts");
const before = (await db.query("select count(*)::int n from public.email_outbox")).rows[0].n;
await rpc(inst, "post_announcement", { course_id: course, title: "Room change", body: "We meet in room 4 today." });
ok((await db.query("select count(*)::int n from public.email_outbox")).rows[0].n === before, "announcements are not emailed");
ok((await as(stu, "select title from public.announcements where course_id = $1 and title = 'Room change'", [course])).length === 1, "students see the announcement in the portal");
await rpc(stu, "mark_seen", { course_id: course, sections: ["announcements", "grades"] });
ok((await as(stu, "select section from public.section_seen where section in ('announcements', 'grades')")).length === 2, "a student records which sections they've seen");
ok((await as(inst, "select * from public.section_seen")).length === 0, "nobody else can read another person's seen times");
await fails(rpc(outsider, "mark_seen", { course_id: course, sections: ["grades"] }), /permission/, "can't mark a course you're not in");

console.log("Email outbox");
const batch = await rpcRows("service", "outbox_claim", { limit: 100 });
ok(batch.length > 0 && batch.every((m) => m.to_email), "outbox hands the sender an address for each email");
await fails(rpcRows(stu, "outbox_claim", { limit: 1 }), /permission denied/, "only the server can read the outbox");

console.log("Deleting accounts");
await fails(rpc(stu, "begin_delete_user", { user_id: grader }), /permission/, "a student can't delete someone else");
await fails(rpc(admin, "begin_delete_user", { user_id: admin }), /only admin/, "the only admin can't delete themselves");
await fails(rpc(admin, "begin_delete_user", { user_id: inst }), /teaches 1 course/, "can't delete an instructor who still has courses");
const gradedBefore = (await db.query("select count(*)::int n from public.grades where graded_by = $1", [grader])).rows[0].n;
await db.query("insert into public.staff_invites (email, role, token_hash, expires_at) values ('arjun@gmail.com', 'grader', $1, now() + interval '7 days')", [sha("stale")]).catch(() => null);
const g1 = await rpc(admin, "begin_delete_user", { user_id: grader });
ok(Array.isArray(g1.paths) && g1.name === "Arjun Mehta", "admin can delete a grader");
await db.query("delete from auth.users where id = $1", [grader]);
ok((await db.query("select count(*)::int n from public.grades where graded_by is null")).rows[0].n >= gradedBefore && gradedBefore > 0, "grades the grader gave stay, without their name");
ok((await db.query("select count(*)::int n from public.staff_invites where lower(email) = 'arjun@gmail.com'")).rows[0].n === 0, "their invites are cleared");
ok((await db.query("select count(*)::int n from private.contacts where user_id = $1", [grader])).rows[0].n === 0, "their email is gone");
const subsBefore = (await db.query("select count(*)::int n from public.submissions where student_id = $1", [stu])).rows[0].n;
const s1 = await rpc(stu, "begin_delete_user", { user_id: stu });
ok(subsBefore > 0 && s1.paths.length > 0, "a student can delete their own account; their stored files are listed for removal");
ok(s1.note_paths?.length === 1 && s1.note_paths[0] === notePath, "their notes are listed for removal too");
await db.query("delete from auth.users where id = $1", [stu]);
const left = (await db.query("select (select count(*) from public.submissions where student_id = $1) + (select count(*) from public.enrollments where student_id = $1) + (select count(*) from public.profiles where id = $1) n", [stu])).rows[0].n;
ok(Number(left) === 0, "their profile, enrollments, submissions and grades are deleted");
ok((await db.query("select count(*)::int n from public.audit_log where action = 'users.delete'")).rows[0].n === 2, "both deletions are in the audit log");

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
