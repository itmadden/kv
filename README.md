# SheetKV

A multi-tenant key-value database that stores everything in **one Google Sheets document**, with a
Next.js admin panel (shadcn/ui) and a scoped REST API. Runs on serverless (Vercel).

- **Databases** — isolated key spaces; each is one tab (`kv_<slug>`) in the spreadsheet.
- **Keys** hold any JSON value (≤ 49,000 chars), with versions, TTLs and metadata.
- **Atomic writes** — all writes go through a single atomic `spreadsheets.batchUpdate`; batches
  with `atomic: true` are all-or-nothing transactions. Compare-and-swap via `ifVersion` / `If-Match`.
- **Group commit** — concurrent writes on an instance share one read + one write API call.
- **Scoped API keys** — `admin`, `databases:*`, `keys:*`, `audit:read`, and per-database
  `db:<slug|*>:<read|write>[:<key prefix>]`.
- **Admin panel** — username/password + TOTP (with recovery codes) and passkeys, multiple users with
  owner/admin/viewer roles, audit log, database explorer (tree view, JSON editor, import/export).

## Spreadsheet layout

| Tab          | Contents                                                                      |
| ------------ | ----------------------------------------------------------------------------- |
| `_meta`      | schema version                                                                |
| `_users`     | admin users (scrypt password hashes, AES-GCM-encrypted TOTP secrets)          |
| `_passkeys`  | WebAuthn credentials                                                          |
| `_databases` | database registry                                                             |
| `_api_keys`  | API keys (SHA-256 hashes only)                                                |
| `_audit`     | audit log                                                                     |
| `kv_<slug>`  | one row per key: `key, value, version, created_at, updated_at, expires_at, metadata` |

Tabs are created automatically on first run. Avoid hand-editing `kv_*` tabs while the app is
writing; reading them is fine.

## Google setup

1. In Google Cloud, create (or pick) a project and **enable the Google Sheets API**.
2. Create a **service account** → *Keys* → *Add key* → JSON. Download it.
3. Create an empty Google Sheet and **share it with the service account's email as Editor**.
4. Copy the spreadsheet ID from its URL: `https://docs.google.com/spreadsheets/d/<ID>/edit`.

## Configuration

Copy `.env.example` to `.env.local` and fill in:

| Variable                      | Required | Description                                                  |
| ----------------------------- | -------- | ------------------------------------------------------------ |
| `GOOGLE_SPREADSHEET_ID`       | yes      | The spreadsheet ID                                           |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | yes\*    | Service-account JSON key (raw or base64)                     |
| `GOOGLE_CLIENT_EMAIL` / `GOOGLE_PRIVATE_KEY` | yes\* | Alternative to the JSON variable              |
| `APP_SECRET`                  | yes      | ≥ 32 random chars (`openssl rand -base64 48`)                |
| `SETUP_TOKEN`                 | recommended | Required by the one-time `/setup` page that creates the first owner |
| `APP_URL`                     | recommended | Public URL, e.g. `https://kv.example.com` (passkey origin) |
| `REQUIRE_2FA`                 | no       | `true` forces every admin to enrol a passkey or TOTP         |
| `KV_SHEETS_DRIVER`            | no       | `memory` for local development without Google                |

## Development

```bash
pnpm install
pnpm dev:memory   # no Google credentials needed; data in .kv-memory.json
pnpm dev          # against Google Sheets (needs .env.local)
pnpm test         # engine, Google driver (fake REST server), services, HTTP API + SDK
KV_LIVE_TEST=1 pnpm vitest run test/google-live.test.ts   # against the real spreadsheet in .env.local
```

Open http://localhost:3000 — you'll be sent to `/setup` to create the first owner account.

## Deploying to Vercel

1. Import the repository in Vercel (framework preset: Next.js).
2. Add the environment variables above (Production + Preview). Set `APP_URL` to the production URL
   and set a `SETUP_TOKEN`.
3. Deploy, open the site, and complete `/setup`. Then add a passkey or authenticator app under
   *Account & security*.

Passkeys are bound to the domain (`APP_URL`), so register them on the domain you'll keep using.

## API

Full reference in the admin panel under **API docs**, or the OpenAPI spec at `/api/v1/openapi.json`.

```bash
curl -X PUT "$URL/api/v1/databases/app/keys/users/42" \
  -H "Authorization: Bearer $KV_KEY" -H "Content-Type: application/json" \
  -d '{"value": {"name": "Ada"}, "ttl": 3600}'

curl "$URL/api/v1/databases/app/keys/users/42" -H "Authorization: Bearer $KV_KEY"
curl -X PATCH "$URL/api/v1/databases/app/keys/visits" -H "Authorization: Bearer $KV_KEY" \
  -H "Content-Type: application/json" -d '{"incr": 1}'
curl "$URL/api/v1/databases/app/keys?prefix=users/&limit=100" -H "Authorization: Bearer $KV_KEY"
curl -X POST "$URL/api/v1/databases/app/batch" -H "Authorization: Bearer $KV_KEY" \
  -H "Content-Type: application/json" \
  -d '{"atomic": true, "ops": [{"op":"set","key":"a","value":1,"ifVersion":0},{"op":"incr","key":"n"}]}'
```

### TypeScript client

[`sdk/sheetkv.ts`](sdk/sheetkv.ts) is a dependency-free single-file client (Node 18+, Bun, Deno,
browsers, edge). Copy it into your project:

```ts
import { SheetKV } from "./sheetkv";

const kv = new SheetKV({ url: "https://kv.example.com", apiKey: process.env.KV_KEY! });
const app = kv.db("app");

await app.set("users/42", { name: "Ada" }, { ttl: 3600 });
const ada = await app.get<{ name: string }>("users/42");   // null if missing
await app.incr("visits");
await app.transaction([
  { op: "set", key: "orders/1", value: { total: 10 }, ifVersion: 0 },
  { op: "incr", key: "orders/count" },
]);
for await (const entry of app.entries({ prefix: "users/" })) console.log(entry.key, entry.value);
```

It retries `429`/`503` responses with backoff and throws `SheetKVError` (`status`, `code`) otherwise.

### Error codes

| Status | `error.code`                                          |
| ------ | ----------------------------------------------------- |
| 400    | `bad_request`, `invalid_key`, `invalid_value`         |
| 401    | `unauthorized`                                        |
| 403    | `forbidden` (missing scope)                           |
| 404    | `not_found` (key), `database_not_found`               |
| 409    | `conflict`, `not_a_number`                            |
| 412    | `version_mismatch`, `already_exists`                  |
| 413    | `payload_too_large`                                   |
| 429    | `rate_limited` (Google quota; honour `Retry-After`)   |
| 503    | `unavailable` (Sheets error or compaction in progress) |

## Consistency & limits

- Reads come from a per-instance snapshot cached for the database's *read cache* TTL (default 5s);
  you always read your own writes on the same instance. Add `?consistent=true` for a fresh read.
- Writes always re-read the tab before committing, so they never act on stale row positions.
- Two instances creating the same key at the same moment can both append a row; readers pick the
  winner deterministically and the next write cleans up the loser.
- Deleted keys leave empty rows; expired keys stay until overwritten. **Compact** (Settings tab, or
  `POST /databases/{db}/compact`) rewrites the tab without them.
- Google limits: 10M cells per spreadsheet, 50,000 chars per cell, and by default ~60 read and
  ~60 write requests per minute per service account. Request a quota increase in Google Cloud for
  heavier workloads.
- API key revocation and role changes take effect within ~10–15 seconds across instances (cache TTL).
