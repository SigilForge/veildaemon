import Link from "next/link";
import { RIGHTS_PRICE_CENTS, RIGHTS_PRICE_LABEL } from "@/lib/rights/schema";

type Props = {
  title: string;
  action: (formData: FormData) => Promise<void>;
  submit: string;
  error?: string;
  sent?: boolean;
  verified?: boolean;
  email?: string;
  reset?: boolean;
  signup?: boolean;
  updatePassword?: boolean;
  next?: string;
  /** Render as a <section> fragment (no page eyebrow/lede) for embedding beside other content, e.g. the portal page. */
  embedded?: boolean;
};

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Turn the raw `error` query value into something a person can act on.
 * Some failure paths (notably auth redirects bounced through Supabase and
 * weak in-app webviews) can deliver a bare "{}" or another serialized
 * object instead of a message; never show that to the user.
 */
function readableError(error?: string) {
  if (!error) return undefined;
  if (error === "terms") return "Accept the terms to create an account.";
  const trimmed = error.trim();
  if (
    !trimmed ||
    trimmed === "{}" ||
    trimmed === "[]" ||
    trimmed === "[object Object]" ||
    trimmed.startsWith("{")
  ) {
    return "We couldn't reach the sign-in service just now. Try again in a moment. If you already created an account, try signing in, or use Reset password below.";
  }
  return error;
}

export function AuthForm({ title, action, submit, error, sent, verified, email, reset, signup, updatePassword, next, embedded }: Props) {
  const rightsPreservation = next === "/rights/create" || next === "/account/rights";
  const bookPurchase = next === "/book-one" && !reset && !updatePassword;
  const rightsPrice = `${money(RIGHTS_PRICE_CENTS)} ${RIGHTS_PRICE_LABEL}`;
  const Wrapper = embedded ? "section" : "main";
  const shownError = readableError(error);

  return (
    <Wrapper className={embedded ? "auth-embed" : "page"}>
      {embedded ? null : <p className="eyebrow">Account</p>}
      <h1 className={embedded ? "auth-embed-title" : "page-title"}>
        {bookPurchase ? (signup ? "Create your book account" : "Sign in for Book One") : title}
      </h1>
      {embedded ? null : (
        <p className="lede">
          {bookPurchase
            ? "CradlePoint: VeilSight · $9.99 digital bundle. Your free account keeps your PDF, EPUB, MOBI, and wallpapers available after purchase. Sign in or create an account to continue to checkout."
            : signup
            ? rightsPreservation
              ? `Create a free account to preserve permanent, timestamped Registry records at the ${rightsPrice}. Authentication unlocks Creator Dossier generation, versioned evidence, and long-term record management.`
              : "Create a free SigilForge account: connected play, Book One, Creator Rights, and QR & links, all on one identity."
            : reset
              ? "We will email a reset link if the address is on file."
              : updatePassword
                ? "Choose a new password for this account."
                : rightsPreservation
                  ? `Sign in to preserve a permanent, timestamped Registry record at the ${rightsPrice}, generate your Creator Dossier, and maintain versioned evidence over time. A single one-time Registry license covers the lifetime of this Creator Rights Record with no recurring subscription fees.`
                  : "Sign in to your SigilForge identity: connected play, Book One, Creator Rights, QR & links, and account."}
        </p>
      )}
      {!embedded && bookPurchase ? <p><Link href="https://veildaemon.app/studio/shelf/book-one/" target="_blank" rel="noopener noreferrer">View the book and included formats</Link></p> : null}
      {verified ? (
        <p className="success" role="status">
          ✓ Email address confirmed successfully! Sign in below to continue.
        </p>
      ) : null}
      {sent && reset ? (
        <p className="notice" role="status">
          ✓ If that address has an account, a reset link is on its way. Open it in this same browser to choose a new password. Check spam if it hasn&apos;t arrived in a few minutes.
        </p>
      ) : null}
      {sent && !reset ? (
        <p className="notice" role="status">
          ✓ Account created! We sent a confirmation link to <strong>{email || "your email address"}</strong>. Please check your inbox and click the link to activate your account.
        </p>
      ) : null}
      {shownError ? <p className="error" role="alert">{shownError}</p> : null}
      <form className="form panel" action={action}>
        {next ? <input name="next" type="hidden" value={next} /> : null}
        {!updatePassword ? (
          <label>
            Email
            <input name="email" type="email" autoComplete="email" required />
          </label>
        ) : null}
        {!reset ? (
          <label>
            Password
            <input name="password" type="password" minLength={8} autoComplete={signup ? "new-password" : "current-password"} required />
          </label>
        ) : null}
        {signup ? (
          <>
            <label>
              <span>
                <input name="terms" type="checkbox" required /> I agree not to use VeilLink for phishing, malware,
                impersonation, spam, or illegal content.
              </span>
            </label>
            <label>
              <span>
                <input name="email_list" type="checkbox" /> Add me to the SigilForge email list.
              </span>
            </label>
          </>
        ) : null}
        <button type="submit">{submit}</button>
        <p className="muted">
          {signup ? (
            <Link href={next && next !== "/home" ? `/login?next=${encodeURIComponent(next)}` : "/"}>Already have an account?</Link>
          ) : (
            <>
              <Link href="/reset">Reset password</Link>
              {bookPurchase ? <> · <Link href="/signup?next=%2Fbook-one">Create a free account to buy the book</Link></> : null}
              {rightsPreservation ? (
                <>
                  {" · "}
                  <Link href={`/signup?next=${encodeURIComponent(next || "/rights/create")}`}>Create account to preserve a record</Link>
                </>
              ) : null}
            </>
          )}
        </p>
        {signup ? (
          <p className="muted">
            By creating an account, you agree to our{" "}
            <Link href="https://veildaemon.app/terms/" target="_blank" rel="noopener noreferrer">Terms of Service</Link>{" "}
            and{" "}
            <Link href="https://veildaemon.app/privacy/" target="_blank" rel="noopener noreferrer">Privacy Policy</Link>.
          </p>
        ) : null}
      </form>
    </Wrapper>
  );
}
