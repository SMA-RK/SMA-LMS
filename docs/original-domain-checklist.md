# SMALearn Original Domain Checklist

<div class="meta">SMATech · Version 1.0 · 15 December 2026 · Updated as testing continues</div>

Everything that was set up for the temporary domain and must be repeated or changed when SMALearn moves to the original domain and the paid plans. No secret values are written here. Detailed click-by-click steps are in the *SMALearn Production Deployment Guide*, at the sections shown.

## Flag: do this as soon as end-to-end testing ends

| Item | Status |
|---|---|
| **Regenerate the Zoom Client Secret.** In marketplace.zoom.us: **Manage → the Server-to-Server app → App Credentials → Regenerate**. Then update `.env.local` and Vercel, and redeploy. Required before launch. | **OPEN** |

## 1. Decisions first

| # | Decision | Recommendation | Decided |
|---|---|---|---|
| 1 | Portal address `<app-host>` | A subdomain, such as `learn.<domain>` | |
| 2 | Database | A **new** Supabase Pro project, so test people, courses and grades stay behind. Upgrading the current project instead keeps its data and shortens section 3, but every test record must then be removed | |
| 3 | Owner of every account | One SMATech mailbox | |
| 4 | Repository | Private, owned by SMATech | |

## 2. Plans to upgrade

| # | Service | Testing | Original domain | Why | Done |
|---|---|---|---|---|---|
| 5 | Vercel | Hobby | Pro | Hobby is for non-commercial use and daily jobs only | |
| 6 | Supabase | Current project (check plan) | Pro | Daily backups; free projects pause after about a week without activity | |
| 7 | Resend | Free (100 emails a day) | Paid, if one day can pass 100 emails | One assignment for 40 students is 40 emails | |
| 8 | Zoom | As today | Pro or higher | Attendance reports need a paid plan | |

## 3. Settings to replicate or change

| # | Where | Setting | Temporary domain | Original domain | Guide | Done |
|---|---|---|---|---|---|---|
| 9 | Supabase | Database structure | Current project, migrations 0001 to 0012 | Run `setup-new-project.sql` once on the new project | 6.3 | |
| 10 | Supabase | Storage buckets | Exist | Created by the same script; confirm all three are private | 6.3 | |
| 11 | Supabase | Google provider | Test OAuth client | SMATech's OAuth client ID and secret | 8 | |
| 12 | Supabase | Email provider | As today | Off, after `npm run test:live` has passed | 11.3 | |
| 13 | Supabase | Site URL | `https://<temp-domain>` | `https://<app-host>` | 8 | |
| 14 | Supabase | Redirect URLs | Temporary domain and localhost | Only `https://<app-host>/auth/callback` | 8 | |
| 15 | Google | Project and consent screen | Developer's project | New SMATech project, with home page and privacy policy links (logo later) | 7 | |
| 16 | Google | OAuth redirect URI | `https://<ref>.supabase.co/auth/v1/callback` | `https://<prod-ref>.supabase.co/auth/v1/callback` | 7.4 | |
| 17 | Google | JavaScript origins | `https://<temp-domain>` | `https://<app-host>` | 7.4 | |
| 18 | Google | Publishing status | Published, or test users | In production | 7.5 | |
| 19 | Resend | Verified domain | `<temp-domain>` | `<app-host>` | 9.2 | |
| 20 | Vercel | Project and domain | Hobby project | SMATech team; attach `<app-host>` | 10 | |
| 21 | `vercel.json` | Attendance job | `30 19 * * *` (daily) | `15 * * * *` (hourly) | 4.6 | |
| 22 | DNS (Cloudflare) | Records | Vercel, Resend and DMARC on `<temp-domain>`, all **DNS only** (grey cloud) | The same kinds on `<domain>`, with the new values shown by each service. If Cloudflare manages it too, use **DNS only** again | 5.3 | |
| 23 | Zoom | Server-to-Server app | Testing app | SMATech's account; same scopes | 12 | |
| 24 | Portal | First administrator | Exists | Sign in once, then run `set-first-admin.sql` | 11.1 | |
| 25 | Portal | Policies in Settings | As set during testing | Enter again: attendance percentage, join window and the rest | 11.2 | |
| 26 | Portal | Staff, courses and Zoom links | Test records | Invite real staff; create real courses | 14.1 | |

## 4. Environment variables in Vercel

Enter all of them for Production, then redeploy.

| # | Variable | For the original domain | New value? | Done |
|---|---|---|---|---|
| 27 | `NEXT_PUBLIC_SUPABASE_URL` | New project's URL | Yes | |
| 28 | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | New project's publishable key | Yes | |
| 29 | `SUPABASE_SERVICE_ROLE_KEY` | New project's secret key | Yes, secret | |
| 30 | `NEXT_PUBLIC_SITE_URL` | `https://<app-host>` | Yes | |
| 31 | `RESEND_API_KEY` | A new key | Yes, secret | |
| 32 | `EMAIL_FROM` | `SMALearn <noreply@<app-host>>` | Yes | |
| 33 | `CRON_SECRET` | A new random value | Yes, secret | |
| 34 | `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET` | SMATech Zoom app | Yes, secret | |
| 35 | `SMELEARN_DATA` | Must not exist | Not applicable | |

No source code needs editing for the domain. `vercel.json` (line 21) is the only file that changes.

## 5. Security before real students

| # | Item | Done |
|---|---|---|
| 36 | Zoom Client Secret regenerated (the flag at the top of this document) | |
| 37 | Repository made private. On Vercel Pro, everyone who commits must be a member of the Vercel team | |
| 38 | Secrets exist only in Vercel and the password manager | |
| 39 | Two-step verification on every owner account | |
| 39a | Two-step verification made compulsory in GitHub, Vercel and Supabase (guide 13.2) | |
| 39b | Supabase: SSL enforced, network restricted, `private` schema not exposed, session timeouts set, Security Advisor clear (13.4) | |
| 39c | Vercel: secrets stored as **Secret**, Standard Protection on, sign-in rate limit and bot protection set (13.5) | |
| 39d | GitHub: Dependabot and secret scanning on, branch rule active (13.6) | |
| 39e | Domain: DNSSEC and transfer lock on; DMARC tightened after two weeks (13.7) | |
| 39f | Every check in guide section 13.11 passes | |

## 6. After the switch

| # | Item | Done |
|---|---|---|
| 40 | Both scheduled jobs return 200 | |
| 41 | The full test plan from the Temporary Domain Test Guide passes on `<app-host>` | |
| 42 | `npm run test:live` passes against the new project | |
| 43 | Temporary domain removed from Vercel, Supabase and Google, or redirected to `<app-host>` | |
| 44 | Temporary Resend key and domain deleted | |
| 45 | Test project deleted, or kept for development only | |

## 7. Changes found during testing

Add a line for every setting changed while testing on the temporary domain, so that nothing is missed.

| Date | Setting or fix | Repeat on the original domain? | Done |
|---|---|---|---|
| 15 December 2026 | Attendance job changed to daily for Vercel Hobby | Change to hourly (line 21) | |
| 16 December 2026 | Google app left in Testing, with testers added as test users. Publishing needs the Branding page completed, including a home page and a privacy policy link | Yes: create a public privacy policy page, complete Branding, then publish (lines 15 and 18) | |
| 16 December 2026 | Supabase Site URL was still `http://localhost:3000`, so sign-in returned to localhost | Yes: set it before the first sign-in (line 13) | |
| 16 December 2026 | Temporary address is a subdomain, because the main domain already serves a website and email | Use a subdomain again if the original domain has a website or email | |
