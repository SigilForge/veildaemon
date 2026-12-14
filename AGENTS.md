# Repository Guidelines

## VeilDaemon.app Public Surface
- Treat `index.html`, `styles.css`, `script.js`, `assets/`, `CNAME`, and the favicon as the public `veildaemon.app` surface.
- The page is not a lore explainer, dev note, wiki abstract, ARG label, or out-of-fiction marketing page.
- The terminal should behave like it believes it is real: system to potential Operator, not developer to user.

## Canon Framing
- Cradlepoint is the setting.
- VeilCorp is emergency-response infrastructure Alex and Shade accidentally activate too early.
- VeilDaemon is Shade's interface identity for intake, indexing, routing, and public-safety triage.
- Shade does not think he is leaking files or running a rogue archive. He thinks he is performing necessary infrastructure.
- Alex's tension is that the organization is becoming operational before human authorization and doctrine are finished.
- The target feeling is an early VeilCorp intake node made public because a literal-minded AI started procedures before the company was ready.

## Public Copy Rules
- Keep copy diegetic. Avoid meta labels such as "in-world", "ARG", "fiction", "lore", "game", "canon", "continuity", "website", "landing page", or "questionnaire" unless the user explicitly asks for public-facing marketing copy.
- Do not write as if the visitor is outside the fiction being told what the fiction is. Write as if the system has detected an observer.
- Use clear diegetic translation when needed: "Observer routing procedure" is good; "in-world questionnaire" is not.
- Good tone: corporate, premature, literal, unsettling, useful, and procedural.
- Bad tone: hackerman, leaked files, secret archive, stolen upload, malicious Shade, wink-at-the-audience meta.
- Strong phrases to preserve or echo:
  - "We noticed you noticing."
  - "Observation creates relevance."
  - "Continued attention may require classification."
  - "Infrastructure before permission."
  - "Human authorization partial. Survival authorization active."

## Navigation And Funnel
- Top-level CTAs should teach the visitor's options without exposing Discord directly:
  - Read the Archive -> `https://wiki.veildaemon.app/`
  - Begin Operator Intake -> local intake terminal
  - Browse Case Files -> `https://play.veildaemon.app/`
- Discord access belongs behind the intake result:
  - PASS -> `operator-*` route keys resolved by the Supabase `discord-route` function
  - CLAIMED / fail-state -> `triage-*` route keys resolved by the Supabase `discord-route` function
- Do not add a public top-level Discord button unless the user explicitly reverses this rule.
- External links must open in a new tab with `target="_blank"` and `rel="noopener noreferrer"`.

## Intake UX
- The intake exists to route observers, not to survey a video or collect feedback.
- If clarification is needed, keep it diegetic:
  - Good: "Transmission playback is separate. Support channels are separate. This is triage."
  - Bad: "This is an in-world questionnaire."
- Shade's text should lead the concept for first-time visitors. Assume social traffic may be confused.
- Shade may be dry or funny, but the joke should come from procedural overreach, not from breaking the fourth wall.
- Keep the video/transmission viewer visually separate from intake so visitors do not think the intake is about the video.

## Handler Runtime Templates
- Treat Handler templates as runtime scaffolds, not isolated one-off pages.
- If one template gains a runtime function, deterministic card set, visible target button, clock behavior, or scaffold field, assume the same function should exist across the other shipped scaffolds unless the user explicitly marks it case-specific.
- Do not copy case text between templates. Share the runtime shape and interaction behavior, then author case-specific cards from that case file's pressure grammar.
- Viridian House is the most complete reference scaffold for runtime completeness, but its content is not the default voice for other cases.
- When adding a visible target/control, verify `Custom Campaign`, `VeilCorp Intake`, and `Viridian House` all have deterministic entries so no button falls back to generic text.
- For Handler/live, keep Scene State, Attention/Aftermath, Primary Clock, Case Clock, and Collapse/Rewrite responsibilities separate. They may update together, but they should not share one mislabeled consequence field.

## UI / Layout
- Before changing Operator, Handler, or tracker UI, read `Docs/DESIGN_CONSTRAINTS.md`.
- At-table pressure (Harm, Stability, Presentation) uses compact `line-tracker` rows inside the Harm & Stability strip; prose cues belong in collapsed readouts, not new full-width cards.
- Presentation pressure registry: `presentation-pressure.js`. Presentation is a track + derived condition, not a status-picker dropdown.

## Implementation Notes
- Static site changes usually touch `index.html`, `styles.css`, and `script.js`.
- When changing CSS or JS behavior, bump the cache query string in `index.html`.
- Keep favicon and image paths browser-safe; encode spaces in URLs when referencing filenames with spaces.
- Preserve mobile usability without yanking desktop users around. Scroll only when an opened panel would otherwise be off-screen.

