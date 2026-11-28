/**
 * SheetKV client — a dependency-free, single-file TypeScript client for the
 * SheetKV REST API. Works in Node 18+, Deno, Bun, browsers and edge runtimes.
 *
 *   import { SheetKV } from "./sheetkv";
 *   const kv = new SheetKV({ url: "https://kv.example.com", apiKey: process.env.KV_KEY! });
 *   const users = kv.db("app");
 *   await users.set("users/42", { name: "Ada" }, { ttl: 3600 });
 *   const ada = await users.get<{ name: string }>("users/42");
 */

export interface Entry<T = unknown> {
  key: string;
  value: T;
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  metadata: Record<string, unknown> | null;
}

export type EntryInfo = Omit<Entry, "value"> & { size: number };

export interface SetOptions {
  /** Seconds until expiry. `null` or `0` removes any expiry. */
  ttl?: number | null;
  expiresAt?: string | Date | null;
  /** Keep the current expiry when overwriting. */
  keepTtl?: boolean;
  metadata?: Record<string, unknown> | null;
  /** Only write if the current version matches (0 = key must not exist). */
  ifVersion?: number;
  ifNotExists?: boolean;
  ifExists?: boolean;
}

export type Op =
  | { op: "get"; key: string }
  | ({ op: "set"; key: string; value: unknown } & Omit<SetOptions, "expiresAt"> & { expiresAt?: string | null })
  | { op: "update"; key: string; ttl?: number | null; expiresAt?: string | null; metadata?: Record<string, unknown> | null; ifVersion?: number }
  | { op: "delete"; key: string; ifVersion?: number }
  | { op: "incr"; key: string; by?: number; ttl?: number | null; ifVersion?: number };

export type OpResult =
  | { ok: true; op: Op["op"]; key: string; entry: Entry | null; deleted?: boolean }
  | { ok: false; op: Op["op"]; key: string; error: { code: string; message: string } };

export interface Database {
  id: string;
  slug: string;
  name: string;
  description: string;
  cacheTtlMs: number;
  createdAt: string;
  updatedAt: string;
  sheetUrl: string;
}

export class SheetKVError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "SheetKVError";
  }
}

export interface ClientOptions {
  /** Base URL of the SheetKV deployment, e.g. https://kv.example.com */
  url: string;
  apiKey: string;
  /** Retries for 429/503 responses (default 3). */
  retries?: number;
  fetch?: typeof fetch;
}

type Query = Record<string, string | number | boolean | undefined | null>;

