"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { run } from "@/lib/actions/result";
import { AppError } from "@/lib/errors";
import {
  clearPendingTotp,
  consumeChallenge,
  createSession,
  destroySession,
  getPendingTotp,
  requestContext,
  requireSession,
  setChallenge,
  setPendingTotp,
} from "@/lib/auth/session";
import {
  compactDatabase,
  createDatabase,
  deleteDatabase,
  getDatabaseStats,
  updateDatabase,
} from "@/lib/services/databases";
import { createApiKey, deleteApiKey, revokeApiKey } from "@/lib/services/api-keys";
import {
  beginTotpSetup,
  changePassword,
  confirmTotpSetup,
  createUser,
  deletePasskey,
  deleteUser,
  disableTotp,
  passkeyRegistrationOptions,
  regenerateRecoveryCodes,
  resetUser2fa,
  resetUserPassword,
  signOutEverywhere,
  updateUserRole,
  verifyPasskeyRegistration,
} from "@/lib/services/users";
import {
  batch,
  deleteKey,
  getKey,
  listFolders,
  listKeys,
  setKey,
} from "@/lib/services/kv";
import type { Role } from "@/lib/store/schema";
import { pruneAudit } from "@/lib/services/audit";

async function ctx() {
  const s = await requireSession();
  const { ip } = await requestContext();
  return { ...s, ip };
}

// ---------------------------------------------------------------- databases

export async function createDatabaseAction(input: {
  slug: string;
  name?: string;
  description?: string;
  cacheTtlMs?: number;
}) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const db = await createDatabase(principal, input, ip);
    revalidatePath("/", "layout");
    return db;
  });
}

export async function updateDatabaseAction(
  slug: string,
  input: { name?: string; description?: string; cacheTtlMs?: number },
) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const db = await updateDatabase(principal, slug, input, ip);
    revalidatePath("/", "layout");
    return db;
  });
}

export async function deleteDatabaseAction(slug: string, purge: boolean) {
  const res = await run(async () => {
    const { principal, ip } = await ctx();
    await deleteDatabase(principal, slug, { purge }, ip);
    revalidatePath("/", "layout");
  });
  if (res.ok) redirect("/databases");
  return res;
}

export async function compactDatabaseAction(slug: string) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const r = await compactDatabase(principal, slug, ip);
    revalidatePath(`/databases/${slug}`);
    return r;
  });
}

export async function databaseStatsAction(slug: string) {
  return run(async () => {
    const { principal } = await ctx();
    return getDatabaseStats(principal, slug, true);
  });
}

// --------------------------------------------------------------- explorer

export async function listKeysAction(
  slug: string,
  opts: { prefix?: string; cursor?: string; limit?: number; consistent?: boolean; delimiter?: string },
) {
  return run(async () => {
    const { principal } = await ctx();
    return listKeys(principal, slug, { ...opts, values: false });
  });
}

export async function listFoldersAction(slug: string, opts: { prefix?: string; delimiter: string; consistent?: boolean }) {
  return run(async () => {
    const { principal } = await ctx();
    return listFolders(principal, slug, opts);
  });
}

export async function getKeyAction(slug: string, key: string) {
  return run(async () => {
    const { principal } = await ctx();
    return getKey(principal, slug, key, { consistent: true });
  });
}

export async function setKeyAction(
  slug: string,
  key: string,
  input: {
    valueJson: string;
    ttl?: number | null;
    expiresAt?: string | null;
    keepTtl?: boolean;
    metadataJson?: string;
    ifVersion?: number;
  },
) {
  return run(async () => {
    const { principal } = await ctx();
    let value: unknown;
    try {
      value = JSON.parse(input.valueJson);
    } catch {
      throw new AppError("invalid_value", "Value must be valid JSON (wrap strings in quotes)");
    }
    let metadata: Record<string, unknown> | null | undefined;
    if (input.metadataJson !== undefined) {
      if (input.metadataJson.trim() === "") metadata = null;
      else {
        try {
          metadata = JSON.parse(input.metadataJson);
        } catch {
          throw new AppError("invalid_value", "Metadata must be a JSON object");
        }
      }
    }
    return setKey(principal, slug, key, {
      value,
      ttl: input.ttl,
      expiresAt: input.expiresAt,
      keepTtl: input.keepTtl,
      metadata,
      ifVersion: input.ifVersion,
    });
  });
}

export async function exportKeysAction(slug: string, prefix: string) {
  return run(async () => {
    const { principal } = await ctx();
    const out: Record<string, unknown> = {};
    let cursor: string | undefined;
    do {
      const page = await listKeys(principal, slug, { prefix, cursor, limit: 1000, values: true, consistent: !cursor });
      for (const item of page.items) out[item.key] = "value" in item ? item.value : null;
      cursor = page.cursor ?? undefined;
    } while (cursor);
    return out;
  });
}

export async function deleteKeysAction(slug: string, keys: string[]) {
  return run(async () => {
    const { principal } = await ctx();
    if (keys.length === 1) return { deleted: (await deleteKey(principal, slug, keys[0])) ? 1 : 0 };
    const results = await batch(principal, slug, { ops: keys.map((key) => ({ op: "delete" as const, key })) });
    return { deleted: results.filter((r) => r.ok && r.deleted).length };
  });
}

