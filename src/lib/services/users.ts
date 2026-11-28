import "server-only";
import { z } from "zod";
import * as OTPAuth from "otpauth";
import QRCode from "qrcode";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { tables, type PasskeyRecord, type Role, type UserRecord } from "@/lib/store/schema";
import { AppError } from "@/lib/errors";
import {
  decrypt,
  encrypt,
  getDummyHash,
  hashPassword,
  newId,
  randomString,
  safeEqual,
  sha256,
  verifyPassword,
} from "@/lib/auth/crypto";
import { env } from "@/lib/env";
import type { Principal } from "@/lib/auth/principal";
import { requireGlobal } from "./authz";
import { audit } from "./audit";

export const APP_NAME = "SheetKV";

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{3,32}$/, "3–32 characters: letters, digits, '.', '_' or '-'");
export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(200, "Use at most 200 characters");
export const roleSchema = z.enum(["owner", "admin", "viewer"]);

const MAX_FAILED = 10;
const LOCK_MS = 15 * 60_000;

// In-memory per-IP limiter (per instance) as a first line of defence.
const g = globalThis as unknown as { __kvLoginIp?: Map<string, { n: number; reset: number }> };
const ipAttempts = (g.__kvLoginIp ??= new Map());
function checkIp(ip: string) {
  if (!ip) return;
  const now = Date.now();
  const e = ipAttempts.get(ip);
  if (!e || e.reset < now) {
    ipAttempts.set(ip, { n: 1, reset: now + 10 * 60_000 });
    return;
  }
  e.n++;
  if (e.n > 30) throw new AppError("rate_limited", "Too many sign-in attempts. Try again in a few minutes.");
}

export interface PublicUser {
  id: string;
  username: string;
  role: Role;
  totpEnabled: boolean;
  passkeyCount: number;
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  locked: boolean;
}

async function toPublic(u: UserRecord): Promise<PublicUser> {
  const t = await tables();
  const pks = await t.passkeys.all();
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    totpEnabled: u.totp_enabled,
    passkeyCount: pks.filter((p) => p.user_id === u.id).length,
    mustChangePassword: u.must_change_password,
    createdAt: u.created_at,
    lastLoginAt: u.last_login_at || null,
    locked: !!u.locked_until && Date.parse(u.locked_until) > Date.now(),
  };
}

function blankUser(username: string, passwordHash: string, role: Role, mustChange: boolean): UserRecord {
  const now = new Date().toISOString();
  return {
    id: newId("usr_"),
    username,
    password_hash: passwordHash,
    role,
    totp_secret: "",
    totp_enabled: false,
    totp_last_step: 0,
    recovery_codes: null,
    failed_attempts: 0,
    locked_until: "",
    session_version: 1,
    must_change_password: mustChange,
    created_at: now,
    updated_at: now,
    last_login_at: "",
  };
}

// --------------------------------------------------------------------- setup

export async function needsSetup(): Promise<boolean> {
  const t = await tables();
  return (await t.users.all()).length === 0;
}

export async function setupOwner(input: { username: string; password: string; setupToken?: string }, ip?: string) {
  if (env.setupToken && !safeEqual(input.setupToken ?? "", env.setupToken)) {
    throw new AppError("forbidden", "Invalid setup token");
  }
  const username = usernameSchema.parse(input.username);
  const password = passwordSchema.parse(input.password);
  const t = await tables();
  const user = blankUser(username, await hashPassword(password), "owner", false);
  await t.users.insert(user, (rows) => {
    if (rows.length > 0) throw new AppError("conflict", "Setup has already been completed");
  });
  await audit(`user:${username}`, "setup.owner_created", username, null, ip);
  return user;
}

// --------------------------------------------------------------------- login

export type LoginResult = { status: "ok"; user: UserRecord } | { status: "mfa"; user: UserRecord };

export async function passwordLogin(usernameRaw: string, password: string, ip: string): Promise<LoginResult> {
  checkIp(ip);
  const username = usernameRaw.trim().toLowerCase();
  const t = await tables();
  const user = await t.users.find((u) => u.username === username, { fresh: true });
  if (!user) {
    await verifyPassword(password, await getDummyHash());
    throw new AppError("unauthorized", "Invalid username or password");
  }
  if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
    throw new AppError("rate_limited", "Account temporarily locked after too many failed attempts. Try again later.");
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    const failed = user.failed_attempts + 1;
    await t.users.update(user.id, {
      failed_attempts: failed >= MAX_FAILED ? 0 : failed,
      locked_until: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MS).toISOString() : user.locked_until,
    });
    await audit(`user:${username}`, "auth.login_failed", username, { reason: "password" }, ip);
    throw new AppError("unauthorized", "Invalid username or password");
  }
  const hasPasskey = !!(await t.passkeys.find((p) => p.user_id === user.id, { fresh: true }));
  if (user.totp_enabled || hasPasskey) return { status: "mfa", user };
  return { status: "ok", user: await completeLogin(user, ip, "password") };
}

