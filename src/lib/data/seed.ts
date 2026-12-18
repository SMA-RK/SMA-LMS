// Demo data, ported from the prototype's data.js. Used by the in-memory store
// (no Supabase env) and by scripts/seed.mjs for local and staging databases.
//
// Dates are relative to "now", so the demo always looks current: AI/ML Batch 7
// started three Mondays ago and, like every batch, runs 8 weeks.

import type { Tables } from "./types";

type Seed = { [K in keyof Tables]: Tables[K][] } & {
  contacts: { user_id: string; email: string; phone: string | null }[];
  /** Plain tokens for the demo's pending invites (only hashes go in the table). */
  inviteTokens: Record<string, string>;
  /** Sample bytes for seeded submission files, keyed by storage path. */
  blobs: Record<string, string>;
};

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString();
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Monday 00:00 UTC of the week containing d. */
function mondayOf(d: Date) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (x.getUTCDay() + 6) % 7; // Mon=0
  return new Date(x.getTime() - dow * DAY);
}

/** 8-week batch: Monday start, Friday of week 8 end. */
const batch = (start: Date) => ({ starts_on: ymd(start), ends_on: ymd(new Date(start.getTime() + (7 * 7 + 4) * DAY)) });

export const STUDENT_NAMES = [
  "Emily Chen", "Kevin Nguyen", "Aisha Patel", "Omar Haddad", "Mei Lin",
  "Rahul Sharma", "Lucas Silva", "Zara Ahmed", "Noah Kim", "Ana Lopez",
];
const FILLER_FIRST = ["Maya", "Ethan", "Priyanka", "Daniel", "Sofia", "Arun", "Chloe", "Marcus", "Leila", "Jonah", "Nadia", "Tomas", "Ritu", "Grace", "Samir", "Ivy", "Felix", "Anjali", "Oscar", "Hannah", "Vikram", "Elena", "Theo", "Kavya", "Ben", "Lina", "Jamal", "Rosa", "Dev"];
const FILLER_LAST = ["Brooks", "Rao", "Kaur", "Wright", "Moreno", "Iyer", "Fischer", "Bell", "Khan", "Price", "Ortiz", "Novak", "Menon", "Hughes", "Qureshi", "Park", "Lang", "Reddy", "Castro", "Ward", "Bose", "Russo", "Grant", "Nair", "Cole", "Haas", "Okafor", "Vega", "Shah"];

const slug = (n: string) => n.toLowerCase().replace(/[^a-z]+/g, ".");
export const userId = (n: string) => "u-" + slug(n).replace(/\./g, "-");

