"use server";

import { redirect } from "next/navigation";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { run } from "@/lib/actions/result";
import { AppError } from "@/lib/errors";
import {
  consumeChallenge,
  createSession,
  destroySession,
  getMfaUserId,
  getSession,
  requestContext,
  setChallenge,
  startMfa,
} from "@/lib/auth/session";
import {
  mfaOptions,
  needsSetup,
  passkeyAuthOptions,
  passwordLogin,
  setupOwner,
  verifyPasskeyLogin,
  verifyTotpLogin,
} from "@/lib/services/users";
import { audit } from "@/lib/services/audit";

export async function setupAction(input: { username: string; password: string; setupToken?: string }) {
  const res = await run(async () => {
    if (!(await needsSetup())) throw new AppError("conflict", "Setup has already been completed");
    const { ip } = await requestContext();
    const user = await setupOwner(input, ip);
    await createSession(user);
  });
  if (res.ok) redirect("/dashboard");
  return res;
}

export async function loginAction(input: { username: string; password: string }) {
  const res = await run(async () => {
    const { ip } = await requestContext();
    const result = await passwordLogin(input.username, input.password, ip);
    if (result.status === "mfa") {
      await startMfa(result.user.id);
      return "mfa" as const;
    }
    await createSession(result.user);
    return "ok" as const;
  });
  if (res.ok) redirect(res.data === "mfa" ? "/login/verify" : "/dashboard");
  return res;
}

async function requireMfaUser() {
  const userId = await getMfaUserId();
  if (!userId) throw new AppError("unauthorized", "Your sign-in attempt expired. Please sign in again.");
  return userId;
}

export async function mfaOptionsAction() {
  return run(async () => mfaOptions(await requireMfaUser()));
}

export async function verifyTotpAction(code: string) {
  const res = await run(async () => {
    const userId = await requireMfaUser();
    const { ip } = await requestContext();
    const user = await verifyTotpLogin(userId, code, ip);
    await createSession(user);
  });
  if (res.ok) redirect("/dashboard");
  return res;
}

export async function passkeyLoginOptionsAction() {
  return run(async () => {
    const userId = await requireMfaUser();
    const { rpID } = await requestContext();
    const options = await passkeyAuthOptions(userId, rpID);
    await setChallenge(options.challenge, "authenticate", userId);
    return options;
  });
}

export async function passkeyLoginVerifyAction(response: AuthenticationResponseJSON) {
  const res = await run(async () => {
    const userId = await requireMfaUser();
    const challenge = await consumeChallenge("authenticate", userId);
    if (!challenge) throw new AppError("unauthorized", "Passkey challenge expired. Try again.");
    const ctx = await requestContext();
    const user = await verifyPasskeyLogin(userId, response, challenge, ctx);
    await createSession(user);
  });
  if (res.ok) redirect("/dashboard");
  return res;
}

export async function logoutAction() {
  const s = await getSession();
  if (s) {
    const { ip } = await requestContext();
    await audit(s.principal, "auth.logout", s.user.username, null, ip);
  }
  await destroySession();
  redirect("/login");
}
