import type { ReactNode } from "react";
import { Mark } from "./Logo";

/** Sign-in and invite pages: the SMALearn lockup centred in its own panel (on top on a phone), the form beside it. */
export function AuthShell({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth-brand" aria-label="SMALearn">
        <div className="lockup"><Mark /><span>SMALearn</span></div>
        <small>© {new Date().getFullYear()} SMATech</small>
      </aside>
      <main className="auth-panel">
        {note && <div className="top-note">{note}</div>}
        <div className="form-box">{children}</div>
      </main>
    </div>
  );
}
