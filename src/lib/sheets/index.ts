import "server-only";
import path from "node:path";
import { env } from "@/lib/env";
import { GoogleSheetsDriver } from "./google";
import { MemorySheetsDriver } from "./memory";
import type { SheetsDriver } from "./types";

const g = globalThis as unknown as { __kvDriver?: SheetsDriver };

export function getDriver(): SheetsDriver {
  if (g.__kvDriver) return g.__kvDriver;
  if (env.driver === "memory") {
    const file = process.env.KV_MEMORY_FILE ?? path.join(process.cwd(), ".kv-memory.json");
    g.__kvDriver = new MemorySheetsDriver(file === "none" ? undefined : file);
  } else {
    g.__kvDriver = new GoogleSheetsDriver(env.spreadsheetId, env.serviceAccount);
  }
  return g.__kvDriver;
}

/** For tests. */
export function setDriver(d: SheetsDriver) {
  g.__kvDriver = d;
}

export * from "./types";
