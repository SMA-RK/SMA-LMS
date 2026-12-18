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
import { fromDrop, fromInput, type Picked } from "./course-client";

const PROGRAMS = ["exe", "msi", "bat", "cmd", "com", "scr", "dll", "app", "dmg", "pkg", "apk", "jar", "vbs", "ps1"];
type Staged = { file: File; name: string; ext: string; err: string }; // name keeps the folder: "src/model.py"
const MAX_FILES = 50;

export function UploadBox({ assignmentId, types, maxMb, late, replacing, onCancel }: {
  assignmentId: string; types: string[]; maxMb: number; late: boolean; replacing: boolean; onCancel?: string;
}) {
  const [staged, setStaged] = useState<Staged[]>([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const { act } = useAct();
  const label = types.length ? types.map((t) => "." + t).join(", ") : "Any file type";

  const stage = (picked: Picked[]) => {
    if (!picked.length) return;
    const add = picked.map(({ file, dir }) => {
      const name = dir ? `${dir}/${file.name}` : file.name;
      const ext = (file.name.split(".").pop() ?? "").toLowerCase();
      const err = PROGRAMS.includes(ext) ? "Programs can’t be uploaded" : types.length && !types.includes(ext) ? `This assignment takes ${label} files` : file.size > maxMb * 1_048_576 ? `Over ${maxMb} MB` : file.size === 0 ? "This file is empty" : "";
      return { file, name, ext, err };
    });
    // From a folder, quietly leave out files this assignment doesn't take (a README, a cache folder) and say how many.
    const keep = add.filter((x, i) => !(picked[i].dir && types.length && !types.includes(x.ext)));
    if (keep.length < add.length) toast(`Left out ${add.length - keep.length} ${add.length - keep.length === 1 ? "file" : "files"} from the folder that this assignment doesn’t take (${label}).`, "info_circle");
    setStaged((s) => [...s.filter((x) => !keep.some((a) => a.name === x.name)), ...keep]);
  };

  const submit = async () => {
    setBusy(true);
    try {
      const intents = staged.map(({ file, name }) => ({ name, size: file.size, type: file.type || "application/octet-stream" }));
      const b = await A.beginUpload(assignmentId, intents);
      if (!b.ok) return toast(b.error, "exclamationmark_circle");
      const { submissionId, version, uploads } = b.data as { submissionId: string; version: number; uploads: { id: string; name: string; url: string }[] };
      const sizes: Record<string, number> = {};
      for (const u of uploads) {
        const f = staged.find((s) => s.name === u.name)!.file;
        sizes[u.id] = f.size;
        const put = await fetch(u.url, { method: "PUT", body: f, headers: { "content-type": f.type || "application/octet-stream", "x-upsert": "false" } }).catch(() => null);
        if (!put?.ok) return toast(`${u.name} didn’t upload. Check your connection and try again.`, "exclamationmark_circle");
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

  const bad = staged.some((s) => s.err) || staged.length > MAX_FILES;
  return (
    <>
      <div className={`drop${over ? " over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={async (e) => { e.preventDefault(); setOver(false); stage(await fromDrop(e.dataTransfer)); }}>
        <I n="arrow_up_doc" />
        <b>Drop files or a folder here</b>
        <div style={{ fontSize: 13, marginTop: 4 }}>{label} · up to {maxMb} MB each · folders keep their structure</div>
        <div className="actions" style={{ justifyContent: "center", marginTop: 12 }}>
          <label className="btn s sm"><I n="doc" />Choose files
            <input type="file" multiple className="vh" accept={types.length ? types.map((t) => "." + t).join(",") : undefined} onChange={(e) => { stage(fromInput(e.target.files)); e.target.value = ""; }} />
          </label>
          <label className="btn s sm"><I n="folder" />Choose a folder
            <input type="file" multiple className="vh" {...{ webkitdirectory: "" }} onChange={(e) => { stage(fromInput(e.target.files)); e.target.value = ""; }} />
          </label>
        </div>
      </div>
      {staged.length > 0 && (
        <div className="list mt2">
          {staged.map((s) => (
            <div className="file" key={s.name}>
              <Ext k={s.ext || "file"} cls={s.err ? "no" : "ok"} />
              <div className="tx" style={{ flex: 1 }}>
                <div className="t1" style={{ fontWeight: 500 }}>{s.name}</div>
                {s.err ? <div className="err"><I n="exclamationmark_circle" /> {s.err}</div> : <div className="t2" style={{ fontSize: 13, color: "var(--ink2)" }}>{fmtSize(s.file.size)}</div>}
              </div>
              <button type="button" className="btn d sm" disabled={busy} onClick={() => setStaged(staged.filter((x) => x !== s))}>Remove</button>
            </div>
          ))}
        </div>
      )}
      {staged.length > MAX_FILES && <div className="err mt2"><I n="exclamationmark_circle" /> That’s {staged.length} files. Hand in up to {MAX_FILES}, or zip the folder first.</div>}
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
