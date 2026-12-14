/**
 * Turn a Supabase Auth error into a message a person can act on.
 *
 * Supabase returns terse API strings ("Invalid login credentials") and, when
 * the request itself fails (network drop, non-JSON upstream response), an
 * AuthRetryableFetchError whose message is a serialized empty object: "{}".
 * That "{}" is what reached users as bracketed text in the error banner.
 *
 * Wrong password and unknown email deliberately share one message: Supabase
 * does not distinguish them, and telling them apart would let anyone probe
 * which addresses hold accounts.
 */
export type AuthErrorContext = "login" | "signup" | "reset" | "update";

type AuthErrorLike = {
  code?: string | null;
  message?: string | null;
  status?: number | null;
  name?: string | null;
};

const UNREACHABLE =
  "We couldn't reach the sign-in service just now. Check your connection and try again in a moment.";

export function authErrorMessage(error: AuthErrorLike | null | undefined, context: AuthErrorContext): string {
  const code = String(error?.code || "").trim();
  const message = String(error?.message || "").trim();
  const lower = message.toLowerCase();
  const status = Number(error?.status || 0);

  if (code === "invalid_credentials" || lower === "invalid login credentials") {
    return "That email and password don't match an account. Check both and try again, or use Reset password below.";
  }
  if (code === "email_not_confirmed" || lower === "email not confirmed") {
    return "This email address hasn't been confirmed yet. Open the confirmation link we emailed you, then sign in.";
  }
  if (code === "user_already_exists" || code === "email_exists" || lower === "user already registered") {
    return "An account with this email already exists. Sign in instead, or use Reset password if you've forgotten it.";
  }
  if (code === "weak_password") {
    return "That password is too weak. Use at least 8 characters and mix letters, numbers, or symbols.";
  }
  if (code === "same_password") {
    return "Your new password has to be different from your current one.";
  }
  if (
    status === 429 ||
    code === "over_request_rate_limit" ||
    code === "over_email_send_rate_limit" ||
    lower.includes("rate limit")
  ) {
    return "Too many attempts in a short time. Wait a few minutes and try again.";
  }
  if (
    context === "update" &&
    (code === "session_not_found" || code === "session_expired" || lower.includes("auth session missing"))
  ) {
    return "This reset link has expired, was already used, or was opened in a different browser. Request a new one with Reset password below.";
  }
  if (
    error?.name === "AuthRetryableFetchError" ||
    !message ||
    message === "{}" ||
    message === "[]" ||
    message === "[object Object]" ||
    message.startsWith("{")
  ) {
    return UNREACHABLE;
  }
  return message;
}
