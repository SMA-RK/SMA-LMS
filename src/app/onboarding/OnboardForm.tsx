"use client";
import { useEffect, useRef, useState } from "react";
import { completeOnboarding } from "@/lib/actions";
import { normTz, tzLabel } from "@/lib/format";
import { useAct } from "@/components/client";
import { Fl } from "@/components/ui";

export function OnboardForm({ name, email, phone, tz }: { name: string; email: string; phone: string; tz: string }) {
  // The device's own time zone (no permission needed). Every time in SMALearn follows it.
  const [zone, setZone] = useState(tz);
  const form = useRef<HTMLFormElement>(null);
  const { act, pending } = useAct();
  useEffect(() => { setZone(normTz(Intl.DateTimeFormat().resolvedOptions().timeZone || tz)); }, [tz]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const f = form.current!;
    f.querySelectorAll(".bad").forEach((x) => x.classList.remove("bad"));
    f.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
    const r = await act(() => completeOnboarding(new FormData(f)), { go: true });
    if (!r.ok && r.field) {
      f.querySelector(`[name=${r.field}]`)?.classList.add("bad");
      const el = f.querySelector(`[data-err=${r.field}]`);
      if (el) el.textContent = r.error;
    }
  };
  return (
    <form ref={form} className="form card pad" noValidate onSubmit={submit}>
      <Fl label="Full name" name="name"><input className="inp" name="name" defaultValue={name} autoComplete="name" /></Fl>
      <Fl label="Email"><input className="inp" readOnly value={email} /></Fl>
      <Fl label="Phone or WhatsApp" opt name="phone"><input className="inp" name="phone" inputMode="tel" placeholder="+1 555 014 2299" defaultValue={phone} /></Fl>
      <input type="hidden" name="tz" value={zone} />
      <small className="note" style={{ margin: 0 }}>Times are shown in {tzLabel(zone)} time, from this device.</small>
      <button className="btn p l w" type="submit" disabled={pending}>{pending ? <span className="spin" /> : "Continue"}</button>
    </form>
  );
}