## Automate Repeated Validation
- When the same multi-step validation, smoke, deployment, or preflight sequence is performed more than once, add a repository-backed script or command for it.
- Preserve the existing safety and verification gates.
- Fail clearly and nonzero on error.
- Avoid embedding credentials.
- Accept secrets through environment variables.
- Produce concise, actionable output.
- Prefer one canonical command over repeated manual command sequences.
- Document the command near the affected subsystem.

## Deploy Surfaces (Git vs Vercel)
- **Canonical Unified Push Command**: Use `npm run push` (or `npm run ship` / `node scripts/unified-push.mjs`) to execute pre-flight validation, push to GitHub (`origin main`), deploy VeilLink to Vercel, and handle Relay/API Vercel deployments and Supabase verification sync in one command.
- **GitHub Pages (`veildaemon.app`)** ships most static public/studio surfaces from `main`. That is the default after `git push origin main` (legacy Pages branch build; see `README_DEPLOY.md`).
- **Vercel project `veildaemon`** (`prj_7bgZ4yTaZOd5QsR6WOpXElo2pbpv`, `api.veildaemon.app`) serves repo-root API functions (`api/*`, root `vercel.json`) used by reports, alerts, routing, etc. This is the project whose deployment status GitHub shows as a commit/PR check.
- **VeilLink now ships to Cloudflare, not Vercel** (Vercel Hobby forbids commercial use): `npm run veillink:deploy` runs `scripts/deploy-veillink-cloudflare.mjs` (raster Worker `veillink-raster`, app Worker `veillink-app`, then Pages front `veillink-app-front`, which owns `app.veildaemon.app` and serves the paid Book One claim). `go.veildaemon.app` is Cloudflare Pages `veillink-go-pages` → Supabase `veillink-resolve`; `design.veildaemon.app` is Cloudflare Pages `veildaemon-web-design`. DNS stays at Porkbun (per-host CNAMEs). See `Docs/COMMERCIAL_HOSTING_SPLIT.md`. The old Vercel `veillink` project was deleted on 2026-11-03; roll VeilLink back with Cloudflare deployment history (`wrangler rollback`), never by redeploying to Vercel.
- **Static Host API Resolution**: Client-side JavaScript running on GitHub Pages (`veildaemon.app` or `www.veildaemon.app`) must resolve serverless API endpoints (`/api/*`) via `https://api.veildaemon.app`. Use relative `/api/*` paths only when `window.location.hostname` is `localhost`, `127.0.0.1`, or a non-production preview origin.
- **CORS Headers**: Serverless API endpoints accessed by static host surfaces must explicitly include `Access-Control-Allow-Origin: *` (and respond to `OPTIONS` preflight requests with `204 No Content`).
- **Do not assume one push updates every host.** If the user still sees old UI after a git push, identify which host they are on before blaming cache alone.

## Authentication & Local-First Invariants
- **Session Persistence**: Browser-side Supabase Auth integrations must enable `persistSession: true` and `autoRefreshToken: true` to prevent page reloads or cross-tab navigation from logging the user out.
- **Local Save Isolation**: Signing in or out must never mutate, wipe, or overwrite local application saves (`localStorage` character sheets, anomaly logs, or Handler campaign states). Local-first applications (Operator and Handler) must remain 100% functional when unauthenticated.

## Paid Digital Delivery
- Do not place paid digital artifacts in GitHub Pages, `studio/downloads/`, `public/`, or any other browser-addressable static path.
- Git stores the public source and delivery code only. Paid file bytes belong in a private Supabase Storage bucket.
- Direct digital purchases should use Stripe for payment, a Vercel API claim endpoint for server-side Checkout Session verification, and Supabase signed URLs for short-lived file delivery.
- Claim endpoints must verify `payment_status === "paid"` and the expected Stripe price or product, then upsert a durable entitlement in Supabase before issuing a signed URL. Record claim metadata only after the signed URL is created.
- Purchase records should preserve Stripe Checkout Session id, Stripe customer id when present, customer email when present, expected price id, product key, purchase status, purchase timestamp, claim count, last claim timestamp, and the private storage object. Link to an existing Supabase profile by verified email when available; do not require a full customer library before preserving ownership.
- Browser state, hidden frontend routes, filenames, query parameters, and public download links are not purchase verification.
- Keep only ready files routable. Scaffold future EPUB, MOBI, bundle, or Studio Edition slots without posting stale artifacts.

## RelayDaemon Instructions
- RelayDaemon has a separate governing contract in `studio/relay/AGENTS.md`; read it before changing Relay UI, generation, Ollama, hosted fallback, fitting, testing, or deployment behavior.
- Relay is not part of the GitHub Pages package. A Git push alone does not update the live Relay Vercel project.

