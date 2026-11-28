import "server-only";
import { tables, type AuditRecord } from "@/lib/store/schema";
import { newId } from "@/lib/auth/crypto";
import { principalLabel, type Principal } from "@/lib/auth/principal";
import { requireGlobal } from "./authz";
import { AppError } from "@/lib/errors";

export async function audit(
  actor: Principal | "system" | string,
  action: string,
  target: string,
  details?: Record<string, unknown> | null,
  ip?: string | null,
) {
  try {
    const t = await tables();
    await t.audit.appendBlind([
      {
        id: newId("evt_"),
        ts: new Date().toISOString(),
        actor: typeof actor === "string" ? actor : principalLabel(actor),
        action,
        target,
        ip: ip ?? "",
        details: details ?? null,
      },
    ]);
  } catch (e) {
    // Never fail the main operation because the audit write failed.
    console.error("[audit] failed to write audit event", action, e);
  }
}

export async function listAudit(
  principal: Principal,
  opts: { limit?: number; before?: string; action?: string; actor?: string } = {},
): Promise<AuditRecord[]> {
  requireGlobal(principal, "audit:read");
  const t = await tables();
  let rows = await t.audit.all({ fresh: true });
  rows = rows.slice().sort((a, b) => (a.ts < b.ts ? 1 : -1));
  if (opts.before) rows = rows.filter((r) => r.ts < opts.before!);
  if (opts.action) rows = rows.filter((r) => r.action.startsWith(opts.action!));
  if (opts.actor) rows = rows.filter((r) => r.actor.includes(opts.actor!));
  return rows.slice(0, Math.min(opts.limit ?? 100, 1000));
}

/** Deletes audit events older than `days` days (admin only). */
export async function pruneAudit(principal: Principal, days: number, ip?: string) {
  requireGlobal(principal, "admin");
  if (!Number.isFinite(days) || days < 1) throw new AppError("bad_request", "days must be at least 1");
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
  const t = await tables();
  const res = await t.audit.rewrite((r) => r.ts >= cutoff);
  await audit(principal, "audit.prune", `${days}d`, res, ip);
  return res;
}
