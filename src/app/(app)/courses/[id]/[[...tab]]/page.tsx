import Link from "next/link";
import { Hd } from "@/components/PageHeader";
import { notFound, redirect } from "next/navigation";
import { courseBadges, courseFor, getViewer } from "@/lib/queries";
import { ActBtn, MarkSeen } from "@/components/client";
import { LinkBusy } from "@/components/LinkBusy";
import { Banner, Empty } from "@/components/ui";
import { TabLoading } from "@/components/PageLoading";
import { requestEnrollment, withdrawRequest } from "@/lib/actions";
import { fmtRange, courseWhen } from "@/lib/format";
import * as T from "@/components/views/course-tabs";

const STUDENT_TABS = [["home", "Home"], ["sessions", "Sessions"], ["assignments", "Assignments"], ["files", "Course content"], ["announcements", "Announcements"], ["grades", "Grades"]] as const;
const STAFF_TABS = [["home", "Home"], ["assignments", "Assignments"], ["sessions", "Sessions"], ["files", "Course content"], ["announcements", "Announcements"], ["grades", "Grades"], ["people", "People"]] as const;

export default async function CoursePage({ params, searchParams }: { params: Promise<{ id: string; tab?: string[] }>; searchParams: Promise<Record<string, string>> }) {
  const { id, tab: t } = await params;
  const sp = await searchParams;
  const v = (await getViewer())!;
  if (v.role === "grader") redirect(`/grade/${id}`);
  const cv = await courseFor(v, id);
  if (!cv) notFound();
  const { course: c, teaches, adminView, enrolled } = cv;
  const back = { href: "/courses", label: "Courses" };

  if (!teaches && !enrolled) {
    return (
      <div className="wrapc">
        <Hd back={back} t={c.name} s={`${courseWhen(c, v.time_zone)} · ${fmtRange(c.starts_on, c.ends_on)}`} eye={c.domain} />
        <Empty ic="lock" t={cv.enrollment?.status === "requested" ? "Waiting for approval" : "You’re not in this course"} s={cv.enrollment?.status === "requested" || c.status === "open" ? undefined : "Not taking new students"}>
          {cv.enrollment?.status === "requested" ? <ActBtn action={withdrawRequest.bind(null, c.id)} label="Withdraw request" cls="s" />
            : c.status === "open" ? <ActBtn action={requestEnrollment.bind(null, c.id)} label="Request to join" /> : null}
        </Empty>
      </div>
    );
  }

  const tabs = teaches ? STAFF_TABS : STUDENT_TABS;
  const tab = (t?.[0] ?? "home") as (typeof STAFF_TABS)[number][0];
  if (!tabs.some(([k]) => k === tab)) notFound();
  const ctx = { v, cv, sp };
  const badges = (await courseBadges(v, [c.id])).get(c.id)!;
  const count = (k: string) => (k in badges ? badges[k as keyof typeof badges] : 0);
  // Only when this tab shows a "new" count: marking it seen refreshes every count on the page and the sidebar.
  // With nothing new there is nothing to mark, and a refresh on every click made tab switches feel slow.
  const seenable = !teaches && ["assignments", "files", "announcements", "grades", "sessions"].includes(tab) && count(tab) > 0;
  const body = {
    home: () => <T.Home {...ctx} />,
    assignments: () => <T.Assignments {...ctx} />,
    sessions: () => <T.Sessions {...ctx} />,
    files: () => <T.Files {...ctx} />,
    announcements: () => <T.Announcements {...ctx} />,
    grades: () => <T.Grades {...ctx} />,
    people: () => <T.People {...ctx} />,
  }[tab]();

  return (
    <div className="wrapc">
      <Hd back={back} t={c.name} s={`${courseWhen(c, v.time_zone)} · ${fmtRange(c.starts_on, c.ends_on)}${c.status === "closed" ? " · closed" : ""}`} eye={c.domain} />
      <nav className="tabs" aria-label="Course">
        {tabs.map(([k, l]) => (
          <Link key={k} href={`/courses/${c.id}${k === "home" ? "" : "/" + k}`} aria-current={k === tab ? "page" : undefined}>
            {l}{count(k) > 0 && <span className="nb" aria-label={`${count(k)} new`}>{count(k) > 99 ? "99+" : count(k)}</span>}<LinkBusy />
          </Link>
        ))}
      </nav>
      {adminView && <Banner n>You’re viewing {c.instructor}’s course as an admin. Changes are recorded in the activity log.</Banner>}
      {c.status === "closed" && <Banner n icon="lock">This course is closed and read-only.{c.files_expire_on ? ` Uploaded files are deleted after ${c.files_expire_on}.` : ""}</Banner>}
      {seenable && <MarkSeen courseId={c.id} sections={[tab as "assignments" | "files" | "announcements" | "grades" | "sessions"]} />}
      <TabLoading />
      <div className="tabbody">{body}</div>
    </div>
  );
}
