/**
 * Unified deployment script for VeilDaemon, VeilLink, RelayDaemon, and Supabase.
 *
 * Performs pre-flight checks, Supabase migrations, Git push, Vercel deployments,
 * and Supabase verification sync in one canonical command.
 *
 * Usage:
 *   node scripts/unified-push.mjs [options]
 *   npm run ship
 *   npm run push
 *
 * Options:
 *   --skip-checks              Skip unit tests and static syntax checks
 *   --skip-supabase-migrations Skip `supabase db push` (schema migrations)
 *   --skip-git                 Skip git push origin main
 *   --skip-vercel              Skip all deployments (Vercel and Cloudflare)
 *   --all-vercel                Force deployment of all Vercel surfaces (veillink, relay, root api)
 *   --relay                    Include Relay Vercel deployment
 *   --root-api                 Deploy the root Vercel API from here (a push to main already does)
 *   --design                   Include the design.veildaemon.app brochure (Cloudflare Pages)
 *   --dry-run                  Print actions without executing them
 *
 * What to deploy is read from the commits not yet on origin/main. To redeploy
 * something already pushed, name it with the flags above.
 *
 * Migrations run before the push. A migration that needs the new API first
 * carries the line "-- apply-after-api"; a push containing one deploys the API
 * from here and migrates afterwards.
 *
 * Cloudflare deploys need Node 22 (wrangler): `nvm use 22`.
 *
 * Supabase migrations require SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF
 * in the environment (see .env.example). Canonical migrations live in
 * supabase/migrations/ at repo root — that is the one linked project
 * (project_id "veildaemon" in supabase/config.toml). veillink/supabase/migrations/
 * is a legacy, unmaintained duplicate; do not add new migrations there.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");

const args = process.argv.slice(2);
const skipChecks = args.includes("--skip-checks");
const skipSupabaseMigrations = args.includes("--skip-supabase-migrations");
const skipGit = args.includes("--skip-git");
const skipVercel = args.includes("--skip-vercel");
const allVercel = args.includes("--all-vercel");
const includeRelay = args.includes("--relay") || allVercel;
const includeRootApi = args.includes("--root-api") || allVercel;
const includeDesign = args.includes("--design");
const dryRun = args.includes("--dry-run");

function logStep(msg) {
  console.log(`\n\x1b[36m==> ${msg}\x1b[0m`);
}

function logOk(msg) {
  console.log(`\x1b[32m✓ ${msg}\x1b[0m`);
}

function logWarn(msg) {
  console.log(`\x1b[33m! ${msg}\x1b[0m`);
}

function run(command, commandArgs, options = {}) {
  const label = [command, ...commandArgs].join(" ");
  const cwd = options.cwd || root;
  console.log(`  └─ Running: ${label} (in ${cwd === root ? "." : cwd})`);

  if (dryRun) {
    logOk(`[DRY RUN] Would execute: ${label}`);
    return { status: 0, stdout: "", stderr: "" };
  }

  const env = {
    ...process.env,
    TMPDIR: "/tmp",
    TEMP: "/tmp",
    TMP: "/tmp",
    ...options.env,
  };

  const result = spawnSync(command, commandArgs, {
    cwd,
    env,
    encoding: "utf8",
    stdio: options.silent ? "pipe" : "inherit",
  });

  if (result.status !== 0) {
    const errorMsg = `${label} failed with exit code ${result.status}`;
    if (options.allowFailure) {
      logWarn(errorMsg);
      return result;
    }
    throw new Error(errorMsg);
  }

  return result;
}

// Everything this push will publish. Runs for real in --dry-run too: it only reads.
function gitChangedFiles() {
  const git = (...gitArgs) => {
    const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")} failed: ${result.stderr.trim()}`);
    return result.stdout;
  };
  git("fetch", "origin", "main");
  return git("diff", "--name-only", "origin/main...HEAD").split("\n").filter(Boolean);
}

// 3. Supabase Schema Migrations (canonical migrations live at repo root)
function applyMigrations() {
  const supabaseAccessToken = process.env.SUPABASE_ACCESS_TOKEN;
  const supabaseProjectRef = process.env.SUPABASE_PROJECT_REF;
  const supabaseDbPassword = process.env.SUPABASE_DB_PASSWORD; // optional; some CLI versions need it for db push
  if (skipSupabaseMigrations) {
    logWarn("Skipping Supabase migrations (--skip-supabase-migrations)");
  } else {
    logStep("Phase 3: Apply Supabase Migrations (supabase/migrations/)");
    if (!supabaseAccessToken || !supabaseProjectRef) {
      logWarn(
        "SUPABASE_ACCESS_TOKEN / SUPABASE_PROJECT_REF not set — skipping automated migration push. " +
          "Apply supabase/migrations/ manually (`npx supabase db push`) before relying on new schema."
      );
    } else {
      const supabaseEnv = { SUPABASE_ACCESS_TOKEN: supabaseAccessToken };
      const passwordArgs = supabaseDbPassword ? ["--password", supabaseDbPassword] : [];
      // Linking is idempotent locally but can fail noisily if already linked; that's harmless.
      run("npx", ["supabase", "link", "--project-ref", supabaseProjectRef, "--yes", ...passwordArgs], {
        env: supabaseEnv,
        allowFailure: true,
      });
      run("npx", ["supabase", "db", "push", "--yes", ...passwordArgs], { env: supabaseEnv });
      logOk("Supabase migrations applied to the linked project");
    }
  }
}

async function main() {
  console.log(`\x1b[1m\x1b[35m=== VeilDaemon Unified Push & Deploy ===\x1b[0m`);
  if (dryRun) console.log(`\x1b[33m(DRY RUN MODE ACTIVE)\x1b[0m`);

  const changed = gitChangedFiles();
  const apiFilesChanged = changed.some((f) => /^(api\/|lib\/|vercel\.json$)/.test(f));
  const relayFilesChanged = changed.some((f) =>
    /^(studio\/relay\/|studio\/studio\.css$|scripts\/(relay|prepare-relay)|deploy\/relay-vercel\/|api\/(character|scan-code)\.js$)/.test(f)
  );
  const designFilesChanged = changed.some((f) =>
    /^(deploy\/web-design-pages\/|scripts\/prepare-web-design-pages\.mjs$)/.test(f)
  );
  const migrateAfterApi = changed.some(
    (f) =>
      f.startsWith("supabase/migrations/") &&
      existsSync(resolve(root, f)) &&
      /^-- apply-after-api/m.test(readFileSync(resolve(root, f), "utf8"))
  );
  console.log(`  ${changed.length} file(s) differ from origin/main`);

  // Fail before anything is pushed, not halfway through the deploys.
  if (!skipVercel && Number(process.versions.node.split(".")[0]) < 22) {
    const message = `Cloudflare deploys need Node 22 (wrangler); this is ${process.version}. Run \`nvm use 22\`.`;
    if (!dryRun) throw new Error(message);
    logWarn(message);
  }

  // 1. Pre-flight Checks
  if (skipChecks) {
    logWarn("Skipping pre-flight checks (--skip-checks)");
  } else {
    logStep("Phase 1: Pre-flight Checks & Validation");
    run("npm", ["run", "check"]);
    run("npm", ["run", "brand:build"]); // served favicon copies must match their canonical brand sets
    run("npm", ["run", "rights:validate"]);
    run("npm", ["run", "rights:render:check"]);
    run("npm", ["run", "rights:verification:check"]);
    run("npm", ["run", "test"], { cwd: resolve(root, "veillink") });
    run("npm", ["run", "typecheck"], { cwd: resolve(root, "veillink") });
    logOk("All pre-flight checks passed cleanly");
  }

  // 2. Supabase Verification Sync (if configured)
  logStep("Phase 2: Supabase Verification Sync");
  const hasSupabaseEnv = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  );
  if (hasSupabaseEnv) {
    run("npm", ["run", "rights:verification:export"]);
    logOk("Supabase verification projection synced");
  } else {
    logWarn("Supabase credentials not set in env; skipping live export (local verification projection used)");
  }

  // 3. Supabase Schema Migrations
  if (migrateAfterApi) {
    logWarn("A migration in this push is marked apply-after-api; migrating after the API deploy");
  } else {
    applyMigrations();
  }

  // 4. Git Push
  if (skipGit) {
    logWarn("Skipping Git push (--skip-git)");
  } else {
    logStep("Phase 4: Push to GitHub (origin main)");
    run("git", ["push", "origin", "main"]);
    logOk("Pushed latest commits to origin main");
  }

  // 5. Vercel Deployments
  if (skipVercel) {
    logWarn("Skipping Vercel deployments (--skip-vercel)");
  } else {
    logStep("Phase 5: Vercel Deployments");

    // 5a. VeilLink App (app.veildaemon.app) now runs on Cloudflare, not
    // Vercel (commercial use is not permitted on Hobby). The canonical path is
    // scripts/deploy-veillink-cloudflare.mjs: raster Worker, app Worker, then
    // the Pages front that owns the domain and serves the Book One claim.
    logStep("5a. Deploying VeilLink to Cloudflare (app.veildaemon.app)...");
    const veillinkDir = resolve(root, "veillink");
    if (existsSync(veillinkDir)) {
      run("node", ["scripts/deploy-veillink-cloudflare.mjs"], { cwd: root });
      logOk("VeilLink production build deployed to app.veildaemon.app (Cloudflare)");
    }

    // 5b. RelayDaemon (relay.veildaemon.app) - run if Relay files changed or requested
    if (includeRelay || relayFilesChanged) {
      logStep("5b. Deploying RelayDaemon (relay.veildaemon.app)...");
      run("npm", ["run", "relay:vercel:prepare"]);
      const relayVercelDir = resolve(root, "_relay-vercel");
      if (existsSync(relayVercelDir)) {
        run("vercel", ["link", "--yes", "--project", "veildaemon-relay", "--scope", "knoxmortis-projects"], {
          cwd: relayVercelDir,
        });
        run("vercel", ["deploy", "--prod", "--yes"], { cwd: relayVercelDir });
        logOk("RelayDaemon deployed to relay.veildaemon.app");
      }
    } else {
      console.log("  └─ Skipping RelayDaemon deploy (no relay file changes detected; use --relay or --all-vercel to force)");
    }

    // 5c. Main Vercel API (api.veildaemon.app). Vercel's Git integration already
    // deploys it on the push; deploy from here only when asked, or when a
    // migration has to wait until the new API is live (this call blocks).
    if (includeRootApi || migrateAfterApi) {
      logStep("5c. Deploying Root Vercel API (api.veildaemon.app)...");
      run("vercel", ["--prod", "--yes"], { cwd: root });
      logOk("Root Vercel API deployed to api.veildaemon.app");
    } else {
      console.log(
        `  └─ Root API: ${apiFilesChanged ? "changed; Vercel deploys it from the push" : "unchanged"} (--root-api to force)`
      );
    }

    // 5d. Web Design brochure (design.veildaemon.app, Cloudflare Pages; not Git-connected)
    if (includeDesign || designFilesChanged) {
      logStep("5d. Deploying Web Design brochure (design.veildaemon.app)...");
      run("node", ["scripts/prepare-web-design-pages.mjs"]);
      run(
        resolve(root, "veillink/node_modules/.bin/wrangler"),
        ["pages", "deploy", "public", "--project-name", "veildaemon-web-design", "--branch", "main", "--commit-dirty=true"],
        {
          cwd: resolve(root, "deploy/web-design-pages"),
          env: { CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || "907f5498d002a7a9c94ddfc5fb9a7f92" },
        }
      );
      logOk("Web Design brochure deployed to design.veildaemon.app");
    } else {
      console.log("  └─ Skipping Web Design deploy (no brochure changes; use --design to force)");
    }
  }

  if (migrateAfterApi) {
    if (skipVercel) {
      logWarn("Migrations NOT applied: the API was not deployed from here. Once it is live, run `npx supabase db push`.");
    } else {
      applyMigrations();
    }
  }

  // 6. Final Summary
  logStep("Phase 6: Unified Deployment Summary");
  console.log(`
  \x1b[32m✔ Unified Push & Deployment Complete!\x1b[0m

  \x1b[1mDeployed Surfaces:\x1b[0m
  • GitHub Pages:  https://veildaemon.app/
  • VeilLink App:  https://app.veildaemon.app/
  • Vercel API:    https://api.veildaemon.app/
  • RelayDaemon:   https://relay.veildaemon.app/
  • Web Design:    https://design.veildaemon.app/
  `);
}

main().catch((err) => {
  console.error(`\n\x1b[31m✖ Unified push failed:\x1b[0m`, err.message || err);
  process.exit(1);
});
