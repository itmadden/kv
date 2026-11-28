import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { getSessionKey } from "./crypto";
import { roleScopes } from "./scopes";
import { tables, type UserRecord } from "@/lib/store/schema";
import { env } from "@/lib/env";
import type { Principal } from "./principal";

export const SESSION_COOKIE = "kv_session";
export const MFA_COOKIE = "kv_mfa";
export const CHALLENGE_COOKIE = "kv_challenge";
export const TOTP_SETUP_COOKIE = "kv_totp_setup";

const SESSION_TTL_S = 7 * 24 * 3600;
const MFA_TTL_S = 10 * 60;
const CHALLENGE_TTL_S = 5 * 60;

type TokenType = "session" | "mfa" | "challenge" | "totp-setup";

async function sign(payload: JWTPayload, typ: TokenType, ttlS: number): Promise<string> {
  return new SignJWT({ ...payload, typ })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlS)
    .sign(getSessionKey());
}

async function verify<T extends JWTPayload>(token: string | undefined, typ: TokenType): Promise<T | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSessionKey(), { algorithms: ["HS256"] });
    if (payload.typ !== typ) return null;
    return payload as T;
  } catch {
    return null;
  }
}

async function setCookie(name: string, value: string, maxAge: number) {
  (await cookies()).set(name, value, {
    httpOnly: true,
    secure: env.isProd,
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

async function clearCookie(name: string) {
  (await cookies()).delete(name);
}

// ------------------------------------------------------------------ session

export async function createSession(user: UserRecord) {
  await setCookie(
    SESSION_COOKIE,
    await sign({ sub: user.id, sv: user.session_version }, "session", SESSION_TTL_S),
    SESSION_TTL_S,
  );
  await clearCookie(MFA_COOKIE);
}

export async function destroySession() {
  await clearCookie(SESSION_COOKIE);
  await clearCookie(MFA_COOKIE);
}

export interface SessionUser {
  user: UserRecord;
  principal: Principal;
}

/** Validates the session cookie against the (cached) users table. Deduped per request. */
export const getSession = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const payload = await verify<{ sub: string; sv: number }>(token, "session");
  if (!payload) return null;
  const t = await tables();
  const user = await t.users.get(payload.sub);
  if (!user || user.session_version !== payload.sv) return null;
  return {
    user,
    principal: { kind: "user", id: user.id, username: user.username, role: user.role, scopes: roleScopes(user.role) },
  };
});

/** For pages/actions: returns the session or redirects to /login. */
export async function requireSession(opts: { allowPasswordChange?: boolean } = {}): Promise<SessionUser> {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.user.must_change_password && !opts.allowPasswordChange) redirect("/account?force=password");
  if (env.require2fa && !opts.allowPasswordChange && !s.user.totp_enabled) {
    const t = await tables();
    const pk = await t.passkeys.find((p) => p.user_id === s.user.id);
    if (!pk) redirect("/account?force=2fa");
  }
  return s;
}

// ---------------------------------------------------------------------- mfa

export async function startMfa(userId: string) {
  await setCookie(MFA_COOKIE, await sign({ sub: userId }, "mfa", MFA_TTL_S), MFA_TTL_S);
}

export async function getMfaUserId(): Promise<string | null> {
  const p = await verify<{ sub: string }>((await cookies()).get(MFA_COOKIE)?.value, "mfa");
  return p?.sub ?? null;
}

// --------------------------------------------------------- webauthn challenge

export async function setChallenge(challenge: string, purpose: "register" | "authenticate", userId: string) {
  await setCookie(
    CHALLENGE_COOKIE,
    await sign({ challenge, purpose, sub: userId }, "challenge", CHALLENGE_TTL_S),
    CHALLENGE_TTL_S,
  );
}

export async function consumeChallenge(purpose: "register" | "authenticate", userId: string): Promise<string | null> {
  const p = await verify<{ challenge: string; purpose: string; sub: string }>(
    (await cookies()).get(CHALLENGE_COOKIE)?.value,
    "challenge",
  );
  await clearCookie(CHALLENGE_COOKIE);
  if (!p || p.purpose !== purpose || p.sub !== userId) return null;
  return p.challenge;
}

// ------------------------------------------------------------- totp setup

export async function setPendingTotp(userId: string, encryptedSecret: string) {
  await setCookie(TOTP_SETUP_COOKIE, await sign({ sub: userId, s: encryptedSecret }, "totp-setup", 15 * 60), 15 * 60);
}

export async function getPendingTotp(userId: string): Promise<string | null> {
  const p = await verify<{ sub: string; s: string }>((await cookies()).get(TOTP_SETUP_COOKIE)?.value, "totp-setup");
  if (!p || p.sub !== userId) return null;
  return p.s;
}

export async function clearPendingTotp() {
  await clearCookie(TOTP_SETUP_COOKIE);
}

// ---------------------------------------------------------- request context

export async function requestContext() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "";
  let origin = `${proto}://${host}`;
  let rpID = host.split(":")[0];
  if (env.appUrl) {
    const u = new URL(env.appUrl);
    origin = u.origin;
    rpID = u.hostname;
  }
  return { ip, origin, rpID };
}
