# VEILDAEMON.APP deploy notes

## Unified Push Command

To run pre-flight checks, push to GitHub (`origin main`), apply migrations and deploy what changed, in one command. What changed is read from the commits not yet on `origin/main`. VeilLink (Cloudflare) deploys every time. Cloudflare deploys need Node 22 (`nvm use 22`).

```bash
npm run push
# or
npm run ship
# or
node scripts/unified-push.mjs
```

Options:
- `--all-vercel`: Force the Relay and Root API Vercel deployments.
- `--relay`: Include Relay Vercel deployment (`relay.veildaemon.app`).
- `--root-api`: Deploy the Root Vercel API from here. A push to `main` already deploys it through Vercel's Git integration.
- `--design`: Include the Web Design brochure (`design.veildaemon.app`, Cloudflare Pages).
- `--skip-vercel`: Skip all deployments, Cloudflare included.
- `--skip-checks`: Skip pre-flight unit tests and syntax checks.
- `--skip-supabase-migrations`: Skip `supabase db push`.
- `--dry-run`: Preview execution steps without running them.

### Supabase migrations

Migrations run before the push. If one needs the new API first, add the line `-- apply-after-api` to it: the script then deploys the API itself and migrates afterwards.

The push script applies `supabase/migrations/` (repo root — the one linked
project, `project_id "veildaemon"` in `supabase/config.toml`) via
`supabase db push`, using `SUPABASE_ACCESS_TOKEN` and `SUPABASE_PROJECT_REF`
from the environment (see `.env.example`; `SUPABASE_DB_PASSWORD` is optional).
Without those set, this phase logs a warning and skips — migrations must then
be applied by hand before code depending on the new schema goes live.

`veillink/supabase/migrations/` is a legacy, unmaintained duplicate of the
root migrations directory (it has drifted and is missing newer files). Do not
add new migrations there — it is not linked to any project and nothing
applies it automatically.

## GitHub Pages source

Use **one** deploy path only. Racing legacy branch publishing against GitHub Actions Pages leaves `veildaemon.app` stale.

**Automatic deploys:** publish from branch `main` at `/` (legacy static mode). `.nojekyll` disables Jekyll processing.

In **Settings → Pages**, source should be **Deploy from a branch** (`main` / `/`), not **GitHub Actions**. If both are active, pushes can spawn a stuck `pages-build-deployment` run while the legacy build is still working.

Legacy builds for this repo usually take **10–15 minutes**. A successful build is normal even when Actions deploy times out in `deployment_queued`.

### If the site looks stale after a push

1. Check **Settings → Pages** build status. Wait for `built`, not just the GitHub Actions check.
2. Do **not** re-run `pages-build-deployment` while a legacy build is in progress.
3. If no build is running, trigger one manually:
   ```bash
   gh api --method POST repos/SigilForge/veildaemon/pages/builds
   ```
4. Hard refresh the browser (or open a private window).
5. Confirm `operator/index.html` references the expected `?v=` cache string.

### Emergency fallback

Workflow `Deploy Pages` exists for manual recovery, but GitHub currently caps `actions/deploy-pages` polling at 10 minutes. Prefer the legacy rebuild command above unless Actions Pages is the only configured source.

## Replace links if needed
Open `index.html` and search for these button labels:

- Access VeilCorp Archives -> https://wiki.veildaemon.app/
- Open Case Files -> https://play.veildaemon.app/ (point DNS/URL forward at `https://veildaemon.app/play/` — hosted release index with OG art; itch remains purchase destination)
- Begin Operator Intake -> https://relic.veildaemon.app/
- Archive Index -> https://wiki.veildaemon.app/wiki/Main_Page

## Files

- `index.html` — page content
- `styles.css` — layout/visual styling
- `assets/background.jpg` — full-page art
- `assets/veilcorp-avatar.png` — circular seal
- `CNAME` — tells GitHub Pages the custom domain is `veildaemon.app`


## Primary Feed Embed

The homepage creates the Primary Feed iframe only after the visitor opens the viewer. It uses YouTube's privacy-enhanced host:

`https://www.youtube-nocookie.com/embed/videoseries?list=PLEoIdLPqOjeuJaD74EtiQWXScSqVtXJh4`

To change the playlist later, replace the `data-youtube-playlist` value in `index.html`. Keep iframe creation interaction-gated in `script.js`.

## Debrief API

`https://veildaemon.app/play-report/` is served by GitHub Pages, so the report buttons call the Vercel API through:

`https://api.veildaemon.app`

Assign `api.veildaemon.app` to the Vercel project that deploys this repository, then point that DNS record at Vercel. The form still accepts an override for testing:

`https://veildaemon.app/play-report/?api=https://your-vercel-deployment.vercel.app`

## RelayDaemon (separate from Pages)

RelayDaemon lives in `studio/relay/` but is **excluded** from the GitHub Pages package (`scripts/prepare-pages-site.sh` drops `studio/relay/`).

Live hosts:

- Production: `https://relay.veildaemon.app` (Vercel project **`veildaemon-relay`**)
- Local bridge: `npm run relay:local` → `http://127.0.0.1:4174` (Ollama)

**Git push does not update live Relay.** After UI/API changes meant for production:

```bash
npm run relay:vercel:prepare
cd _relay-vercel
vercel link --yes --project veildaemon-relay --scope knoxmortis-projects
vercel deploy --prod --yes
```

`prepare` rebuilds `_relay-vercel/` from scratch, so re-link every time. Confirm the deploy aliases `https://relay.veildaemon.app` (project **`veildaemon-relay`**), not a directory-named project like `_relay-vercel`.

Source of truth remains the repo (`studio/relay/*`, `api/character.js`, `api/scan-code.js`). `_relay-vercel/` is a generated snapshot only.

Agent-facing rules: see **RelayDaemon** and **Deploy Surfaces** in `AGENTS.md`.
