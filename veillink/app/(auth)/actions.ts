"use server";

import { redirect } from "next/navigation";
import { getSupabaseServerClient } from "@/lib/supabase";
import { authRedirectUrl, authReturnTarget } from "@/lib/config";
import { authErrorMessage } from "@/lib/auth-errors";

function field(formData: FormData, name: string) {
  return String(formData.get(name) || "").trim();
}

export async function signUp(formData: FormData) {
  const supabase = await getSupabaseServerClient();
  const email = field(formData, "email");
  const password = field(formData, "password");
  const next = authReturnTarget(field(formData, "next"));
  const accepted = formData.get("terms") === "on";
  if (!accepted) redirect(`/signup?error=terms&next=${encodeURIComponent(next)}`);
  const emailListOptIn = formData.get("email_list") === "on";
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: authRedirectUrl("/auth/confirm", { next }),
      data: { email_list_opt_in: emailListOptIn },
    },
  });
  if (error) redirect(`/signup?error=${encodeURIComponent(authErrorMessage(error, "signup"))}&next=${encodeURIComponent(next)}`);
  if (!data.session) {
    redirect(`/login?sent=1&email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`);
  }
  redirect(next);
}

export async function login(formData: FormData) {
  const supabase = await getSupabaseServerClient();
  const next = authReturnTarget(field(formData, "next"));
  const { error } = await supabase.auth.signInWithPassword({
    email: field(formData, "email"),
    password: field(formData, "password"),
  });
  if (error) {
    const loginPath = next === "/home" ? "/" : "/login";
    redirect(`${loginPath}?error=${encodeURIComponent(authErrorMessage(error, "login"))}&next=${encodeURIComponent(next)}`);
  }
  redirect(next);
}

export async function logout() {
  const supabase = await getSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/");
}

export async function resetPassword(formData: FormData) {
  const supabase = await getSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(field(formData, "email"), {
    // The reset link carries a one-time code (PKCE) or token_hash. /auth/confirm
    // exchanges it for a session before sending the person on to choose a new
    // password; /update-password on its own cannot.
    redirectTo: authRedirectUrl("/auth/confirm", { next: "/update-password" }),
  });
  if (error) redirect(`/reset?error=${encodeURIComponent(authErrorMessage(error, "reset"))}`);
  redirect("/reset?sent=1");
}

export async function updatePassword(formData: FormData) {
  const supabase = await getSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password: field(formData, "password") });
  if (error) redirect(`/update-password?error=${encodeURIComponent(authErrorMessage(error, "update"))}`);
  redirect("/dashboard");
}
