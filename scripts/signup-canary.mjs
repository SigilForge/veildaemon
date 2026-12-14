#!/usr/bin/env node
// Daily VeilLink signup canary.
//
// Signs up a throwaway account through the same public Supabase Auth endpoint
// app.veildaemon.app uses, checks that Supabase handed the confirmation email
// to SMTP (Resend), optionally checks that the email actually landed in an
// AgentMail inbox, then deletes the account in the same run. Exit code 0 means
// signup works end to end; anything else means it doesn't.
//
// Why: on 2026-12-14 every new signup had been failing silently. Resend
// rejected all auth mail ("550 veildaemon.app domain is not verified"),
// Supabase returned 500, and nobody noticed because existing users never sign up.
//
// Environment:
//   SUPABASE_SERVICE_ROLE_KEY  required. Used only for cleanup (admin delete).
//   SUPABASE_ANON_KEY          required. The public anon/publishable key.
//   SUPABASE_URL               default https://iaeykfeyctujqsqyenqt.supabase.co
//   CANARY_EMAIL               default sigilforge-claude+veillink-canary@agentmail.to
//   CANARY_REDIRECT_URL        default https://app.veildaemon.app/auth/confirm?next=%2Fhome
//   AGENTMAIL_API_KEY          optional. When set, also waits for the email to arrive.
//   AGENTMAIL_INBOX_ID         default: CANARY_EMAIL without its +tag
//   CANARY_ARRIVAL_TIMEOUT_MS  default 180000
//   CANARY_FORCE_FAIL          "1" fails the run after signup on purpose (alert drill).
//                              Cleanup still runs.
//   CANARY_SUMMARY_FILE        optional path; a JSON summary is written there.

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const SUPABASE_URL = (process.env.SUPABASE_URL || "https://iaeykfeyctujqsqyenqt.supabase.co").replace(/\/+$/, "");
const ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const CANARY_EMAIL = (process.env.CANARY_EMAIL || "sigilforge-claude+veillink-canary@agentmail.to").toLowerCase();
const REDIRECT_URL = process.env.CANARY_REDIRECT_URL || "https://app.veildaemon.app/auth/confirm?next=%2Fhome";
const AGENTMAIL_API_KEY = process.env.AGENTMAIL_API_KEY || "";
const AGENTMAIL_INBOX_ID = process.env.AGENTMAIL_INBOX_ID || CANARY_EMAIL.replace(/\+[^@]*@/, "@");
const ARRIVAL_TIMEOUT_MS = Number(process.env.CANARY_ARRIVAL_TIMEOUT_MS || 180000);
const FORCE_FAIL = process.env.CANARY_FORCE_FAIL === "1" || process.env.CANARY_FORCE_FAIL === "true";
const SUMMARY_FILE = process.env.CANARY_SUMMARY_FILE || "";

const summary = {
  startedAt: new Date().toISOString(),
  email: CANARY_EMAIL,
  steps: [],
  ok: false,
  failure: null,
  cleanup: null,
};

function step(name, ok, detail = "") {
  summary.steps.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

class CanaryFailure extends Error {}

// Cleanup deletes every account at CANARY_EMAIL, so that address must be one
// only the canary uses. sigilforge@agentmail.to is Vesper's standing test
// account (kept on Knox's say, 2026-12-14) and must never be touched.
const PROTECTED_EMAILS = new Set(["sigilforge@agentmail.to", "sigilforge-claude@agentmail.to", "sigilforge-virelle@agentmail.to"]);

function assertThrowawayAddress() {
  const local = CANARY_EMAIL.split("@")[0] || "";
  if (PROTECTED_EMAILS.has(CANARY_EMAIL) || !/\+[^@]*canary/.test(local)) {
    throw new Error(`refusing to run: CANARY_EMAIL must be a +canary plus-address, got ${CANARY_EMAIL}`);
  }
}

function adminHeaders() {
  return { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };
}

async function readBody(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

// Every account with the canary address, so a crash on a previous day can't
// leave a dead account behind or block today's signup.
async function findCanaryUsers() {
  const found = [];
  for (let page = 1; page <= 50; page += 1) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: adminHeaders() });
    if (!res.ok) throw new Error(`admin list users returned ${res.status}`);
    const body = await readBody(res);
    const users = Array.isArray(body.users) ? body.users : [];
    for (const user of users) {
      if (String(user.email || "").toLowerCase() === CANARY_EMAIL) found.push(user.id);
    }
    if (users.length < 200) break;
  }
  return found;
}

async function deleteUser(id) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: adminHeaders(),
  });
  if (!res.ok && res.status !== 404) {
    const body = await readBody(res);
    throw new Error(`delete ${id} returned ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  }
}

async function cleanup() {
  assertThrowawayAddress();
  const ids = await findCanaryUsers();
  for (const id of ids) await deleteUser(id);
  const left = await findCanaryUsers();
  return { deleted: ids, remaining: left };
}

async function signUp() {
  const password = `${randomBytes(24).toString("base64url")}Aa1!`;
  const url = `${SUPABASE_URL}/auth/v1/signup?redirect_to=${encodeURIComponent(REDIRECT_URL)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: CANARY_EMAIL,
      password,
      // Same metadata the real form sends; never opt the canary into the list.
      data: { email_list_opt_in: false, signup_canary: true },
    }),
  });
  return { status: res.status, body: await readBody(res) };
}

