# SMALearn Temporary Domain Test Guide

<div class="meta">SMATech · Version 1.0 · 15 December 2026</div>

## 1. What this sets up

SMALearn runs at `https://<temp-domain>` with real Google sign-in and real email, on free plans, so that several people can test it together. It keeps using the current Supabase project. The move to the original domain is covered by the companion document, *SMALearn Original Domain Checklist*.

| Placeholder | Meaning |
|---|---|
| `<temp-domain>` | The exact address testers will open, for example `example.com` or `learn.example.com` |
| `<ref>` | The current Supabase project's reference id (the first part of its Project URL) |

Follow the steps in order. Steps 1 to 6 take about an hour, plus the time DNS needs.

## 2. Step 1: Before deploying

1. **Database update.** In Supabase **SQL Editor**, paste all of `supabase/migrations/0010_manage_assignments.sql` and click **Run**. Without it, deleting an assignment fails and editing a graded one can disconnect its scores.
2. **Zoom secret (flagged).** The current Zoom keys are used during this test only. Regenerate the Client Secret as soon as the test ends; it is the flag at the top of the checklist.
3. **Secrets stay in two places only:** `.env.local` on the developer's computer, and Vercel. Never in `.env.example`, the repository or chat.

## 3. Step 2: Vercel

1. Sign in at vercel.com with the GitHub account that owns the repository. Choose **Hobby** (free).
2. **Add New → Project**, import `SMA-LMS`. Framework **Next.js**; leave the build settings alone.
3. Before clicking Deploy, open **Environment Variables** and add these for **Production**:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Same as in `.env.local` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Same as in `.env.local` |
| `SUPABASE_SERVICE_ROLE_KEY` | Same as in `.env.local`. Mark as Sensitive |
| `NEXT_PUBLIC_SITE_URL` | `https://<temp-domain>`, with no slash at the end |
| `RESEND_API_KEY` | The key from Step 5 (add it then). Mark as Sensitive |
| `EMAIL_FROM` | `SMALearn <noreply@<temp-domain>>` |
| `CRON_SECRET` | A new random value, from `openssl rand -hex 32`. Mark as Sensitive |
| `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` | Same as in `.env.local`. Mark as Sensitive. Optional; replaced after the test |

4. Do not add `SMELEARN_DATA`.
5. Click **Deploy** and wait for **Ready**.

Any later change to a variable takes effect only after **Deployments → Redeploy**.

**Plan notes.** Vercel Hobby is for personal, non-commercial use, so treat it as a short test and move to Pro before real students use the portal. Hobby runs scheduled jobs once a day, so Zoom attendance syncs overnight; instructors can press **Sync from Zoom** at any time. If the repository becomes private, Hobby deploys only commits made by the Vercel account's owner.

## 4. Step 3: Connect the temporary domain

1. In the Vercel project's main menu (not inside Settings), open **Domains → Add Existing**, enter `<temp-domain>` and choose **Production**.
2. Vercel shows a DNS record. In Cloudflare, open the domain → **DNS → Records → Add record**, and enter exactly the type, name and value Vercel shows. Click the orange cloud so that it turns grey (**DNS only**). If an old record has the same name, edit or remove it. Keep Cloudflare's nameservers.
3. Wait for **Valid Configuration**, then open `https://<temp-domain>`. The sign-in page should load over HTTPS.
4. If both the bare domain and `www` are added, make one redirect to the other, and use the final one as `<temp-domain>` everywhere.

## 5. Step 4: Sign-in

**Supabase → Authentication → URL Configuration**

1. **Site URL:** `https://<temp-domain>`
2. **Redirect URLs:** add `https://<temp-domain>/auth/callback`. Keep `http://localhost:3100/auth/callback` so local development still works.

**Google Cloud → Google Auth Platform**

1. **Clients → the existing client:** the redirect URI stays `https://<ref>.supabase.co/auth/v1/callback`. Google returns to Supabase, not to the portal, so it does not change with the domain. Add `https://<temp-domain>` to **Authorized JavaScript origins**.
2. **Audience:** click **Publish app** so that any Google account can sign in. SMALearn asks only for name and email, so no Google security review is expected. Alternatively, stay in Testing and add every tester as a test user.

**Check:** in a private window, open `https://<temp-domain>`, sign in with Google, and confirm the browser returns to the same address, not localhost.

## 6. Step 5: Email

Until a domain is verified, Resend delivers only to the Resend account owner's own address. This step is what makes invitations reach other people.

1. Resend → **Domains → Add domain** → `<temp-domain>`.
2. Add every DNS record Resend shows (SPF, MX and DKIM) in Cloudflare, with any cloud icon set to grey (**DNS only**), then click **Verify** and wait for **Verified**. Leave existing MX records on the main domain as they are.
3. Optional, helps avoid spam folders: a TXT record named `_dmarc` with `v=DMARC1; p=none`.
4. **API Keys → Create:** name `smelearn-temp`, permission **Sending access**. Add it in Vercel as `RESEND_API_KEY`.
5. Confirm `EMAIL_FROM` uses `<temp-domain>`, then **Redeploy**.

