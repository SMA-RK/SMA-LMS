# SMALearn

SMATech's learning portal. Built with Next.js 16 and Supabase (Postgres, Google
sign-in, row-level security and Storage). The frontend and the backend live in
this one app:

- `src/app` holds the pages. API routes are in `src/app/api` and `src/app/auth`.
- `src/lib/actions.ts` holds every write (Server Actions). Each calls one guarded Postgres function.
- `src/lib/queries.ts` holds every read. Row-level security decides what each person sees.
- `supabase/migrations` is the database: tables, security rules, functions and storage buckets.
- `supabase/tests` holds the flow tests: one runs in a local Postgres, one runs against the live project.
- `test-files` has sample files for testing uploads (see its README).

Who can do what:

- Students sign up themselves with Google, then request a seat in a batch.
- Instructors and graders have no sign-up page. An admin invites them by email from **People > Invite**.

## Setup (one time per Supabase project)

### 1. Database

In Supabase, open **SQL Editor**.

- **Project that had the old LMS tables:** paste `supabase/apply-to-existing-project.sql` and run it.
  It removes the old tables, creates the SMALearn ones and keeps everyone who has signed in.
  It runs in one transaction.
- **New, empty project (production):** paste `supabase/setup-new-project.sql` and run it. It contains
  migrations 0001 to 0010 and the course domains, in one transaction.

Step 1 also creates the private storage buckets `submissions`, `course-files` and `exports`.

### 2. Google OAuth client (console.cloud.google.com)

1. Sign in with the account that should own it (ideally SMATech's), and pick or create a project.
2. If asked, set up the **OAuth consent screen**: External, app name SMALearn, your email. Save.
3. Go to **APIs & Services > Credentials > Create credentials > OAuth client ID**.
4. Set Application type to **Web application**.
5. Under **Authorized redirect URIs**, add `https://<project-ref>.supabase.co/auth/v1/callback`.
6. Click Create, then copy the Client ID and Client Secret.

### 3. Supabase sign-in settings

1. Go to **Authentication > Sign In / Providers > Google**. Turn it on, paste the Client ID and Secret, and save.
2. Go to **Authentication > URL Configuration**:
   - Site URL: `http://localhost:3100` (switch to the live URL later)
   - Redirect URLs: add `http://localhost:3100/auth/callback`, and later `https://<live-domain>/auth/callback`

### 4. `.env.local`

Copy `.env.example` to `.env.local` and fill it in. It's gitignored, so never commit it.

| Variable | Where it comes from |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase > Project Settings > API |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Same page: the publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Same page: the secret key. Server only. |
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3100` locally; the live URL later |
| `RESEND_API_KEY`, `EMAIL_FROM` | resend.com. Without them, emails wait in the `email_outbox` table and invite links are shown in the app to copy. |
| `CRON_SECRET` | Any long random string, for the daily job |
| `SMELEARN_DATA` | Optional. Set it to `mock` to use built-in demo data instead of Supabase. |

### 5. First admin

Sign in once with Google, then run `supabase/set-first-admin.sql` in SQL Editor with your email in place of the placeholder.

## Run it

You need Node 22 (pinned in `.nvmrc`). Packages install into this folder only.

```bash
nvm use
npm install
npm run dev          # http://localhost:3100
```

## Test it

```bash
npm run test:db      # migrations and every flow in a local Postgres (no Supabase needed)
npm run test:zoom    # Zoom attendance client and matching, with Zoom faked (no keys needed)
npm run test:live    # invite, enrollment, upload, grading against the live project; cleans up after itself
```

To test uploads in the UI by hand, follow `test-files/README.md`.

## Documents

- `docs/architecture-design.md` (and PDF): the architecture as built
- `docs/backend-build-plan.md` (and PDF): data model, access rules, screens, status
- `docs/production-deployment-guide.md` (and PDF): step-by-step production deployment: GitHub, Cloudflare, Supabase, Google, Resend, Vercel, Zoom
- `docs/temporary-domain-test-guide.md` and `docs/original-domain-checklist.md` (and PDFs): testing on a temporary domain, and what to repeat for production

Schema changes go in a new numbered file in `supabase/migrations`; then run `node supabase/tests/build-apply.mjs` to regenerate the one-paste scripts.
