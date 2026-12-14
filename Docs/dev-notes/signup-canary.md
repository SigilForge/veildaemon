# VeilLink signup canary

Workflow: `.github/workflows/signup-canary.yml`. Script: `scripts/signup-canary.mjs`.

## Why

On 2026-12-14 every new VeilLink signup had been failing for an unknown length of
time. Supabase Auth sends mail through Resend; Resend rejected it with
`550 The veildaemon.app domain is not verified`, Supabase returned 500, and the
signup form blamed the visitor's connection. Existing accounts kept working, so
nobody noticed.

## What it does, daily at 14:17 UTC

1. Deletes any leftover account at the canary address (a crashed earlier run can't
   leave a dead account behind).
2. Signs up through the public `POST /auth/v1/signup` endpoint with the anon key,
   the same call app.veildaemon.app and the Operator log-in popup make, with
   `email_list_opt_in: false` so the canary never joins the mailing list.
3. Fails unless Supabase returns 200, creates a real (non-obfuscated) user, and
   sets `confirmation_sent_at`, meaning Resend accepted the confirmation email.
   A Resend rejection makes Supabase return 500 here.
4. With `AGENTMAIL_API_KEY` set, waits up to 3 minutes for the email to land in
   the AgentMail inbox `sigilforge-claude@agentmail.to` (the canary signs up as
   `sigilforge-claude+veillink-canary@agentmail.to`; AgentMail delivers plus
   addresses to the base inbox).
5. Always deletes the account with the service-role key and checks that none remain.
   The `profiles` row cascades with it. The script refuses to run (and to clean up)
   unless `CANARY_EMAIL` is a `+...canary` plus-address, so it can never delete a real
   account such as `sigilforge@agentmail.to`, Vesper's standing test account.

A failure opens an issue assigned to Knox titled
"Signup canary failing: new VeilLink signups may be broken" (or comments on the open
one). The next green scheduled or manual run closes it.

## Secrets (repo → Settings → Secrets and variables → Actions)

| Name | Required | Notes |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Cleanup only. Same value as `veillink/.env`. |
| `SUPABASE_ANON_KEY` | yes | Public anon key. |
| `AGENTMAIL_API_KEY` | no | Turns on the "email arrived" check. |

## Running it

- Manually: Actions → Signup canary → Run workflow. Tick **force_fail** for an
  alert drill: it fails after signup on purpose, still deletes the account, and
  opens the alert issue marked as a drill.
- Locally: `SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... npm run canary:signup`.
- A PR that changes the canary runs it for real plus a forced-failure drill that
  must exit 1 and still delete the account. PR runs never open issues.

Each run sends one real confirmation email through Resend. Supabase's auth email
rate limit is far above one a day plus PR runs.
