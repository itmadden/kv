import "server-only";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { isAppError } from "@/lib/errors";
import { isSheetsError } from "@/lib/sheets/types";

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string; code?: string };

/** Runs a server-action body, converting known errors into a serializable result. */
export async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    unstable_rethrow(e); // let redirect()/notFound() through
    if (isAppError(e)) return { ok: false, error: e.message, code: e.code };
    if (e instanceof ZodError) return { ok: false, error: e.issues.map((i) => i.message).join("; "), code: "bad_request" };
    if (isSheetsError(e)) {
      console.error("[action] sheets error", e);
      return {
        ok: false,
        error: e.status === 429 ? "Google Sheets quota exceeded — try again in a minute." : `Google Sheets error: ${e.message}`,
        code: "unavailable",
      };
    }
    console.error("[action] unexpected error", e);
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong" };
  }
}
