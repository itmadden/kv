import "server-only";

/**
 * Centralised environment access. Everything is read lazily so that `next build`
 * works without secrets present.
 */

function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) {
    throw new Error(
      `Missing required environment variable ${name}. See .env.example for setup instructions.`,
    );
  }
  return v;
}

export type SheetsDriverKind = "google" | "memory";

export const env = {
  get driver(): SheetsDriverKind {
    const v = (process.env.KV_SHEETS_DRIVER ?? "google").toLowerCase();
    return v === "memory" ? "memory" : "google";
  },
  get spreadsheetId(): string {
    return required("GOOGLE_SPREADSHEET_ID");
  },
  get serviceAccount(): { clientEmail: string; privateKey: string } {
    const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (json && json.trim()) {
      const text = json.trim().startsWith("{")
        ? json
        : Buffer.from(json, "base64").toString("utf8");
      const parsed = JSON.parse(text) as { client_email?: string; private_key?: string };
      if (!parsed.client_email || !parsed.private_key) {
        throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key");
      }
      return { clientEmail: parsed.client_email, privateKey: parsed.private_key };
    }
    return {
      clientEmail: required("GOOGLE_CLIENT_EMAIL"),
      privateKey: required("GOOGLE_PRIVATE_KEY").replace(/\\n/g, "\n"),
    };
  },
  get appSecret(): string {
    const v = required("APP_SECRET");
    if (v.length < 32) throw new Error("APP_SECRET must be at least 32 characters long");
    return v;
  },
  /** Optional: if set, the one-time /setup screen requires this token. */
  get setupToken(): string | undefined {
    return process.env.SETUP_TOKEN || undefined;
  },
  /** Optional public URL, e.g. https://kv.example.com — used for WebAuthn RP ID/origin. */
  get appUrl(): string | undefined {
    return process.env.APP_URL || undefined;
  },
  get require2fa(): boolean {
    return process.env.REQUIRE_2FA === "true";
  },
  get isProd(): boolean {
    return process.env.NODE_ENV === "production";
  },
};
