"use client";
// Student submission upload: stage files, check type and size in the browser,
// then upload each one straight to Storage on a signed link and ask the server
// to check the bytes. The server's checks are the ones that count.

import { useState } from "react";
import { useRouter } from "next/navigation";
import * as A from "@/lib/actions";
import { Confirm, toast, useAct } from "@/components/client";
import { Ext, I } from "@/components/ui";
import { fmtSize } from "@/lib/format";

const PROGRAMS = ["exe", "msi", "bat", "cmd", "com", "scr", "dll", "app", "dmg", "pkg", "apk", "jar", "vbs", "ps1"];
type Staged = { file: File; ext: string; err: string };

export function UploadBox({ assignmentId, types, maxMb, late, replacing, onCancel }: {
  assignmentId: string; types: string[]; maxMb: number; late: boolean; replacing: boolean; onCancel?: string;
}) {
  const [staged, setStaged] = useState<Staged[]>([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const { act } = useAct();
  const label = types.length ? types.map((t) => "." + t).join(", ") : "Any file type";

  const stage = (list: FileList | null) => {
    if (!list) return;
    const add = [...list].map((file) => {
      const ext = (file.name.split(".").pop() ?? "").toLowerCase();
      const err = PROGRAMS.includes(ext) ? "Programs can’t be uploaded" : types.length && !types.includes(ext) ? `This assignment takes ${label} files` : file.size > maxMb * 1_048_576 ? `Over ${maxMb} MB` : file.size === 0 ? "This file is empty" : "";
      return { file, ext, err };
    });
    setStaged((s) => [...s.filter((x) => !add.some((a) => a.file.name === x.file.name)), ...add]);
  };

  const submit = async () => {
    setBusy(true);
    try {
      const intents = staged.map(({ file }) => ({ name: file.name, size: file.size, type: file.type || "application/octet-stream" }));
      const b = await A.beginUpload(assignmentId, intents);
      if (!b.ok) return toast(b.error, "exclamationmark_circle");
      const { submissionId, version, uploads } = b.data as { submissionId: string; version: number; uploads: { id: string; name: string; url: string }[] };
      const sizes: Record<string, number> = {};
      for (const u of uploads) {
        const f = staged.find((s) => s.file.name === u.name)!.file;
        sizes[u.id] = f.size;
        const put = await fetch(u.url, { method: "PUT", body: f, headers: { "content-type": f.type || "application/octet-stream", "x-upsert": "false" } }).catch(() => null);
        if (!put?.ok) return toast(`${f.name} didn’t upload. Check your connection and try again.`, "exclamationmark_circle");
      }
      const r = await act(() => A.finishUpload(submissionId, version, sizes));
      if (r.ok) {
        setStaged([]);
        if (onCancel) router.replace(onCancel, { scroll: false });
      }
    } finally {
      setBusy(false);
    }
  };

  const bad = staged.some((s) => s.err);
  return (
    <>
      <label className={`drop${over ? " over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); stage(e.dataTransfer.files); }}>
        <I n="arrow_up_doc" />
        <b>Drop files here</b> or choose files
        <div style={{ fontSize: 13, marginTop: 4 }}>{label} · up to {maxMb} MB each</div>
        <input type="file" multiple className="vh" accept={types.length ? types.map((t) => "." + t).join(",") : undefined} onChange={(e) => { stage(e.target.files); e.target.value = ""; }} />
      </label>
      {staged.length > 0 && (
        <div className="list mt2">
          {staged.map((s) => (
            <div className="file" key={s.file.name}>
              <Ext k={s.ext || "file"} cls={s.err ? "no" : "ok"} />
              <div className="tx" style={{ flex: 1 }}>
                <div className="t1" style={{ fontWeight: 500 }}>{s.file.name}</div>
                {s.err ? <div className="err"><I n="exclamationmark_circle" /> {s.err}</div> : <div className="t2" style={{ fontSize: 13, color: "var(--ink2)" }}>{fmtSize(s.file.size)}</div>}
              </div>
              <button type="button" className="btn d sm" disabled={busy} onClick={() => setStaged(staged.filter((x) => x !== s))}>Remove</button>
            </div>
          ))}
        </div>
      )}
      <div className="actions right mt2">
        {late && <span className="note" style={{ margin: "0 auto 0 0" }}>Past due. This will be marked late.</span>}
        {replacing && onCancel && <button type="button" className="btn t" onClick={() => router.replace(onCancel, { scroll: false })}>Cancel</button>}
        <button type="button" className="btn p" disabled={busy || !staged.length || bad} onClick={submit}>
          {busy ? <span className="spin" /> : late ? "Submit late" : replacing ? "Replace submission" : "Submit"}
        </button>
      </div>
    </>
  );
}

/** "Delete submission": only shown before the due date and before grading; the database checks both again. */
export function DeleteSubmission({ assignmentId }: { assignmentId: string }) {
  const [ask, setAsk] = useState(false);
  const { act, pending } = useAct();
  return (
    <>
      <button type="button" className="btn d" disabled={pending} onClick={() => setAsk(true)}>{pending ? <span className="spin" /> : "Delete"}</button>
      {ask && <Confirm title="Delete your submission?" msg="Your files are removed and the assignment shows as not submitted. You can submit again until the due date." ok="Delete"
        onClose={() => setAsk(false)} onOk={() => { setAsk(false); act(() => A.withdrawSubmission(assignmentId)); }} />}
    </>
  );
}

/** A GitHub assignment: paste the repository link. Students keep pushing to it after handing it in. */
export function LinkBox({ assignmentId, current, late, onCancel }: { assignmentId: string; current?: string | null; late: boolean; onCancel?: string }) {
  const [url, setUrl] = useState(current ?? "");
  const [err, setErr] = useState("");
  const router = useRouter();
  const { act, pending } = useAct();
  const submit = async () => {
    setErr("");
    const f = new FormData();
    f.set("url", url);
    const r = await act(() => A.submitLink(assignmentId, f));
    if (!r.ok) setErr(r.error);
    else if (onCancel) router.replace(onCancel, { scroll: false });
  };
  return (
    <div className="card pad form">
      <label className="fl"><span>Your GitHub repository</span>
        <input className={`inp${err ? " bad" : ""}`} name="url" type="url" inputMode="url" value={url} placeholder="https://github.com/you/project" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
        {err && <div className="err">{err}</div>}
        <small>Make it public, or add your instructor as a collaborator so they can see it. Keep pushing after you hand it in; your grader looks at the repository after the due date.</small>
      </label>
      <div className="actions right">
        {late && <span className="note" style={{ margin: "0 auto 0 0" }}>Past due. This will be marked late.</span>}
        {onCancel && <button type="button" className="btn t" onClick={() => router.replace(onCancel, { scroll: false })}>Cancel</button>}
        <button type="button" className="btn p" disabled={pending || !url.trim()} onClick={submit}>{pending ? <span className="spin" /> : current ? "Save link" : late ? "Hand in late" : "Hand in"}</button>
      </div>
    </div>
  );
}