export function buildSeed(now = new Date()): Seed {
  const thisMonday = mondayOf(now);
  const w = (n: number) => new Date(thisMonday.getTime() + n * 7 * DAY);
  const ml7Start = w(-3);
  const at = (base: Date, days: number, hhmmUtc: string) => {
    const [h, m] = hhmmUtc.split(":").map(Number);
    return new Date(base.getTime() + days * DAY + (h * 60 + m) * 60_000);
  };
  const ago = (ms: number) => iso(new Date(now.getTime() - ms));

  const s: Seed = {
    profiles: [], contacts: [], staff_invites: [], domains: [], courses: [], course_graders: [],
    enrollments: [], sessions: [], course_files: [], student_notes: [], announcements: [], assignments: [],
    rubric_criteria: [], assignment_graders: [], submissions: [], submission_files: [], grades: [],
    grading_holds: [], audit_log: [], app_settings: [], section_seen: [], attendance: [], course_zoom: [], inviteTokens: {}, blobs: {},
  };

  // ---- people ----
  const person = (name: string, role: Tables["profiles"]["role"], email: string, tz = "America/New_York", onboarded = true) => {
    const id = userId(name);
    s.profiles.push({ id, full_name: name, role, status: "active", time_zone: tz, onboarded_at: onboarded ? ago(30 * DAY) : null, prefs: { gradeMail: true, remind: "60", daily: true }, created_at: ago(60 * DAY) });
    s.contacts.push({ user_id: id, email, phone: null });
    return id;
  };
  const admin = person("Meera Joshi", "admin", "admin@smatech.example", "Asia/Kolkata");
  const priya = person("Priya Raman", "instructor", "priya.r@gmail.com", "Asia/Kolkata");
  const karan = person("Karan Das", "instructor", "karan.das@gmail.com", "Asia/Kolkata");
  const arjun = person("Arjun Mehta", "grader", "arjun.m@gmail.com", "Asia/Kolkata");
  const sara = person("Sara Iyer", "grader", "sara.iyer@gmail.com", "Asia/Kolkata");
  const tzs = ["America/New_York", "America/Chicago", "America/Los_Angeles"];
  const stu = STUDENT_NAMES.map((n, i) => person(n, "student", slug(n) + "@gmail.com", tzs[i % 3], n !== "Emily Chen"));
  const filler = FILLER_FIRST.map((f, i) => person(`${f} ${FILLER_LAST[i]}`, "student", `${slug(f)}.${slug(FILLER_LAST[i])}@gmail.com`, tzs[i % 3]));
  const reqs = [["Diego Ramos", "America/Chicago", 2 * 3600_000], ["Hana Sato", "America/Los_Angeles", DAY], ["Ivan Petrov", "America/New_York", DAY + 3600_000]] as const;
  const reqIds = reqs.map(([n, tz]) => person(n, "student", slug(n) + "@gmail.com", tz));

  // pending staff invite (token "demo-invite-new-instructor")
  s.staff_invites.push({ id: "inv-1", email: "new.instructor@gmail.com", role: "instructor", invited_by: admin, created_at: ago(5 * DAY), expires_at: iso(new Date(now.getTime() + 2 * DAY)), used_at: null, revoked_at: null });
  s.inviteTokens["inv-1"] = "demo-invite-new-instructor";

  // ---- domains & courses ----
  const dom = (id: string, name: string) => (s.domains.push({ id, name }), id);
  const D = { ai: dom("d-aiml", "AI/ML"), sql: dom("d-sql", "SQL"), de: dom("d-de", "Data Engineering"), py: dom("d-py", "Python"), web: dom("d-web", "Web") };
  const course = (id: string, o: Partial<Tables["courses"]> & { name: string; domain_id: string; instructor_id: string; start: Date }) => {
    const { start, ...rest } = o;
    s.courses.push({ id, description: "", seats: 40, status: "open", schedule_text: "Mon–Fri · 9:30 PM IST", meet_days: [], meet_time: null, meet_duration_min: 90, has_zoom: false, closed_at: null, files_expire_on: null, created_at: ago(40 * DAY), ...batch(start), ...rest });
    return id;
  };
  const ml7 = course("c-ml7", { name: "AI/ML Batch 7", domain_id: D.ai, instructor_id: priya, start: ml7Start, status: "running", has_zoom: true, meet_days: [1, 2, 3, 4, 5], meet_time: "21:30", description: "Python, statistics, classical ML and a capstone. Evening US time." });
  s.course_zoom.push({ course_id: ml7, url: "https://zoom.us/j/8812004417" });
  const ml6Start = w(-14);
  const ml6 = course("c-ml6", { name: "AI/ML Batch 6", domain_id: D.ai, instructor_id: priya, start: ml6Start, status: "closed", closed_at: iso(new Date(ml6Start.getTime() + 8 * 7 * DAY)), files_expire_on: ymd(new Date(ml6Start.getTime() + (8 * 7 + 90) * DAY)) });
  const sql2 = course("c-sql2", { name: "SQL Batch 2", domain_id: D.sql, instructor_id: karan, start: w(3), seats: 30, schedule_text: "Mon–Thu · 8:30 PM IST", description: "Queries, joins, window functions and query tuning on PostgreSQL." });
  const de1 = course("c-de1", { name: "Data Engineering 1", domain_id: D.de, instructor_id: karan, start: w(4), description: "Pipelines, Spark and orchestration, ending with a deployed project." });
  course("c-ml8", { name: "AI/ML Batch 8", domain_id: D.ai, instructor_id: priya, start: w(6), description: "The next AI/ML cohort. Same curriculum." });
  const py3 = course("c-py3", { name: "Python Basics 3", domain_id: D.py, instructor_id: karan, start: w(3), seats: 30, schedule_text: "Tue & Thu · 9:00 PM IST", description: "A gentle start for people new to programming." });
  const web1 = course("c-web1", { name: "Web Foundations 1", domain_id: D.web, instructor_id: karan, start: w(5), seats: 25, schedule_text: "Mon–Fri · 8:30 PM IST", description: "HTML, CSS and JavaScript from first principles." });

  s.course_graders.push({ course_id: ml7, grader_id: arjun }, { course_id: ml7, grader_id: sara });

  // ---- enrollments ----
  let en = 0;
  const enroll = (course_id: string, student_id: string, status: Tables["enrollments"]["status"] = "approved", when = ago(30 * DAY)) =>
    s.enrollments.push({ id: `e-${++en}`, course_id, student_id, status, requested_at: when, decided_by: status === "requested" ? null : priya, decided_at: status === "requested" ? null : when });
  stu.forEach((id) => enroll(ml7, id));
  stu.slice(1, 9).forEach((id) => enroll(ml6, id, "approved", ago(100 * DAY)));
  filler.slice(0, 12).forEach((id) => enroll(sql2, id));
  filler.slice(0, 28).forEach((id) => enroll(de1, id));
  filler.slice(0, 29).forEach((id) => enroll(py3, id));
  filler.slice(0, 25).forEach((id) => enroll(web1, id));
  enroll(py3, stu[0], "requested", ago(DAY));
  enroll(sql2, stu[2]); // also in Karan's course: Priya never sees it on her student pages
  reqIds.forEach((id, i) => enroll(ml7, id, "requested", ago(reqs[i][2])));

  // ---- sessions: Mon–Fri 9:30 PM IST (16:00 UTC) for 8 weeks ----
  const topics = ["Python refresher", "NumPy arrays", "Pandas basics", "Data cleaning", "Visualisation", "Statistics I", "Statistics II", "Probability", "Pandas groupby and merges", "Exploratory analysis", "Linear algebra", "Gradient descent", "Linear regression", "Feature scaling", "Regularisation", "Model evaluation", "Logistic regression", "Decision trees", "Ensembles", "Capstone kickoff", "SVMs", "Clustering", "PCA", "Pipelines", "Holiday", "Capstone clinic", "Neural nets I", "Neural nets II", "Time series", "Recommenders", "NLP basics", "Deployment", "Capstone check-in", "Review", "Interview prep", "Capstone demos I", "Capstone demos II", "Capstone demos III", "Retrospective", "Graduation"];
  let sn = 0;
  for (let wk = 0; wk < 8; wk++) for (let d = 0; d < 5; d++) {
    const i = wk * 5 + d;
    const starts = at(ml7Start, wk * 7 + d, "16:00");
    s.sessions.push({ id: `s-${++sn}`, course_id: ml7, starts_at: iso(starts), duration_min: 90, topic: topics[i], status: topics[i] === "Holiday" ? "cancelled" : "scheduled", from_schedule: true, planned_at: iso(starts), note: topics[i] === "Holiday" ? "Public holiday" : null, created_at: ago(40 * DAY), updated_at: ago(40 * DAY), attendance_synced_at: null, zoom_instance: null, zoom_unmatched: [] });
  }

  // ---- course files: notes in Storage, recordings as links ----
  s.course_files.push(
    { id: "f-1", course_id: ml7, kind: "note", title: "Week 3 slides.pdf", storage_path: `${ml7}/f-1-week-3-slides.pdf`, url: null, size_bytes: 2_200_000, uploaded_by: priya, created_at: ago(2 * DAY), folder: "Week 3" },
    { id: "f-2", course_id: ml7, kind: "recording", title: "Recording – Ensembles", storage_path: null, url: "https://drive.google.com/file/d/demo-ensembles/view", size_bytes: null, uploaded_by: priya, created_at: ago(3 * DAY), folder: "" },
    { id: "f-3", course_id: ml7, kind: "note", title: "Syllabus.pdf", storage_path: `${ml7}/f-3-syllabus.pdf`, url: null, size_bytes: 340_000, uploaded_by: priya, created_at: iso(ml7Start), folder: "" },
    { id: "f-4", course_id: ml7, kind: "note", title: "housing.csv", storage_path: `${ml7}/f-4-housing.csv`, url: null, size_bytes: 48, uploaded_by: priya, created_at: ago(2 * DAY), folder: "Week 3/Data" },
  );
  s.blobs[`${ml7}/f-4-housing.csv`] = "sqft,price\n1200,310000\n1800,425000\n";
  s.blobs[`${ml7}/f-1-week-3-slides.pdf`] = SAMPLE_PDF("Week 3 slides");
  s.blobs[`${ml7}/f-3-syllabus.pdf`] = SAMPLE_PDF("AI/ML Batch 7 syllabus");

  // ---- announcements ----
  s.announcements.push(
    { id: "an-1", course_id: ml7, title: "No class on 25 December", body: "Batch 7 resumes on 28 December at the usual time. Enjoy the break.", author_id: priya, created_at: ago(3 * 3600_000), emailed_at: ago(3 * 3600_000) },
    { id: "an-2", course_id: ml7, title: "Capstone proposals due soon", body: "Keep it to one page. I’ll review each proposal in the session after the deadline.", author_id: priya, created_at: ago(2 * DAY), emailed_at: ago(2 * DAY) },
  );

  // ---- assignments (due Wednesdays 11:59 PM IST = 18:29 UTC) ----
  const assign = (id: string, o: Omit<Tables["assignments"], "id" | "course_id" | "created_at" | "published_at" | "points" | "submit_via"> & { submit_via?: "files" | "github"; rub: [string, number][]; gr: string[] }) => {
    const { rub, gr, ...rest } = o;
    s.assignments.push({ id, course_id: ml7, created_at: ago(30 * DAY), published_at: ago(25 * DAY), points: rub.reduce((a, r) => a + r[1], 0), ...rest, submit_via: rest.submit_via ?? "files" });
    rub.forEach(([label, max], i) => s.rubric_criteria.push({ id: `${id}-r${i + 1}`, assignment_id: id, label, max_points: max, position: i }));
    gr.forEach((g) => s.assignment_graders.push({ assignment_id: id, grader_id: g }));
  };
  assign("a-2", { title: "Week 2: NumPy basics", due_at: iso(at(ml7Start, 16, "18:29")), allowed_types: ["ipynb", "py"], late_policy: "accept", instructions: "Vectorise the three loops in the starter notebook and explain the speed-up you measured.", rub: [["Correctness", 40], ["Code quality", 30], ["Write-up", 30]], gr: [arjun] });
  assign("a-3", { title: "Week 3: Exploratory data analysis", due_at: iso(at(ml7Start, 23, "18:29")), allowed_types: ["ipynb", "csv"], late_policy: "accept", instructions: "Explore the housing dataset. Show three findings with a chart each and a short written summary.", rub: [["Correct analysis", 40], ["Code quality", 30], ["Write-up", 30]], gr: [arjun, sara] });
  assign("a-4", { title: "Week 4: Linear regression from scratch", due_at: iso(at(ml7Start, 30, "18:29")), allowed_types: ["ipynb", "py", "csv", "zip"], late_policy: "accept", instructions: "Implement gradient descent in a notebook, then compare your result with scikit-learn’s LinearRegression on the same data.", rub: [["Correctness", 40], ["Code quality", 30], ["Write-up", 30]], gr: [arjun] });
  assign("a-5", { title: "Capstone milestone 1: Proposal", due_at: iso(at(ml7Start, 35, "18:29")), allowed_types: ["pdf", "docx"], late_policy: "block", instructions: "One page: the problem, the dataset you will use, and how you will measure success.", rub: [["Problem and data", 20], ["Approach", 20], ["Clarity", 10]], gr: [sara] });
  assign("a-6", { title: "Capstone project", due_at: iso(at(ml7Start, 54, "18:29")), allowed_types: [], late_policy: "accept", submit_via: "github", instructions: "Build it in a GitHub repository and hand in the link. Keep pushing as you go; we grade what’s there on the due date.", rub: [["Working project", 50], ["Code quality", 25], ["README and demo", 25]], gr: [sara] });

  // ---- submissions, files, grades, holds ----
  let sb = 0, sf = 0, gd = 0;
  const sub = (aid: string, name: string, o: { files: [string, number][]; daysAfterStart: number; late?: boolean; grade?: { score: number; rub?: number[]; by: string; fb: string; status: "draft" | "approved" }; heldBy?: string }) => {
    const studentId = userId(name);
    const id = `sub-${++sb}`;
    s.submissions.push({ id, assignment_id: aid, student_id: studentId, current_version: 1, submitted_at: iso(at(ml7Start, o.daysAfterStart, "15:00")), is_late: !!o.late, status: "submitted" });
    for (const [fname, size] of o.files) {
      const fid = `sf-${++sf}`;
      const ext = fname.split(".").pop()!;
      const path = `${ml7}/${aid}/${studentId}/v1/${fid}-${fname}`;
      s.submission_files.push({ id: fid, submission_id: id, version: 1, storage_path: path, file_name: fname, file_type: ext, size_bytes: size, check_status: "ok", check_note: null, zip_listing: ext === "zip" ? SAMPLE_ZIP_LISTING : null, deleted_at: null, created_at: iso(at(ml7Start, o.daysAfterStart, "15:00")) });
      s.blobs[path] = SAMPLE[ext]?.(name) ?? "";
    }
    if (o.grade) {
      const g = o.grade;
      const crit = g.rub ? Object.fromEntries(g.rub.map((v, i) => [`${aid}-r${i + 1}`, v])) : null;
      s.grades.push({ id: `g-${++gd}`, submission_id: id, score: g.score, criterion_scores: crit, feedback: g.fb, graded_by: g.by, graded_at: ago(DAY), status: g.status, approved_by: g.status === "approved" ? priya : null, approved_at: g.status === "approved" ? ago(DAY) : null });
    }
    if (o.heldBy) s.grading_holds.push({ submission_id: id, grader_id: o.heldBy, held_at: ago(5 * 60_000) });
  };
  const a2Scores = [90, 70, 95, 82, 88, 91, 77, 85, 0, 80];
  STUDENT_NAMES.forEach((n, i) => { if (n !== "Noah Kim") sub("a-2", n, { files: [["notebook.ipynb", 1_400_000]], daysAfterStart: 16, grade: { score: a2Scores[i], by: arjun, fb: "Well structured.", status: "approved" } }); });
  sub("a-3", "Emily Chen", { files: [["eda.ipynb", 2_200_000], ["housing.csv", 640_000]], daysAfterStart: 23, grade: { score: 86, rub: [35, 25, 26], by: arjun, fb: "Clear plots. Add a short summary at the top.", status: "approved" } });
  sub("a-3", "Kevin Nguyen", { files: [["kevin_eda.ipynb", 1_900_000]], daysAfterStart: 24, late: true });
  sub("a-3", "Aisha Patel", { files: [["analysis.ipynb", 2_800_000], ["data.csv", 640_000]], daysAfterStart: 22, heldBy: sara });
  sub("a-3", "Omar Haddad", { files: [["eda_omar.ipynb", 1_200_000]], daysAfterStart: 23 });
  sub("a-3", "Mei Lin", { files: [["mei_eda.ipynb", 2_000_000]], daysAfterStart: 23, grade: { score: 78, rub: [30, 24, 24], by: arjun, fb: "Good charts; the third finding needs evidence.", status: "draft" } });
  sub("a-3", "Rahul Sharma", { files: [["eda.ipynb", 2_400_000]], daysAfterStart: 22, grade: { score: 91, rub: [37, 27, 27], by: sara, fb: "Excellent write-up.", status: "draft" } });
  sub("a-3", "Lucas Silva", { files: [["lucas.ipynb", 1_700_000]], daysAfterStart: 23, grade: { score: 84, rub: [34, 25, 25], by: sara, fb: "Solid.", status: "draft" } });
  sub("a-3", "Zara Ahmed", { files: [["zara_eda.ipynb", 2_100_000]], daysAfterStart: 21, grade: { score: 88, rub: [36, 26, 26], by: arjun, fb: "Nice and tidy.", status: "approved" } });
  sub("a-3", "Ana Lopez", { files: [["ana.ipynb", 1_300_000], ["notes.zip", 3_100_000]], daysAfterStart: 23 });
  sub("a-4", "Rahul Sharma", { files: [["linreg.ipynb", 1_100_000], ["gd.py", 6_000]], daysAfterStart: 26 });
  sub("a-4", "Zara Ahmed", { files: [["regression.ipynb", 1_600_000]], daysAfterStart: 26 });
  // a GitHub assignment, handed in as a link
  s.submissions.push({ id: `sub-${++sb}`, assignment_id: "a-6", student_id: userId("Aisha Patel"), current_version: 1, submitted_at: ago(DAY), is_late: false, status: "submitted", repo_url: "https://github.com/aisha-patel/house-prices" });

  // ---- audit log ----
  let au = 0;
  const audit = (msAgo: number, kind: Tables["audit_log"]["kind"], action: string, summary: string, detail = "", actor = priya) =>
    s.audit_log.push({ id: `au-${++au}`, actor_id: actor, kind, action, summary, detail, at: ago(msAgo) });
  audit(2 * 3600_000, "grades", "grades.approve", "Priya Raman approved 6 grades", "Week 2: NumPy basics · AI/ML Batch 7");
  audit(DAY, "roles", "roles.set", "Meera Joshi made Sara Iyer a grader", "", admin);
  audit(DAY + 60_000, "grades", "grades.change", "Priya Raman changed Kevin Nguyen’s grade 58 → 62", "Week 2: NumPy basics");
  audit(3 * DAY, "enrollments", "enrollments.approve", "Priya Raman approved 2 students", "AI/ML Batch 7");

  s.app_settings.push({ id: 1, retention_days: 90, max_upload_mb: 20, require_approval: true, attendance_min_pct: 50, join_open_min: 10 });

  // ---- attendance for ml7's past classes (as if synced from Zoom) ----
  const ml7Students = s.enrollments.filter((e) => e.course_id === ml7 && e.status === "approved").map((e) => e.student_id);
  for (const ses of s.sessions.filter((x) => x.course_id === ml7 && x.status === "scheduled" && Date.parse(x.starts_at) + 120 * 60_000 < now.getTime()).slice(-10)) {
    ses.attendance_synced_at = iso(new Date(Date.parse(ses.starts_at) + 2 * 3600_000));
    ses.zoom_instance = "demo-" + ses.id;
    ml7Students.forEach((sid, i) => {
      const n = ((Math.imul(i * 31 + Number(ses.id.slice(2)) * 17 + 5, 2654435761) >>> 0) >>> 7) % 10; // a stable spread
      const minutes = n === 0 ? 0 : n === 1 ? 25 : 70 + (n % 4) * 5;
      s.attendance.push({ session_id: ses.id, student_id: sid, status: minutes >= 45 ? "present" : "absent", minutes, first_join: minutes ? iso(new Date(Date.parse(ses.starts_at) + n * 60_000)) : null, clicked_at: minutes ? iso(new Date(Date.parse(ses.starts_at) + n * 60_000 - 30_000)) : null, source: "zoom", updated_at: ses.attendance_synced_at! });
    });
    ses.zoom_unmatched = Number(ses.id.slice(2)) % 3 === 0 ? [{ name: "iPhone (2)", email: null, minutes: 64 }] : [];
  }
  return s;
}