**Check:** sign in as admin and open **Settings**. The Email row says "Sending through Resend". The free plan allows 100 emails a day, which is enough for this test.

Send invitations only from `https://<temp-domain>` during testing. The copy on localhost shares the same database but puts localhost links in its emails.

## 7. Step 6: Scheduled jobs

Vercel → **Settings → Cron Jobs**: two jobs are listed, `/api/cron/daily` and `/api/cron/attendance`. Press **Run** on each, and confirm a 200 response in **Logs**. A 401 means `CRON_SECRET` is missing or the project was not redeployed after adding it.

## 8. Test accounts

Each tester needs a separate, real Google account. Addresses such as `name+test@gmail.com` do not work, because Google treats them as the same account. Use a different browser profile or device for each person, so that sign-ins do not mix.

| Account | Role | How they join |
|---|---|---|
| A1 | Admin | Already exists |
| I1, I2 | Instructor | Invited by the admin |
| G1, G2 | Grader | Invited by the admin, then added to a course by its instructor |
| S1, S2, S3 | Student | Sign in by themselves and request a seat |

## 9. Test plan

Mark each line Pass or Fail, with a note for failures.

### 9.1 Invitations and sign-in

| # | Do this | Expect | Result |
|---|---|---|---|
| 1 | A1 invites I1, I2, G1 and G2 from **People** | Each receives an email from `noreply@<temp-domain>`, in the inbox, with a link to `<temp-domain>` | |
| 2 | I1 opens the link and signs in with the invited address | Lands in the instructor view | |
| 3 | Open I2's link but sign in with a different Google account | Refused | |
| 4 | Open I1's used link again in a private window | The link no longer works | |
| 5 | A1 cancels an unused invite, then its link is opened | The link no longer works | |
| 6 | S1, S2 and S3 sign in without an invite | Each becomes a student | |

### 9.2 Courses and enrollment

| # | Do this | Expect | Result |
|---|---|---|---|
| 7 | I1 creates a course with **2 seats** and a weekly schedule; I2 creates another | Classes appear on the right days, in IST | |
| 8 | S1, S2 and S3 request a seat in I1's course | I1 sees three requests | |
| 9 | I1 approves S1 and S2 | Both receive an approval email; the course is full and S3 cannot be approved | |
| 10 | I2 looks for I1's course, students and grades | I2 cannot see them | |
| 11 | I1 adds G1 to the course and posts an announcement | G1 sees the course; students see the announcement in the portal (announcements are not emailed) | |

### 9.3 Assignments and grading

| # | Do this | Expect | Result |
|---|---|---|---|
| 12 | I1 publishes an assignment with a rubric and G1 as grader | S1 and S2 receive an email; the button opens the assignment | |
| 13 | S1 submits a notebook; S2 tries an `.exe` file | S1 is accepted; S2 is refused | |
| 14 | S2 tries to open the link of S1's submission | Not allowed | |
| 15 | I1 and G1 open S1's submission at the same time | The second person is told who is grading | |
| 16 | G1 saves a grade | S1 sees nothing yet | |
| 17 | I1 approves the grade | S1 receives an email and sees the score and feedback | |
| 18 | I1 edits the assignment's due date | Students see the new date; the rubric is locked | |
| 19 | I1 deletes a spare assignment that has a submission | DELETE must be typed; it disappears for students | |

### 9.4 Classes and attendance

| # | Do this | Expect | Result |
|---|---|---|---|
| 20 | Add the course's Zoom link and a class starting in 20 minutes | Join is locked, then opens 10 minutes before the start | |
| 21 | I1 starts the class; S1 joins signed in to Zoom with the portal email | Zoom opens for both | |
| 22 | 30 minutes after the end, I1 presses **Sync from Zoom** (paid Zoom plan needed) | S1 is present; S2 is absent | |
| 23 | I1 marks S2 present, then syncs again | The manual mark stays | |
| 24 | Reschedule one class and cancel another | Students see both changes | |

### 9.5 Administration

| # | Do this | Expect | Result |
|---|---|---|---|
| 25 | A1 checks Attendance, Reports (Excel export) and Activity log | Figures match what the testers did | |
| 26 | A1 deactivates S3 | S3 can no longer use the portal | |
| 27 | Repeat 6, 13 and 17 on a phone | Pages fit and work | |

## 10. If something goes wrong

| Symptom | Fix |
|---|---|
| Deployment fails and mentions cron jobs | A job in `vercel.json` runs more than once a day. Keep both daily on Hobby |
| Sign-in returns to localhost | Step 4: Site URL and Redirect URL in Supabase |
| `redirect_uri_mismatch` from Google | Restore the Supabase callback in the Google client |
| Only some people can sign in | Publish the Google app, or add them as test users |
| Email links open localhost | `NEXT_PUBLIC_SITE_URL` in Vercel, then redeploy; invite again from `<temp-domain>` |
| Invite saved but no email | Resend domain not verified, or `EMAIL_FROM` on another domain. Copy the invite link meanwhile |
| "Demo data" bar appears | Supabase variables missing, or `SMELEARN_DATA` is set |