export class SheetKV {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ClientOptions) {
    this.base = opts.url.replace(/\/+$/, "") + "/api/v1";
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** @internal */
  async request<T>(
    method: string,
    path: string,
    init: { query?: Query; body?: unknown; headers?: Record<string, string>; allow404?: boolean } = {},
  ): Promise<{ status: number; data: T | null; headers: Headers }> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== null && v !== false) qs.set(k, String(v));
    const url = `${this.base}${path}${qs.size ? `?${qs}` : ""}`;
    const retries = this.opts.retries ?? 3;
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          authorization: `Bearer ${this.opts.apiKey}`,
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          ...init.headers,
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      if ((res.status === 429 || res.status === 503) && attempt < retries) {
        const after = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 500 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, wait * (0.5 + Math.random() / 2)));
        continue;
      }
      if (res.status === 304 || method === "HEAD") return { status: res.status, data: null, headers: res.headers };
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      // A missing key is a normal result; a missing database is an error.
      if (res.status === 404 && init.allow404 && json?.error?.code === "not_found") {
        return { status: 404, data: null, headers: res.headers };
      }
      if (!res.ok) {
        const err = json?.error ?? {};
        throw new SheetKVError(err.message ?? `HTTP ${res.status}`, res.status, err.code ?? "error", err.details);
      }
      return { status: res.status, data: json as T, headers: res.headers };
    }
  }

  /** Describe the calling API key. */
  me() {
    return this.request<{ key: { id: string; name: string }; scopes: string[] }>("GET", "/me").then((r) => r.data!);
  }

  db(slug: string): KvDatabase {
    return new KvDatabase(this, slug);
  }

  readonly databases = {
    list: () => this.request<{ databases: Database[] }>("GET", "/databases").then((r) => r.data!.databases),
    get: (slug: string) =>
      this.request<{ database: Database; stats: Record<string, unknown> }>("GET", `/databases/${enc(slug)}`, {
        query: { stats: true },
      }).then((r) => r.data!),
    create: (input: { slug: string; name?: string; description?: string; cacheTtlMs?: number }) =>
      this.request<{ database: Database }>("POST", "/databases", { body: input }).then((r) => r.data!.database),
    update: (slug: string, input: { name?: string; description?: string; cacheTtlMs?: number }) =>
      this.request<{ database: Database }>("PATCH", `/databases/${enc(slug)}`, { body: input }).then((r) => r.data!.database),
    delete: (slug: string, opts: { purge?: boolean } = {}) =>
      this.request("DELETE", `/databases/${enc(slug)}`, { query: { purge: opts.purge } }).then(() => undefined),
    compact: (slug: string) =>
      this.request<{ result: { before: number; after: number; removedRows: number } }>(
        "POST",
        `/databases/${enc(slug)}/compact`,
      ).then((r) => r.data!.result),
  };
}

export class KvDatabase {
  constructor(
    private readonly client: SheetKV,
    readonly slug: string,
  ) {}

  private keyPath(key: string) {
    if (!key) throw new SheetKVError("Key must be a non-empty string", 400, "invalid_key");
    return `/databases/${enc(this.slug)}/keys/${key.split("/").map(enc).join("/")}`;
  }

  /** Returns the value, or null if the key doesn't exist. */
  async get<T = unknown>(key: string, opts: { consistent?: boolean } = {}): Promise<T | null> {
    const e = await this.getEntry<T>(key, opts);
    return e ? e.value : null;
  }

  async getEntry<T = unknown>(key: string, opts: { consistent?: boolean } = {}): Promise<Entry<T> | null> {
    const r = await this.client.request<Entry<T>>("GET", this.keyPath(key), {
      query: { consistent: opts.consistent },
      allow404: true,
    });
    return r.data;
  }

  async has(key: string): Promise<boolean> {
    const r = await this.client.request("HEAD", this.keyPath(key), { allow404: true });
    return r.status === 200;
  }

  async set<T = unknown>(key: string, value: T, opts: SetOptions = {}): Promise<Entry<T>> {
    const { expiresAt, ...rest } = opts;
    const body = {
      value,
      ...rest,
      ...(expiresAt !== undefined ? { expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : expiresAt } : {}),
    };
    return (await this.client.request<Entry<T>>("PUT", this.keyPath(key), { body })).data!;
  }

  /** Change ttl/metadata without rewriting the value. */
  async update(
    key: string,
    patch: { ttl?: number | null; expiresAt?: string | null; metadata?: Record<string, unknown> | null; ifVersion?: number },
  ): Promise<Entry> {
    return (await this.client.request<Entry>("PATCH", this.keyPath(key), { body: patch })).data!;
  }

  /** Atomically adds `by` (default 1) and returns the new value. Missing keys start at 0. */
  async incr(key: string, by = 1, opts: { ttl?: number | null; ifVersion?: number } = {}): Promise<number> {
    return (await this.client.request<Entry<number>>("PATCH", this.keyPath(key), { body: { incr: by, ...opts } })).data!
      .value;
  }

  async decr(key: string, by = 1, opts: { ttl?: number | null } = {}): Promise<number> {
    return this.incr(key, -by, opts);
  }