async function waitForArrival(sinceIso) {
  const deadline = Date.now() + ARRIVAL_TIMEOUT_MS;
  const base = `https://api.agentmail.to/v0/inboxes/${encodeURIComponent(AGENTMAIL_INBOX_ID)}/messages`;
  while (Date.now() < deadline) {
    const res = await fetch(`${base}?limit=20&after=${encodeURIComponent(sinceIso)}`, {
      headers: { Authorization: `Bearer ${AGENTMAIL_API_KEY}` },
    });
    if (!res.ok) throw new CanaryFailure(`AgentMail list messages returned ${res.status}`);
    const body = await readBody(res);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const hit = messages.find((m) => {
      const to = [].concat(m.to || []).join(" ").toLowerCase();
      return to.includes(CANARY_EMAIL);
    });
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 10000));
  }
  return null;
}

async function main() {
  if (!ANON_KEY) throw new Error("SUPABASE_ANON_KEY is not set");
  if (!SERVICE_KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  assertThrowawayAddress();

  const pre = await cleanup();
  step("pre-clean leftover canary accounts", pre.remaining.length === 0,
    pre.deleted.length ? `removed ${pre.deleted.length} leftover` : "none found");
  if (pre.remaining.length) throw new CanaryFailure("could not clear leftover canary account");

  // AgentMail's "after" filter is second-granular; give it a little slack.
  const sentAfter = new Date(Date.now() - 5000).toISOString();
  const { status, body } = await signUp();
  if (status !== 200) {
    const msg = body.msg || body.message || body.error_description || body.error || body.raw || "";
    step("signup accepted", false, `HTTP ${status} ${body.error_code || ""} ${msg}`.trim());
    throw new CanaryFailure(`signup returned HTTP ${status}: ${msg}`);
  }
  const user = body.user || body;
  if (!user.id || !Array.isArray(user.identities) || user.identities.length === 0) {
    step("signup accepted", false, "Supabase returned an obfuscated user (address already registered)");
    throw new CanaryFailure("signup did not create a new account");
  }
  step("signup accepted", true, `HTTP 200, user ${user.id}`);

  if (body.session || body.access_token) {
    step("confirmation email required", false, "signup returned a session; email confirmation is off");
    throw new CanaryFailure("email confirmation appears to be disabled");
  }
  if (!user.confirmation_sent_at) {
    step("confirmation email sent", false, "confirmation_sent_at is empty");
    throw new CanaryFailure("Supabase did not record sending the confirmation email");
  }
  step("confirmation email sent", true, `handed to SMTP at ${user.confirmation_sent_at}`);

  if (AGENTMAIL_API_KEY) {
    const msg = await waitForArrival(sentAfter);
    if (!msg) {
      step("confirmation email arrived", false, `nothing in ${AGENTMAIL_INBOX_ID} after ${ARRIVAL_TIMEOUT_MS / 1000}s`);
      throw new CanaryFailure("confirmation email never arrived");
    }
    step("confirmation email arrived", true, `"${msg.subject || "(no subject)"}"`);
  } else {
    step("confirmation email arrived", true, "skipped (AGENTMAIL_API_KEY not set)");
  }

  if (FORCE_FAIL) {
    step("forced failure", false, "CANARY_FORCE_FAIL is set (alert drill)");
    throw new CanaryFailure("forced failure (alert drill)");
  }
}

let exitCode = 0;
try {
  await main();
  summary.ok = true;
} catch (error) {
  summary.failure = error instanceof Error ? error.message : String(error);
  exitCode = error instanceof CanaryFailure ? 1 : 2;
  console.error(`Canary failed: ${summary.failure}`);
} finally {
  if (SERVICE_KEY) {
    try {
      summary.cleanup = await cleanup();
      const clean = summary.cleanup.remaining.length === 0;
      step("cleanup: canary account deleted", clean,
        `${summary.cleanup.deleted.length} deleted, ${summary.cleanup.remaining.length} remaining`);
      if (!clean) {
        summary.ok = false;
        summary.failure ||= "canary account could not be deleted";
        exitCode ||= 1;
      }
    } catch (error) {
      step("cleanup: canary account deleted", false, error.message);
      summary.ok = false;
      summary.failure ||= `cleanup failed: ${error.message}`;
      exitCode ||= 2;
    }
  }
  summary.finishedAt = new Date().toISOString();
  if (SUMMARY_FILE) writeFileSync(SUMMARY_FILE, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(summary.ok ? "Signup canary: OK" : "Signup canary: FAILED");
  process.exit(exitCode);
}
