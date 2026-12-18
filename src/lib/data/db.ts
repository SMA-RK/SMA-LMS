// The one interface every screen query and Server Action talks to.
// Two implementations: mock/ (in-memory, used until Supabase env is set) and
// supabase.ts (per-request client; RLS and Postgres functions enforce rules).

import type { Contact, Tables, TableName, Where, UploadIntent, AuditLog, SeenSection } from "./types";

export class DbError extends Error {
  constructor(message: string, public field?: string) {
    super(message);
  }
}

export interface Rpcs {
  complete_onboarding: { args: { full_name: string; phone: string | null; time_zone: string }; result: void };
  update_profile: { args: { full_name?: string; time_zone?: string; prefs?: Tables["profiles"]["prefs"] }; result: void };
  request_enrollment: { args: { course_id: string }; result: void };
  withdraw_request: { args: { course_id: string }; result: void };
  decide_enrollment: { args: { enrollment_ids: string[]; approve: boolean }; result: number };
  remove_student: { args: { course_id: string; student_id: string }; result: void };
  upsert_course: { args: { id?: string; name: string; domain_id: string; starts_on: string; ends_on: string; seats: number; schedule_text: string; description: string; status: "draft" | "open" }; result: string };
  set_zoom_url: { args: { course_id: string; url: string }; result: void };
  close_course: { args: { course_id: string }; result: void };
  upsert_session: { args: { id?: string; course_id: string; starts_at: string; topic: string; duration_min?: number }; result: string };
  set_session_status: { args: { id: string; status: "scheduled" | "cancelled" }; result: void };
  set_course_schedule: { args: { course_id: string; days: number[]; time: string; duration_min: number; schedule_text: string }; result: number };
  cancel_sessions: { args: { course_id: string; from: string; to: string | null; cancel: boolean; note?: string | null }; result: number };
  add_course_file: { args: { course_id: string; kind: "note" | "recording"; title: string; url?: string | null; storage_path?: string | null; size_bytes?: number | null; folder?: string }; result: string };
  remove_course_file: { args: { id: string }; result: void };
  /** Removes a folder and everything under it; returns the stored files to delete. */
  remove_course_folder: { args: { course_id: string; folder: string }; result: string[] };
  add_student_note: { args: { course_id: string; title: string; storage_path: string; size_bytes: number }; result: string };
  /** Returns the stored file to delete. */
  remove_student_note: { args: { id: string }; result: string };
  submit_link: { args: { assignment_id: string; url: string }; result: void };
  post_announcement: { args: { course_id: string; title: string; body: string }; result: string };
  delete_announcement: { args: { id: string }; result: void };
  add_course_grader: { args: { course_id: string; email: string }; result: { name: string; invited: boolean } };
  remove_course_grader: { args: { course_id: string; grader_id: string }; result: void };
  upsert_assignment: {
    args: { id?: string; course_id: string; title: string; instructions: string; due_at: string; allowed_types: string[]; late_policy: "accept" | "block"; graders: string[]; rubric: { label: string; max_points: number }[]; publish: boolean; max_upload_mb?: number | null; submit_via?: "files" | "github" };
    result: string;
  };
  delete_assignment: { args: { id: string }; result: string[] };
  set_assignment_graders: { args: { assignment_id: string; graders: string[] }; result: void };
  begin_submission: { args: { assignment_id: string; files: UploadIntent[] }; result: { submission_id: string; version: number; files: { id: string; storage_path: string; name: string }[] } };
  withdraw_submission: { args: { assignment_id: string }; result: string[] };
  finish_submission: { args: { submission_id: string; version: number; checks: { file_id: string; ok: boolean; note: string | null; zip_listing: { name: string; size: number }[] | null }[] }; result: { ok: boolean } };
  claim_submission: { args: { submission_id: string }; result: { ok: boolean; held_by: string | null } };
  release_hold: { args: { submission_id: string }; result: void };
  save_grade: { args: { submission_id: string; criterion_scores: Record<string, number>; feedback: string }; result: void };
  approve_grades: { args: { submission_ids: string[] }; result: number };
  message_student: { args: { course_id: string; student_id: string; body: string }; result: void };
  create_invite: { args: { email: string; role: "instructor" | "grader"; token_hash: string }; result: string };
  resend_invite: { args: { invite_id: string; token_hash: string }; result: void };
  revoke_invite: { args: { invite_id: string }; result: void };
  set_role: { args: { user_id: string; role: "student" | "grader" | "instructor" | "admin" }; result: void };
  set_status: { args: { user_id: string; status: "active" | "deactivated" }; result: void };
  begin_delete_user: { args: { user_id: string }; result: { paths: string[]; note_paths: string[]; name: string } };
  join_session: { args: { session_id: string }; result: string };
  set_join_window: { args: { min: number }; result: void };
  set_attendance: { args: { session_id: string; student_id: string; status: "present" | "absent" }; result: void };
  set_attendance_threshold: { args: { pct: number }; result: void };
  attendance_roster: { args: { session_id: string }; result: { student_id: string; full_name: string; email: string }[] };
  apply_attendance: { args: { session_id: string; rows: { student_id: string; minutes: number; first_join: string | null }[]; unmatched: { name: string; email: string | null; minutes: number }[]; instance: string; class_min?: number }; result: number };
  mark_seen: { args: { course_id: string; sections: SeenSection[] }; result: void };
  update_settings: { args: { retention_days?: number; max_upload_mb?: number; require_approval?: boolean }; result: void };
  invite_lookup: { args: { token_hash: string }; result: { email: string; role: string; inviter: string; expires_at: string; state: "ok" | "used" | "expired" | "revoked" } | null };
  outbox_stuck_count: { args: Record<string, never>; result: number };
  /** Approved seats per course, for courses the caller can see (students can't read others' enrollments). */
  seat_counts: { args: { course_ids: string[] }; result: { course_id: string; taken: number }[] };
}
export type RpcName = keyof Rpcs;

export interface Db {
  readonly mode: "mock" | "supabase";
  readonly uid: string | null;
  select<T extends TableName>(table: T, where?: Where<Tables[T]>): Promise<Tables[T][]>;
  rpc<N extends RpcName>(name: N, args: Rpcs[N]["args"]): Promise<Rpcs[N]["result"]>;
  /** The signed-in user's own email and phone (private.contacts via my_contact()). */
  myContact(): Promise<Contact | null>;
  /** Admin only: emails of staff (never students). */
  staffContacts(): Promise<Contact[]>;
}

export type { AuditLog };