export async function importKeysAction(slug: string, json: string, overwrite: boolean) {
  return run(async () => {
    const { principal } = await ctx();
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      throw new AppError("invalid_value", "Import must be valid JSON");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new AppError("invalid_value", 'Import must be a JSON object of { "key": value }');
    }
    const entries = Object.entries(data as Record<string, unknown>);
    if (entries.length === 0) return { written: 0, skipped: 0 };
    let written = 0;
    let skipped = 0;
    for (let i = 0; i < entries.length; i += 500) {
      const chunk = entries.slice(i, i + 500);
      const results = await batch(principal, slug, {
        ops: chunk.map(([key, value]) => ({ op: "set" as const, key, value, ...(overwrite ? {} : { ifNotExists: true }) })),
      });
      written += results.filter((r) => r.ok).length;
      skipped += results.filter((r) => !r.ok).length;
    }
    return { written, skipped };
  });
}

// ---------------------------------------------------------------- api keys

export async function createApiKeyAction(input: { name: string; scopes: string[]; expiresAt?: string | null }) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const res = await createApiKey(principal, input, ip);
    revalidatePath("/api-keys");
    return res;
  });
}

export async function revokeApiKeyAction(id: string) {
  return run(async () => {
    const { principal, ip } = await ctx();
    await revokeApiKey(principal, id, ip);
    revalidatePath("/api-keys");
  });
}

export async function deleteApiKeyAction(id: string) {
  return run(async () => {
    const { principal, ip } = await ctx();
    await deleteApiKey(principal, id, ip);
    revalidatePath("/api-keys");
  });
}

// ------------------------------------------------------------------- audit

export async function pruneAuditAction(days: number) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const res = await pruneAudit(principal, days, ip);
    revalidatePath("/audit");
    return res;
  });
}

// ------------------------------------------------------------------- users

export async function createUserAction(input: { username: string; role: Role }) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const res = await createUser(principal, input, ip);
    revalidatePath("/users");
    return res;
  });
}

export async function updateUserRoleAction(userId: string, role: Role) {
  return run(async () => {
    const { principal, ip } = await ctx();
    await updateUserRole(principal, userId, role, ip);
    revalidatePath("/users");
  });
}

export async function resetUserPasswordAction(userId: string) {
  return run(async () => {
    const { principal, ip } = await ctx();
    const pw = await resetUserPassword(principal, userId, ip);
    revalidatePath("/users");
    return pw;
  });
}

export async function resetUser2faAction(userId: string) {
  return run(async () => {
    const { principal, ip } = await ctx();
    await resetUser2fa(principal, userId, ip);
    revalidatePath("/users");
  });
}

export async function deleteUserAction(userId: string) {
  return run(async () => {
    const { principal, ip } = await ctx();
    await deleteUser(principal, userId, ip);
    revalidatePath("/users");
  });
}

// ----------------------------------------------------------------- account

async function accountCtx() {
  const s = await requireSession({ allowPasswordChange: true });
  const ctx = await requestContext();
  return { ...s, ...ctx };
}

export async function changePasswordAction(input: { current: string; next: string }) {
  return run(async () => {
    const { user, ip } = await accountCtx();
    const updated = await changePassword(user, input.current, input.next, ip);
    // Password change bumps the session version; re-issue this browser's session.
    await createSession(updated);
    revalidatePath("/", "layout");
  });
}

export async function beginTotpAction() {
  return run(async () => {
    const { user } = await accountCtx();
    const setup = await beginTotpSetup(user);
    await setPendingTotp(user.id, setup.encrypted);
    return { secret: setup.secret, uri: setup.uri, qr: setup.qr };
  });
}

export async function confirmTotpAction(code: string) {
  return run(async () => {
    const { user, ip } = await accountCtx();
    const pending = await getPendingTotp(user.id);
    if (!pending) throw new AppError("bad_request", "Setup expired. Start again.");
    const codes = await confirmTotpSetup(user, pending, code, ip);
    await clearPendingTotp();
    revalidatePath("/account");
    return codes;
  });
}

export async function disableTotpAction(password: string) {
  return run(async () => {
    const { user, ip } = await accountCtx();
    await disableTotp(user, password, ip);
    revalidatePath("/account");
  });
}

export async function regenerateRecoveryCodesAction() {
  return run(async () => {
    const { user, ip } = await accountCtx();
    return regenerateRecoveryCodes(user, ip);
  });
}

export async function passkeyRegisterOptionsAction() {
  return run(async () => {
    const { user, rpID } = await accountCtx();
    const options = await passkeyRegistrationOptions(user, rpID);
    await setChallenge(options.challenge, "register", user.id);
    return options;
  });
}

export async function passkeyRegisterVerifyAction(response: RegistrationResponseJSON, name: string) {
  return run(async () => {
    const { user, origin, rpID, ip } = await accountCtx();
    const challenge = await consumeChallenge("register", user.id);
    if (!challenge) throw new AppError("bad_request", "Registration expired. Try again.");
    await verifyPasskeyRegistration(user, response, challenge, name, { origin, rpID, ip });
    revalidatePath("/account");
  });
}

export async function deletePasskeyAction(id: string) {
  return run(async () => {
    const { user, ip } = await accountCtx();
    await deletePasskey(user, id, ip);
    revalidatePath("/account");
  });
}

export async function signOutEverywhereAction() {
  const res = await run(async () => {
    const { user, ip } = await accountCtx();
    await signOutEverywhere(user, ip);
    await destroySession();
  });
  if (res.ok) redirect("/login");
  return res;
}