export async function completeLogin(user: UserRecord, ip: string, method: string, extra: Partial<UserRecord> = {}) {
  const t = await tables();
  const next = await t.users.update(user.id, {
    failed_attempts: 0,
    locked_until: "",
    last_login_at: new Date().toISOString(),
    ...extra,
  });
  await audit(`user:${user.username}`, "auth.login", user.username, { method }, ip);
  return next ?? user;
}

export async function mfaOptions(userId: string) {
  const t = await tables();
  const user = await t.users.get(userId, { fresh: true });
  if (!user) throw new AppError("unauthorized", "Session expired");
  const passkeys = (await t.passkeys.all({ fresh: true })).filter((p) => p.user_id === userId);
  return { totp: user.totp_enabled, passkeys: passkeys.length > 0, recovery: (user.recovery_codes ?? []).length > 0 };
}

function totpFor(user: UserRecord, secretBase32: string) {
  return new OTPAuth.TOTP({
    issuer: APP_NAME,
    label: user.username,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export async function verifyTotpLogin(userId: string, code: string, ip: string) {
  const t = await tables();
  const user = await t.users.get(userId, { fresh: true });
  if (!user || !user.totp_enabled) throw new AppError("unauthorized", "TOTP is not enabled");
  const clean = code.replace(/\s+/g, "");
  if (/^\d{6}$/.test(clean)) {
    const totp = totpFor(user, decrypt(user.totp_secret));
    const delta = totp.validate({ token: clean, window: 1 });
    if (delta !== null) {
      const step = Math.floor(Date.now() / 1000 / 30) + delta;
      if (step <= user.totp_last_step) throw new AppError("unauthorized", "This code has already been used");
      return completeLogin(user, ip, "totp", { totp_last_step: step });
    }
  } else {
    // Recovery code
    const hash = sha256(clean.toLowerCase());
    const codes = user.recovery_codes ?? [];
    if (codes.includes(hash)) {
      await audit(`user:${user.username}`, "auth.recovery_code_used", user.username, { remaining: codes.length - 1 }, ip);
      return completeLogin(user, ip, "recovery-code", { recovery_codes: codes.filter((c) => c !== hash) });
    }
  }
  await audit(`user:${user.username}`, "auth.login_failed", user.username, { reason: "totp" }, ip);
  throw new AppError("unauthorized", "Invalid code");
}

export async function passkeyAuthOptions(userId: string, rpID: string) {
  const t = await tables();
  const passkeys = (await t.passkeys.all({ fresh: true })).filter((p) => p.user_id === userId);
  if (!passkeys.length) throw new AppError("bad_request", "No passkeys registered");
  return generateAuthenticationOptions({
    rpID,
    userVerification: "preferred",
    allowCredentials: passkeys.map((p) => ({ id: p.credential_id, transports: (p.transports ?? undefined) as never })),
  });
}

export async function verifyPasskeyLogin(
  userId: string,
  response: AuthenticationResponseJSON,
  expectedChallenge: string,
  ctx: { origin: string; rpID: string; ip: string },
) {
  const t = await tables();
  const user = await t.users.get(userId, { fresh: true });
  if (!user) throw new AppError("unauthorized", "Session expired");
  const pk = await t.passkeys.find((p) => p.user_id === userId && p.credential_id === response.id, { fresh: true });
  if (!pk) throw new AppError("unauthorized", "Unknown passkey");
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: ctx.origin,
    expectedRPID: ctx.rpID,
    credential: {
      id: pk.credential_id,
      publicKey: new Uint8Array(Buffer.from(pk.public_key, "base64url")),
      counter: pk.counter,
      transports: pk.transports ?? undefined,
    },
  }).catch((e: Error) => {
    throw new AppError("unauthorized", `Passkey verification failed: ${e.message}`);
  });
  if (!v.verified) throw new AppError("unauthorized", "Passkey verification failed");
  await t.passkeys.update(pk.id, {
    counter: v.authenticationInfo.newCounter,
    last_used_at: new Date().toISOString(),
  });
  return completeLogin(user, ctx.ip, "passkey");
}

// ------------------------------------------------------------------ account

export async function changePassword(user: UserRecord, current: string, next: string, ip: string) {
  passwordSchema.parse(next);
  if (!(await verifyPassword(current, user.password_hash))) {
    throw new AppError("unauthorized", "Current password is incorrect");
  }
  const t = await tables();
  const updated = await t.users.update(user.id, {
    password_hash: await hashPassword(next),
    must_change_password: false,
    session_version: user.session_version + 1,
    updated_at: new Date().toISOString(),
  });
  await audit(`user:${user.username}`, "account.password_changed", user.username, null, ip);
  return updated!;
}

export async function beginTotpSetup(user: UserRecord) {
  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = totpFor(user, secret.base32);
  const uri = totp.toString();
  const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
  return { secret: secret.base32, uri, qr, encrypted: encrypt(secret.base32) };
}

function makeRecoveryCodes() {
  const codes = Array.from({ length: 10 }, () => {
    const s = randomString(10, "abcdefghjkmnpqrstuvwxyz23456789");
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
  return { codes, hashes: codes.map((c) => sha256(c)) };
}

export async function confirmTotpSetup(user: UserRecord, encryptedSecret: string, code: string, ip: string) {
  const secret = decrypt(encryptedSecret);
  const delta = totpFor(user, secret).validate({ token: code.replace(/\s+/g, ""), window: 1 });
  if (delta === null) throw new AppError("bad_request", "That code didn't match. Check your device's clock and try again.");
  const { codes, hashes } = makeRecoveryCodes();
  const t = await tables();
  await t.users.update(user.id, {
    totp_secret: encryptedSecret,
    totp_enabled: true,
    totp_last_step: Math.floor(Date.now() / 1000 / 30) + delta,
    recovery_codes: hashes,
    updated_at: new Date().toISOString(),
  });
  await audit(`user:${user.username}`, "account.totp_enabled", user.username, null, ip);
  return codes;
}

export async function disableTotp(user: UserRecord, password: string, ip: string) {
  if (!(await verifyPassword(password, user.password_hash))) throw new AppError("unauthorized", "Password is incorrect");
  const t = await tables();
  await t.users.update(user.id, { totp_secret: "", totp_enabled: false, recovery_codes: null });
  await audit(`user:${user.username}`, "account.totp_disabled", user.username, null, ip);
}

export async function regenerateRecoveryCodes(user: UserRecord, ip: string) {
  if (!user.totp_enabled) throw new AppError("bad_request", "Enable TOTP first");
  const { codes, hashes } = makeRecoveryCodes();
  const t = await tables();
  await t.users.update(user.id, { recovery_codes: hashes });
  await audit(`user:${user.username}`, "account.recovery_codes_regenerated", user.username, null, ip);
  return codes;
}

export async function listPasskeys(userId: string): Promise<PasskeyRecord[]> {
  const t = await tables();
  return (await t.passkeys.all({ fresh: true })).filter((p) => p.user_id === userId);
}

export async function passkeyRegistrationOptions(user: UserRecord, rpID: string) {
  const existing = await listPasskeys(user.id);
  return generateRegistrationOptions({
    rpName: APP_NAME,
    rpID,
    userName: user.username,
    userID: new TextEncoder().encode(user.id),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports ?? undefined })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
}

export async function verifyPasskeyRegistration(
  user: UserRecord,
  response: RegistrationResponseJSON,
  expectedChallenge: string,
  name: string,
  ctx: { origin: string; rpID: string; ip: string },
) {
  const v = await verifyRegistrationResponse({
    response,
    expectedChallenge,
    expectedOrigin: ctx.origin,
    expectedRPID: ctx.rpID,
    requireUserVerification: false,
  }).catch((e: Error) => {
    throw new AppError("bad_request", `Passkey registration failed: ${e.message}`);
  });
  if (!v.verified) throw new AppError("bad_request", "Passkey registration failed");
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  const t = await tables();
  const rec: PasskeyRecord = {
    id: newId("pk_"),
    user_id: user.id,
    credential_id: credential.id,
    public_key: Buffer.from(credential.publicKey).toString("base64url"),
    counter: credential.counter,
    transports: credential.transports ?? response.response.transports ?? null,
    device_type: credentialDeviceType,
    backed_up: credentialBackedUp,
    name: name.trim().slice(0, 60) || "Passkey",
    created_at: new Date().toISOString(),
    last_used_at: "",
  };
  await t.passkeys.insert(rec);
  await audit(`user:${user.username}`, "account.passkey_added", user.username, { name: rec.name }, ctx.ip);
  return rec;
}

export async function deletePasskey(user: UserRecord, passkeyId: string, ip: string) {
  const t = await tables();
  const pk = await t.passkeys.get(passkeyId, { fresh: true });
  if (!pk || pk.user_id !== user.id) throw new AppError("not_found", "Passkey not found");
  await t.passkeys.remove(passkeyId);
  await audit(`user:${user.username}`, "account.passkey_removed", user.username, { name: pk.name }, ip);
}

export async function signOutEverywhere(user: UserRecord, ip: string) {
  const t = await tables();
  await t.users.update(user.id, { session_version: user.session_version + 1 });
  await audit(`user:${user.username}`, "account.signed_out_everywhere", user.username, null, ip);
}

// ------------------------------------------------------------ user management

export async function listUsers(p: Principal): Promise<PublicUser[]> {
  requireGlobal(p, "users:read");
  const t = await tables();
  const users = await t.users.all({ fresh: true });
  return Promise.all(users.sort((a, b) => a.username.localeCompare(b.username)).map(toPublic));
}

export async function createUser(
  p: Principal,
  input: { username: string; role: Role; password?: string },
  ip: string,
): Promise<{ user: PublicUser; temporaryPassword: string }> {
  requireGlobal(p, "users:write");
  const username = usernameSchema.parse(input.username);
  const role = roleSchema.parse(input.role);
  const temporaryPassword = input.password ? passwordSchema.parse(input.password) : randomString(16);
  const t = await tables();
  const user = blankUser(username, await hashPassword(temporaryPassword), role, true);
  await t.users.insert(user, (rows) => {
    if (rows.some((r) => r.username === username)) throw new AppError("already_exists", "That username is taken");
  });
  await audit(p, "user.create", username, { role }, ip);
  return { user: await toPublic(user), temporaryPassword };
}

async function ensureAnotherOwner(target: UserRecord) {
  const t = await tables();
  const owners = (await t.users.all({ fresh: true })).filter((u) => u.role === "owner" && u.id !== target.id);
  if (!owners.length) throw new AppError("conflict", "There must always be at least one owner");
}

export async function updateUserRole(p: Principal, userId: string, role: Role, ip: string) {
  requireGlobal(p, "users:write");
  roleSchema.parse(role);
  const t = await tables();
  const target = await t.users.get(userId, { fresh: true });
  if (!target) throw new AppError("not_found", "User not found");
  if (target.role === "owner" && role !== "owner") await ensureAnotherOwner(target);
  await t.users.update(userId, { role, session_version: target.session_version + 1 });
  await audit(p, "user.role_changed", target.username, { from: target.role, to: role }, ip);
}

export async function resetUserPassword(p: Principal, userId: string, ip: string) {
  requireGlobal(p, "users:write");
  const t = await tables();
  const target = await t.users.get(userId, { fresh: true });
  if (!target) throw new AppError("not_found", "User not found");
  const temporaryPassword = randomString(16);
  await t.users.update(userId, {
    password_hash: await hashPassword(temporaryPassword),
    must_change_password: true,
    session_version: target.session_version + 1,
    failed_attempts: 0,
    locked_until: "",
  });
  await audit(p, "user.password_reset", target.username, null, ip);
  return temporaryPassword;
}

export async function resetUser2fa(p: Principal, userId: string, ip: string) {
  requireGlobal(p, "users:write");
  const t = await tables();
  const target = await t.users.get(userId, { fresh: true });
  if (!target) throw new AppError("not_found", "User not found");
  await t.users.update(userId, {
    totp_secret: "",
    totp_enabled: false,
    recovery_codes: null,
    session_version: target.session_version + 1,
  });
  await t.passkeys.removeWhere((pk) => pk.user_id === userId);
  await audit(p, "user.2fa_reset", target.username, null, ip);
}

export async function deleteUser(p: Principal, userId: string, ip: string) {
  requireGlobal(p, "users:write");
  if (p.kind === "user" && p.id === userId) throw new AppError("conflict", "You can't delete your own account");
  const t = await tables();
  const target = await t.users.get(userId, { fresh: true });
  if (!target) throw new AppError("not_found", "User not found");
  if (target.role === "owner") await ensureAnotherOwner(target);
  await t.passkeys.removeWhere((pk) => pk.user_id === userId);
  await t.users.remove(userId);
  await audit(p, "user.delete", target.username, null, ip);
}
