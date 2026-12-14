import { beforeEach, describe, expect, it, vi } from "vitest";
import { authReturnTarget } from "@/lib/config";

const { signInWithPassword } = vi.hoisted(() => ({ signInWithPassword: vi.fn() }));
vi.mock("@/lib/supabase", () => ({
  getSupabaseServerClient: async () => ({ auth: { signInWithPassword } }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
}));
import { login } from "@/app/(auth)/actions";

describe("VeilLink login intent", () => {
  beforeEach(() => signInWithPassword.mockResolvedValue({ error: null }));

  it.each([
    ["", "/home"],
    ["/home", "/home"],
    ["/book-one", "/book-one"],
    ["/rights/create", "/rights/create"],
    ["/account/rights", "/account/rights"],
    ["/dashboard", "/dashboard"],
    ["https://veildaemon.app/operator/", "https://veildaemon.app/operator/"],
    ["https://veildaemon.app/handler/live/?case=viridian", "https://veildaemon.app/handler/live/?case=viridian"],
  ])("returns %s to %s after successful authentication", async (next, expected) => {
    const form = new FormData();
    form.set("email", "routing@example.com");
    form.set("password", "test-password");
    form.set("next", next);
    expect(authReturnTarget(next)).toBe(expected);
    await expect(login(form)).rejects.toThrow(`redirect:${expected}`);
    expect(signInWithPassword).toHaveBeenCalledWith({ email: "routing@example.com", password: "test-password" });
  });

  it.each(["/home", "/book-one", "/rights/create", "/dashboard"])(
    "keeps failed authentication in its original intent: %s", async (next) => {
      signInWithPassword.mockResolvedValue({ error: { message: "Invalid credentials" } });
      const form = new FormData();
      form.set("next", next);
      const path = next === "/home" ? "/" : "/login";
      await expect(login(form)).rejects.toThrow(
        `redirect:${path}?error=Invalid%20credentials&next=${encodeURIComponent(next)}`,
      );
    },
  );
});

describe("VeilLink auth error messages", () => {
  it("explains a wrong password or unknown account without saying which", async () => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    const msg = authErrorMessage({ code: "invalid_credentials", message: "Invalid login credentials", status: 400 }, "login");
    expect(msg).toMatch(/don't match an account/);
    expect(msg).toMatch(/Reset password/);
  });

  it("tells unconfirmed accounts to use the confirmation email", async () => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    expect(authErrorMessage({ code: "email_not_confirmed", message: "Email not confirmed" }, "login")).toMatch(/confirmation link/);
  });

  it.each(["{}", "[]", "[object Object]", "", '{"x":1}'])("never surfaces a serialized object (%j)", async (raw) => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    const msg = authErrorMessage({ message: raw, status: 0, name: "AuthRetryableFetchError" }, "login");
    expect(msg).not.toMatch(/[{}[\]]/);
    expect(msg).toMatch(/couldn't reach/);
  });

  it("turns a missing recovery session into a request-a-new-link message", async () => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    expect(authErrorMessage({ name: "AuthSessionMissingError", message: "Auth session missing!", status: 400 }, "update")).toMatch(/reset link has expired/);
  });

  it("maps a real Supabase wrong-password response through the login action", async () => {
    signInWithPassword.mockResolvedValue({ error: { code: "invalid_credentials", message: "Invalid login credentials", status: 400 } });
    const form = new FormData();
    form.set("next", "/dashboard");
    await expect(login(form)).rejects.toThrow(/redirect:\/login\?error=That%20email%20and%20password/);
  });
});

describe("VeilLink auth service failures", () => {
  it("says the confirmation email failed when signup gets a 5xx", async () => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    const msg = authErrorMessage({ name: "AuthRetryableFetchError", message: "{}", status: 500 }, "signup");
    expect(msg).toMatch(/couldn't send the confirmation email/);
    expect(msg).not.toMatch(/connection/);
  });

  it("says the reset email failed when reset gets a 5xx", async () => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    expect(authErrorMessage({ name: "AuthRetryableFetchError", message: "{}", status: 500 }, "reset")).toMatch(/couldn't send the reset email/);
  });

  it("keeps the connection message for a real network failure (status 0)", async () => {
    const { authErrorMessage } = await import("@/lib/auth-errors");
    expect(authErrorMessage({ name: "AuthRetryableFetchError", message: "{}", status: 0 }, "signup")).toMatch(/couldn't reach/);
  });
});