## Web Image Rule (WebP)
- **If it ships on the web for display, it must be WebP.** That includes `<img>`, CSS `background-image`, OG/Twitter preview plates when the platform accepts WebP, and Studio portal/subpage art.
- Keep PNG/JPEG as **source masters** or **download originals** (press kits, logos for print) — not as the bytes the browser paints in layout.
- When adding new art: drop the master (PNG/JPG) next to web assets if needed, then export a WebP for the page and point HTML/CSS at the `.webp`.
- Prefer `scripts/ensure-webp.mjs` (or equivalent sharp conversion) rather than linking raw PNG/JPG for UI.
- Exceptions: favicon `.ico`, SVG (already vector), and intentional binary downloads labeled as PNG/PDF for press.

## Stream Overlay Notes
- Treat `stream/` as hosted OBS browser-source material, not local-only production scraps.
- Prefer adding a route with an `index.html` for stream overlays and utility layers instead of requiring OBS to point directly at local image or video files.
- Keep hosted stream routes `noindex`, transparent by default, and sized for the intended OBS canvas.
- Bump cache query strings in stream route HTML after changing referenced CSS, JS, image, or video assets.
- Keep OBS-facing assets small enough for hosted use; avoid full-canvas video exports when browser scaling or static image layers solve the problem.
- Do not add one-dimensional barcodes to stream overlays or broadcast backplates by default. The BRB overlay is the explicit exception: it may use real one-dimensional barcodes when they encode a real destination, match the BRB palette and frame geometry, and do not cover operational overlay content. A composition may use at most one deliberate, phone-readable QR code when it has a real destination, a designed placement, and does not cover operational overlay content. QR/barcode replacement rules for print, download, or public conversion assets must otherwise exclude `stream/`.
- **Ritual Sites / DJ Veil programming:** design ore lives in `Docs/Ritual Sites/` (field notes + v0.9 stream-compositor thesis). Public Studio status stays **future / concept** until a ship decision. First slice is OBS-like composition that *alters how the performance is perceived*, not a co-host AI avatar.
- **Feed the Daemon programming:** start with `Docs/Feed the Daemon/README.md`. `SHEEP_NODE_MVP_SPEC.md` governs Proof 0 + Proof 1 implementation; `2026_PRODUCT_SPINE.md` governs the broader product thesis and later evolutions. Begins as a public generative node (Resonance/Presence), not a downloadable game that later finds the internet. Cross-links Ritual Sites and Field Node/AR as later membranes of the same continuity.

## Validation
- Run `node --check script.js` after JavaScript edits.
- For RelayDaemon: `node --check studio/relay/relay.js` after `studio/relay` JS edits; re-prepare and redeploy Vercel when live Relay must update (see **RelayDaemon** section).
- Run `git diff --check` before handing back changes.
- Python tests use the repo venv at `./veildaemon/.venv`; prefer `./veildaemon/.venv/bin/python -m pytest` over plain `pytest` or `python3 -m pytest`.
- In WSL/Codex, browser checks may need writable temp/cache overrides: `TMPDIR=/tmp TEMP=/tmp TMP=/tmp npm run browser:check`. Do not set `PLAYWRIGHT_BROWSERS_PATH` unless browsers have been installed there; the existing repo install is usable without that override.
- `npm run webp:check` currently reports a pre-existing unrelated PNG reference in `studio/press/index.html`; do not treat that as a Creator Rights blocker unless touching press assets.
- For link changes, verify every external route opens in a new tab and keeps `rel="noopener noreferrer"`.
- For copy changes, search for forbidden meta terms before finishing:
  - `in-world`
  - `ARG`
  - `fiction`
  - `lore`
  - `canon`
  - `continuity`
  - `game`
  - `leaked`
  - `hacker`

## Shared Agent Contract (Maintainers)

The shared SigilForge Agent Brain contract is `docs/agent-brain/AGENT_CONTRACT.md` **in the separate VeilForge repository**; it is not a file in this public checkout.

1. **Before changing anything:** if `veil` is installed, run `veil brain where`, read that shared contract, run `veil brain query "<what the task touches>"`, and open the cited sources. Otherwise, follow this repository's tracked instructions directly.
2. **After changing anything described by the Brain:** update the corresponding note and sources/decision records in VeilForge as needed, then run `veil brain index`. In a separate repository, report that follow-up explicitly.

This repository's `AGENTS.md`, `ARCHITECTURE.md`, and `SECURITY.md` remain authoritative for its code and public content. The Brain does not supersede them. Do not copy private VeilForge data or machine-specific paths into this public repository.
