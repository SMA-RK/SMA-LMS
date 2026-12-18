// Ports of the prototype's helpers in core.js: ROW, LIST, PILL, BTN, EMPTY, HD,
// SEG, AV, EXT. Same markup and class names, so styles.css applies unchanged.

import Link from "next/link";
import type { ReactNode } from "react";
import { initials, tagColor } from "@/lib/format";
import { LinkBusy } from "@/components/LinkBusy";

export const I = ({ n, style }: { n: string; style?: React.CSSProperties }) => (
  <i className="f7-icons" aria-hidden="true" style={style}>{n}</i>
);

export const Av = ({ n, size = 30 }: { n: string; size?: number }) => (
  <span className="av" style={{ background: tagColor(n), width: size, height: size, fontSize: Math.round(size * 0.4) }}>{initials(n)}</span>
);

/** A score shown as a grade: "9 / 10" in a pill tinted by percentage; drafts are outlined. */
export function GradeBadge({ score, points, draft, big }: { score: number; points: number; draft?: boolean; big?: boolean }) {
  const pct = points > 0 ? score / points : 0;
  const band = draft ? "draft" : pct >= 0.8 ? "hi" : pct >= 0.6 ? "mid" : "lo";
  return (
    <span className={`gb ${band}${big ? " big" : ""}`} title={`${draft ? "Draft grade" : "Grade"}: ${score} out of ${points} (${Math.round(pct * 100)}%)`}>
      <b>{score}</b><span>/ {points}</span>
    </span>
  );
}

export const Pill = ({ children, c = "" }: { children: ReactNode; c?: "" | "o" | "g" | "r" }) => <span className={`pill ${c}`}>{children}</span>;

export const Ext = ({ k, cls = "ok" }: { k: string; cls?: "ok" | "no" }) => <span className={`ext ${cls}`}>{k}</span>;

/** Link styled as a button. Use <button className="btn …"> for actions. */
export const BtnLink = ({ href, children, cls = "p", icon, target }: { href: string; children: ReactNode; cls?: string; icon?: string; target?: string }) => (
  <Link href={href} className={`btn ${cls}`} target={target} rel={target ? "noopener" : undefined}>
    {icon && <I n={icon} />}
    {children}
  </Link>
);

/** A file the viewer can download: a plain link (the route redirects to a short-lived signed URL). */
export function FileRow({ name, meta, href }: { name: string; meta?: ReactNode; href: string }) {
  return (
    <a className="row ic" href={href} download>
      <span className="ico o"><I n="doc" /></span>
      <span className="tx"><span className="t1" style={{ display: "block" }}>{name}</span>{meta ? <span className="t2" style={{ display: "block" }}>{meta}</span> : null}</span>
      <span className="rt" style={{ color: "var(--acc-ink)", fontWeight: 500, gap: 6 }}><I n="arrow_down_circle" /> Download</span>
    </a>
  );
}

export function Row({ t, s, ic, ict = "", rt, href, onClick, button, chev, dim, av, className = "" }: {
  t: ReactNode; s?: ReactNode; ic?: string; ict?: "" | "o" | "g" | "r"; rt?: ReactNode; href?: string; onClick?: () => void; button?: boolean; chev?: boolean; dim?: boolean; av?: string; className?: string;
}) {
  const showChev = chev ?? !!(href || onClick || button);
  const inner = (
    <>
      {av ? <Av n={av} size={32} /> : ic ? <span className={`ico ${ict}`}><I n={ic} /></span> : null}
      <span className="tx">
        <span className="t1" style={{ display: "block" }}>{t}</span>
        {s ? <span className="t2" style={{ display: "block" }}>{s}</span> : null}
      </span>
      <span className="rt">
        {rt}
        {showChev && <i className="f7-icons chev">chevron_right</i>}
      </span>
    </>
  );
  const cls = `row${ic || av ? " ic" : ""}${dim ? " dim" : ""} ${className}`;
  if (href) return <Link href={href} className={cls}>{inner}</Link>;
  if (onClick || button) return <button type="button" className={cls} onClick={onClick}>{inner}</button>;
  return <div className={cls}>{inner}</div>;
}

export const List = ({ children }: { children: ReactNode }) => <div className="list">{children}</div>;


export const Empty = ({ ic, t, s, children }: { ic: string; t: ReactNode; s?: ReactNode; children?: ReactNode }) => (
  <div className="card empty">
    <I n={ic} />
    <b>{t}</b>
    <div>{s}</div>
    {children ? <div className="mt2">{children}</div> : null}
  </div>
);

/** Segmented filter. Each option is a link that sets ?{name}=value, so it renders on the server and survives a refresh. */
export function Seg({ name, opts, cur, base, extra = {} }: { name: string; opts: [string, string][]; cur: string; base: string; extra?: Record<string, string> }) {
  return (
    <div className="seg" role="group">
      {opts.map(([v, l]) => {
        const q = new URLSearchParams({ ...extra, [name]: v });
        return (
          <Link key={v} href={`${base}?${q}`} aria-pressed={v === cur} replace scroll={false}>{l}</Link>
        );
      })}
    </div>
  );
}

export const SecH = ({ t, children }: { t: ReactNode; children?: ReactNode }) => (
  <div className="sec-h"><h2>{t}</h2>{children}</div>
);

export const Banner = ({ children, n, icon = "info_circle" }: { children: ReactNode; n?: boolean; icon?: string }) => (
  <div className={`banner${n ? " n" : ""}`}><I n={icon} /><span>{children}</span></div>
);

/** A labelled form field with a slot for its error (filled by SheetForm). */
export const Fl = ({ label, name, hint, children, opt }: { label: ReactNode; name?: string; hint?: ReactNode; children: ReactNode; opt?: boolean }) => (
  <label className="fl">
    <span>{label}{opt && <span style={{ fontWeight: 400 }}> (optional)</span>}</span>
    {children}
    {name && <div className="err" data-err={name} />}
    {hint && <small>{hint}</small>}
  </label>
);

/**
 * An overview tile: what a section holds at a glance, and a way in. The whole
 * tile is the link, so it is raised; the icon is a bare outline.
 */
/**
 * A way into a section. Reads top to bottom as: what it is (t), the one fact worth knowing (v, in words,
 * not a bare number), and quiet context (s). The chevron, on the title line like a list row's, says it opens.
 */
/** A summary card that links somewhere. `open` marks a card whose own list is showing below (the arrow points down). */
export function Tile({ href, t, v, s, ic, badge, tone = "", open, scroll }: { href: string; t: ReactNode; v?: ReactNode; s?: ReactNode; ic?: string; badge?: number; tone?: "" | "o" | "r"; open?: boolean; scroll?: boolean }) {
  return (
    <Link href={href} scroll={scroll} aria-expanded={open} className={`tile${tone ? " " + tone : ""}${open ? " open" : ""}`}>
      <span className="tl-h">
        {ic && <i className="f7-icons lead" aria-hidden="true">{ic}</i>}
        <span className="tl-t">{t}</span>
        {badge ? <span className="nb" aria-label={`${badge} new`}>{badge > 99 ? "99+" : badge}</span> : null}
        <i className="f7-icons go" aria-hidden="true">chevron_right</i>
      </span>
      {v != null && <span className="tl-v">{v}</span>}
      {s ? <span className="tl-s">{s}</span> : null}
      <LinkBusy />
    </Link>
  );
}

export const Tiles = ({ children, cols }: { children: ReactNode; cols?: 2 | 3 | 4 }) => <div className={`tiles${cols ? " c" + cols : ""}`}>{children}</div>;
