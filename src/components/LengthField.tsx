"use client";
// Class length: the usual lengths, or "Other" to type any number of minutes (5 to 300).

import { useState } from "react";

const COMMON = [45, 60, 75, 90, 120, 150, 180];
const label = (m: number) => (m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);

export function LengthField({ value, name = "duration" }: { value: number; name?: string }) {
  const [other, setOther] = useState(!COMMON.includes(value));
  return other ? (
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <input className="inp" type="number" name={name} min={5} max={300} step={1} defaultValue={value} inputMode="numeric" style={{ flex: 1 }} aria-label="Length in minutes" />
      <span style={{ color: "var(--ink2)", fontSize: 14 }}>min</span>
      <button type="button" className="btn t sm" onClick={() => setOther(false)}>List</button>
    </div>
  ) : (
    <select className="inp" name={name} defaultValue={String(COMMON.includes(value) ? value : 90)} onChange={(e) => { if (e.target.value === "other") setOther(true); }}>
      {COMMON.map((m) => <option key={m} value={m}>{label(m)}</option>)}
      <option value="other">Other (type minutes)…</option>
    </select>
  );
}
