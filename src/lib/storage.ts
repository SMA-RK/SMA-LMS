import "server-only";
// Private buckets: submissions, course-files, exports. The browser uploads
// straight to Storage on a signed link; downloads are signed links that last
// 60 seconds. In mock mode the bytes live in memory behind /api/mock-storage.

import { isMock } from "./data";

export type Bucket = "submissions" | "course-files" | "notes" | "exports";

const g = globalThis as unknown as { __smelearnPendingUploads?: Set<string> };
const pending = () => (g.__smelearnPendingUploads ??= new Set());
const mockUrl = (bucket: Bucket, path: string, extra = "") => `/api/mock-storage?bucket=${bucket}&path=${encodeURIComponent(path)}${extra}`;

/** A URL the browser can PUT the file's bytes to. */
export async function signedUploadUrl(bucket: Bucket, path: string): Promise<string> {
  if (isMock()) {
    pending().add(bucket + ":" + path);
    return mockUrl(bucket, path);
  }
  const sb = await userClient();
  const { data, error } = await sb.storage.from(bucket).createSignedUploadUrl(path);
  if (error) throw error;
  return data.signedUrl;
}

export function mockTakeUpload(bucket: string, path: string) {
  return pending().delete(bucket + ":" + path);
}

export async function readObject(bucket: Bucket, path: string): Promise<Uint8Array | null> {
  if (isMock()) {
    const { mockBlobs } = await import("./data/mock");
    const v = mockBlobs()[path];
    return v == null ? null : typeof v === "string" ? new Uint8Array(Buffer.from(v, "utf8")) : new Uint8Array(v);
  }
  const sb = await userClient();
  const { data, error } = await sb.storage.from(bucket).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

export async function removeObjects(bucket: Bucket, paths: string[]) {
  if (!paths.length) return;
  if (isMock()) {
    const { mockBlobs } = await import("./data/mock");
    for (const p of paths) delete mockBlobs()[p];
    return;
  }
  const sb = await userClient();
  await sb.storage.from(bucket).remove(paths);
}

/** A short-lived link to one file. Only call after a row read (RLS) said yes. */
export async function signedDownloadUrl(bucket: Bucket, path: string, fileName: string, inline = false): Promise<string> {
  fileName = fileName.split("/").pop() || fileName; // a file handed in inside a folder downloads under its own name
  if (isMock()) return mockUrl(bucket, path, `&name=${encodeURIComponent(fileName)}${inline ? "&inline=1" : ""}`);
  const sb = await userClient();
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 60, inline ? undefined : { download: fileName });
  if (error) throw error;
  return data.signedUrl;
}

async function userClient() {
  const { createClient } = await import("./supabase/server");
  return createClient();
}

/**
 * Server only: store a generated file in the private exports bucket (overwriting
 * the last one at that path) and return a 60-second link to it. Exports have no
 * user policies, so this uses the service role; call it only for data the
 * caller was already allowed to read.
 */
export async function saveExport(path: string, bytes: Uint8Array, fileName: string): Promise<string> {
  if (isMock()) {
    const { mockBlobs } = await import("./data/mock");
    mockBlobs()[path] = Buffer.from(bytes);
    return mockUrl("exports", path, `&name=${encodeURIComponent(fileName)}`);
  }
  const { createAdminClient } = await import("./supabase/admin");
  const admin = createAdminClient().storage.from("exports");
  const up = await admin.upload(path, bytes, { upsert: true, contentType: "application/zip" });
  if (up.error) throw up.error;
  const { data, error } = await admin.createSignedUrl(path, 60, { download: fileName });
  if (error) throw error;
  return data.signedUrl;
}
