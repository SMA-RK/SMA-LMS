// Row types for every table in the SMALearn schema (see supabase/migrations).
// The mock store and the Supabase client both return these shapes, so the
// screen queries in lib/queries work unchanged against either.

export type Role = "student" | "instructor" | "grader" | "admin";
export type UserStatus = "active" | "deactivated";
export type CourseStatus = "draft" | "open" | "running" | "closed";
export type EnrollmentStatus = "requested" | "approved" | "rejected" | "withdrawn" | "removed";
export type SessionStatus = "scheduled" | "cancelled";
export type FileKind = "note" | "recording";
export type LatePolicy = "accept" | "block";
export type SubmissionStatus = "checking" | "submitted" | "rejected";
export type CheckStatus = "pending" | "ok" | "rejected";
export type GradeStatus = "draft" | "approved";

export interface Prefs {
  gradeMail?: boolean;
  remind?: "0" | "15" | "60";
  daily?: boolean;
}

export interface Profile {
  id: string;
  full_name: string;
  role: Role;
  status: UserStatus;
  time_zone: string;
  onboarded_at: string | null;
  prefs: Prefs;
  created_at: string;
}

export interface Contact {
  user_id: string;
  email: string;
  phone: string | null;
}

export interface StaffInvite {
  id: string;
  email: string;
  role: "instructor" | "grader";
  invited_by: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

export interface Domain {
  id: string;
  name: string;
}

export interface Course {
  id: string;
  domain_id: string;
  name: string;
  description: string;
  instructor_id: string;
  starts_on: string; // yyyy-mm-dd
  ends_on: string;
  seats: number;
  status: CourseStatus;
  schedule_text: string;
  /** The Zoom link itself is in course_zoom, which students can't read. */
  has_zoom: boolean;
  meet_days: number[]; // 1 = Monday ... 7 = Sunday
  meet_time: string | null; // "21:30" or "21:30:00", India time
  meet_duration_min: number;
  closed_at: string | null;
  files_expire_on: string | null;
  created_at: string;
}

export interface CourseGrader {
  course_id: string;
  grader_id: string;
}

export interface Enrollment {
  id: string;
  course_id: string;
  student_id: string;
  status: EnrollmentStatus;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

export interface Session {
  id: string;
  course_id: string;
  starts_at: string; // UTC ISO
  duration_min: number;
  topic: string;
  status: SessionStatus;
  from_schedule: boolean;
  planned_at: string | null; // the weekly-schedule slot it came from; kept when the class is moved
  note: string | null;
  created_at: string;
  updated_at: string;
  attendance_synced_at: string | null;
  zoom_instance: string | null;
  zoom_unmatched: { name: string; email: string | null; minutes: number }[];
}

export type AttendanceStatus = "present" | "absent";
export interface Attendance {
  session_id: string;
  student_id: string;
  status: AttendanceStatus | null;
  minutes: number;
  first_join: string | null;
  clicked_at: string | null;
  source: "click" | "zoom" | "manual";
  updated_at: string;
}

export interface CourseFile {
  id: string;
  course_id: string;
  kind: FileKind;
  title: string;
  storage_path: string | null;
  url: string | null;
  size_bytes: number | null;
  uploaded_by: string;
  created_at: string;
  /** Relative folder inside the course content ("Week 1/Slides"); "" for the top level. */
  folder: string;
}

/** A file a student keeps for themselves in a course. Only they can read it. */
export interface StudentNote {
  id: string;
  course_id: string;
  student_id: string;
  title: string;
  storage_path: string;
  size_bytes: number;
  created_at: string;
}

export interface Announcement {
  id: string;
  course_id: string;
  title: string;
  body: string;
  author_id: string | null;
  created_at: string;
  emailed_at: string | null;
}

export interface Assignment {
  id: string;
  course_id: string;
  title: string;
  instructions: string;
  due_at: string;
  points: number;
  allowed_types: string[]; // empty means any
  max_upload_mb?: number | null; // null: the portal default (app_settings)
  /** files: students upload files. github: they hand in a repository link. */
  submit_via: "files" | "github";
  late_policy: LatePolicy;
  published_at: string | null;
  created_at: string;
}

export interface RubricCriterion {
  id: string;
  assignment_id: string;
  label: string;
  max_points: number;
  position: number;
}

export interface AssignmentGrader {
  assignment_id: string;
  grader_id: string;
}

export interface Submission {
  id: string;
  assignment_id: string;
  student_id: string;
  current_version: number;
  submitted_at: string | null;
  is_late: boolean;
  status: SubmissionStatus;
  /** GitHub assignments: the repository link. */
  repo_url?: string | null;
}

export interface SubmissionFile {
  id: string;
  submission_id: string;
  version: number;
  storage_path: string;
  file_name: string;
  file_type: string;
  size_bytes: number;
  check_status: CheckStatus;
  check_note: string | null;
  zip_listing: { name: string; size: number }[] | null;
  deleted_at: string | null;
  created_at: string;
}

export interface Grade {
  id: string;
  submission_id: string;
  score: number;
  criterion_scores: Record<string, number> | null; // criterion id -> points
  feedback: string;
  graded_by: string | null;
  graded_at: string;
  status: GradeStatus;
  approved_by: string | null;
  approved_at: string | null;
}

export interface GradingHold {
  submission_id: string;
  grader_id: string;
  held_at: string;
}

export interface EmailOutbox {
  id: string;
  to_user_id: string | null;
  to_email: string | null;
  template: string;
  data: Record<string, unknown>;
  dedupe_key: string;
  status: "queued" | "sent" | "failed";
  created_at: string;
  sent_at: string | null;
  error: string | null;
}

export interface AuditLog {
  id: string;
  actor_id: string | null;
  action: string; // e.g. "grades.approve"
  kind: "grades" | "roles" | "enrollments" | "courses";
  summary: string;
  detail: string;
  at: string;
}

export interface AppSettings {
  id: 1;
  retention_days: number;
  max_upload_mb: number;
  require_approval: boolean;
  attendance_min_pct: number;
  join_open_min: number;
}

export interface CourseZoom {
  course_id: string;
  url: string;
}

export type SeenSection = "assignments" | "files" | "announcements" | "grades" | "sessions";
export interface SectionSeen {
  user_id: string;
  course_id: string;
  section: SeenSection;
  seen_at: string;
}

export interface Tables {
  profiles: Profile;
  staff_invites: StaffInvite;
  domains: Domain;
  courses: Course;
  course_graders: CourseGrader;
  enrollments: Enrollment;
  sessions: Session;
  course_files: CourseFile;
  student_notes: StudentNote;
  announcements: Announcement;
  assignments: Assignment;
  rubric_criteria: RubricCriterion;
  assignment_graders: AssignmentGrader;
  submissions: Submission;
  submission_files: SubmissionFile;
  grades: Grade;
  grading_holds: GradingHold;
  audit_log: AuditLog;
  app_settings: AppSettings;
  section_seen: SectionSeen;
  attendance: Attendance;
  course_zoom: CourseZoom;
}
export type TableName = keyof Tables;

/** Equality (or `in` when an array is given) on each listed column. */
export type Where<R> = { [K in keyof R]?: R[K] | R[K][] };

/** A file a student or instructor is about to upload. */
export interface UploadIntent {
  name: string;
  size: number;
  type: string;
}
