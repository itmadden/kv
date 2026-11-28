import "server-only";
import { SignJWT, importPKCS8 } from "jose";
import {
  SheetsError,
  type BatchUpdateReply,
  type CellValue,
  type SheetInfo,
  type SheetsDriver,
  type SheetsRequest,
} from "./types";
import { metrics } from "./metrics";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

interface CachedToken {
  token: string;
  expiresAt: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GoogleSheetsDriver implements SheetsDriver {
  readonly kind = "google" as const;
  private tokenPromise: Promise<CachedToken> | null = null;

  constructor(
    private readonly spreadsheetId: string,
    private readonly creds: { clientEmail: string; privateKey: string },
  ) {}

  spreadsheetUrl(sheetId?: number): string {
    const base = `https://docs.google.com/spreadsheets/d/${this.spreadsheetId}/edit`;
    return sheetId === undefined ? base : `${base}#gid=${sheetId}`;
  }

  private async fetchToken(): Promise<CachedToken> {
    const key = await importPKCS8(this.creds.privateKey, "RS256");
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(this.creds.clientEmail)
      .setAudience(TOKEN_URL)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      cache: "no-store",
    });
    if (!res.ok) {
      const text = await res.text();
      throw new SheetsError(`Google auth failed (${res.status}): ${text}`, res.status, res.status >= 500);
    }
    const json = (await res.json()) as { access_token: string; expires_in: number };
    return { token: json.access_token, expiresAt: Date.now() + (json.expires_in - 120) * 1000 };
  }

  private async token(): Promise<string> {
    if (this.tokenPromise) {
      const t = await this.tokenPromise.catch(() => null);
      if (t && t.expiresAt > Date.now()) return t.token;
    }
    this.tokenPromise = this.fetchToken();
    try {
      return (await this.tokenPromise).token;
    } catch (e) {
      this.tokenPromise = null;
      throw e;
    }
  }

  private async request<T>(kind: "read" | "write", url: string, init?: RequestInit): Promise<T> {
    const maxAttempts = 6;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const started = Date.now();
      metrics.record(kind);
      let res: Response;
      try {
        res = await fetch(url, {
          ...init,
          headers: {
            ...(init?.headers ?? {}),
            authorization: `Bearer ${await this.token()}`,
            "content-type": "application/json",
          },
          cache: "no-store",
        });
      } catch (e) {
        lastErr = e;
        metrics.recordError();
        await sleep(backoff(attempt));
        continue;
      }
      metrics.recordLatency(Date.now() - started);
      if (res.ok) return (await res.json()) as T;

      const text = await res.text();
      const retryable = res.status === 429 || res.status >= 500;
      metrics.recordError(res.status === 429);
      if (res.status === 401) this.tokenPromise = null;
      lastErr = new SheetsError(
        `Google Sheets API error ${res.status}: ${extractMessage(text)}`,
        res.status,
        retryable,
      );
      if (!retryable && res.status !== 401) throw lastErr;
      // Quota errors reset per minute; back off more aggressively.
      await sleep(res.status === 429 ? backoff(attempt, 1000) : backoff(attempt));
    }
    throw lastErr instanceof Error ? lastErr : new SheetsError("Google Sheets request failed", 503, true);
  }

  async listSheets(): Promise<SheetInfo[]> {
    const json = await this.request<{
      sheets?: {
        properties: {
          sheetId: number;
          title: string;
          index: number;
          hidden?: boolean;
          gridProperties?: { rowCount?: number; columnCount?: number };
        };
      }[];
    }>("read", `${API}/${this.spreadsheetId}?fields=sheets.properties`);
    return (json.sheets ?? []).map(({ properties: p }) => ({
      sheetId: p.sheetId,
      title: p.title,
      index: p.index,
      hidden: p.hidden,
      rowCount: p.gridProperties?.rowCount ?? 0,
      columnCount: p.gridProperties?.columnCount ?? 0,
    }));
  }

  async batchGet(ranges: string[]): Promise<CellValue[][][]> {
    if (ranges.length === 0) return [];
    const qs = new URLSearchParams({
      valueRenderOption: "UNFORMATTED_VALUE",
      majorDimension: "ROWS",
    });
    for (const r of ranges) qs.append("ranges", r);
    const json = await this.request<{ valueRanges?: { values?: CellValue[][] }[] }>(
      "read",
      `${API}/${this.spreadsheetId}/values:batchGet?${qs.toString()}`,
    );
    return ranges.map((_, i) => json.valueRanges?.[i]?.values ?? []);
  }

  async batchUpdate(requests: SheetsRequest[]): Promise<BatchUpdateReply[]> {
    if (requests.length === 0) return [];
    const json = await this.request<{ replies?: BatchUpdateReply[] }>(
      "write",
      `${API}/${this.spreadsheetId}:batchUpdate`,
      { method: "POST", body: JSON.stringify({ requests }) },
    );
    return json.replies ?? [];
  }
}

function backoff(attempt: number, base = 250): number {
  const exp = Math.min(base * 2 ** attempt, 16_000);
  return exp / 2 + Math.random() * (exp / 2);
}

function extractMessage(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: { message?: string } };
    return j.error?.message ?? text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}