  /** Returns true if the key existed. */
  async delete(key: string, opts: { ifVersion?: number } = {}): Promise<boolean> {
    const r = await this.client.request<{ deleted: boolean }>("DELETE", this.keyPath(key), {
      headers: opts.ifVersion !== undefined ? { "if-match": `"${opts.ifVersion}"` } : undefined,
    });
    return r.data!.deleted;
  }

  async list(opts: { prefix?: string; cursor?: string | null; limit?: number; consistent?: boolean; delimiter?: string } = {}) {
    const r = await this.client.request<{ items: EntryInfo[]; cursor: string | null }>(
      "GET",
      `/databases/${enc(this.slug)}/keys`,
      {
        query: {
          prefix: opts.prefix,
          cursor: opts.cursor ?? undefined,
          limit: opts.limit,
          consistent: opts.consistent,
          ...(opts.delimiter ? { delimiter: opts.delimiter, leaves: true } : {}),
        },
      },
    );
    return r.data!;
  }

  async listWithValues<T = unknown>(opts: { prefix?: string; cursor?: string | null; limit?: number; consistent?: boolean } = {}) {
    const r = await this.client.request<{ items: Entry<T>[]; cursor: string | null }>(
      "GET",
      `/databases/${enc(this.slug)}/keys`,
      { query: { prefix: opts.prefix, cursor: opts.cursor ?? undefined, limit: opts.limit, consistent: opts.consistent, values: true } },
    );
    return r.data!;
  }

  /** Iterates every entry (with values) under a prefix, following cursors. */
  async *entries<T = unknown>(opts: { prefix?: string; pageSize?: number } = {}): AsyncGenerator<Entry<T>> {
    let cursor: string | null = null;
    do {
      const page: { items: Entry<T>[]; cursor: string | null } = await this.listWithValues<T>({
        prefix: opts.prefix,
        cursor,
        limit: opts.pageSize ?? 500,
      });
      yield* page.items;
      cursor = page.cursor;
    } while (cursor);
  }

  /** Groups keys under `prefix` by the next path segment. */
  async folders(prefix = "", delimiter = "/") {
    const r = await this.client.request<{ folders: { prefix: string; count: number }[]; leafCount: number }>(
      "GET",
      `/databases/${enc(this.slug)}/keys`,
      { query: { prefix, delimiter } },
    );
    return r.data!;
  }

  /** Runs up to 500 operations; results are returned per operation. */
  async batch(ops: Op[], opts: { atomic?: boolean; consistent?: boolean } = {}): Promise<OpResult[]> {
    const r = await this.client.request<{ ok: boolean; results: OpResult[] }>(
      "POST",
      `/databases/${enc(this.slug)}/batch`,
      { body: { ops, ...opts } },
    );
    return r.data!.results;
  }

  /** Atomic batch: all writes apply or none do. Throws if any operation fails. */
  async transaction(ops: Op[]): Promise<OpResult[]> {
    const results = await this.batch(ops, { atomic: true });
    const failed = results.find((r) => !r.ok && r.error.code !== "aborted") ?? results.find((r) => !r.ok);
    if (failed && !failed.ok) {
      const status = failed.error.code === "version_mismatch" || failed.error.code === "already_exists" ? 412 : 409;
      throw new SheetKVError(failed.error.message, status, failed.error.code, results);
    }
    return results;
  }

  async getMany<T = unknown>(keys: string[], opts: { consistent?: boolean } = {}): Promise<(T | null)[]> {
    const results = await this.batch(
      keys.map((key) => ({ op: "get" as const, key })),
      opts,
    );
    return results.map((r) => (r.ok && r.entry ? (r.entry.value as T) : null));
  }

  async setMany(entries: Record<string, unknown>, opts: { atomic?: boolean; ttl?: number } = {}) {
    return this.batch(
      Object.entries(entries).map(([key, value]) => ({ op: "set" as const, key, value, ttl: opts.ttl })),
      { atomic: opts.atomic },
    );
  }
}

function enc(s: string) {
  return encodeURIComponent(s);
}