// ---------- sample file contents, so previews have something real to show ----------
const NB = (name: string) => JSON.stringify({
  nbformat: 4, nbformat_minor: 5, metadata: {},
  cells: [
    { cell_type: "markdown", source: [`# Housing EDA\n`, `${name}`] },
    { cell_type: "code", execution_count: 3, source: ['df.groupby("city")["price"].mean().sort_values()'], outputs: [{ output_type: "execute_result", data: { "text/plain": ["city\nAustin     412.5\nChicago    455.2\nBoston     688.0"] } }] },
    { cell_type: "code", execution_count: 4, source: ['sns.histplot(df.price, bins=30)\nplt.title("Price distribution")'], outputs: [] },
    { cell_type: "markdown", source: ["Prices are right-skewed; Boston is the outlier."] },
  ],
});
const SAMPLE: Record<string, (n: string) => string> = {
  ipynb: NB,
  csv: () => "city,price,sqft,beds\nAustin,412500,1840,3\nBoston,688000,1320,2\nChicago,455200,1610,3\nDenver,521000,1720,3\n",
  py: () => "def gradient_descent(X, y, lr=0.01, epochs=1000):\n    w = np.zeros(X.shape[1])\n    for _ in range(epochs):\n        grad = X.T @ (X @ w - y) / len(y)\n        w -= lr * grad\n    return w\n",
  zip: () => "",
};
const SAMPLE_ZIP_LISTING = [
  { name: "README.md", size: 2_048 }, { name: "helpers.py", size: 9_216 },
  { name: "figures/price.png", size: 215_040 }, { name: "figures/map.png", size: 397_312 },
];
/** A tiny valid one-page PDF with a title line. */
function SAMPLE_PDF(title: string) {
  const text = title.replace(/[()\\]/g, "");
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
