/** OpenAPI 3.1 description of the public REST API. */
export function openApiSpec(serverUrl: string) {
  const err = { $ref: "#/components/responses/Error" };
  const db = { name: "db", in: "path", required: true, schema: { type: "string" }, description: "Database slug" };
  const key = {
    name: "key",
    in: "path",
    required: true,
    schema: { type: "string" },
    description: "Key (URL-encode it; `/` may be used literally to form paths)",
  };
  const consistent = {
    name: "consistent",
    in: "query",
    schema: { type: "boolean" },
    description: "Bypass the per-instance read cache and read straight from the spreadsheet",
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "SheetKV API",
      version: "1.0.0",
      description:
        "A key-value store backed by Google Sheets. Authenticate with `Authorization: Bearer <api key>`. " +
        "Values are any JSON (max 49,000 characters serialized). Every key has a monotonically increasing `version` usable for optimistic concurrency (`ifVersion` / `If-Match`).",
    },
    servers: [{ url: serverUrl }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      responses: {
        Error: {
          description: "Error",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  error: {
                    type: "object",
                    properties: { code: { type: "string" }, message: { type: "string" } },
                  },
                },
              },
            },
          },
        },
      },
      schemas: {
        Entry: {
          type: "object",
          properties: {
            key: { type: "string" },
            value: {},
            version: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
            expiresAt: { type: ["string", "null"], format: "date-time" },
            metadata: { type: ["object", "null"] },
          },
        },
        SetBody: {
          type: "object",
          required: ["value"],
          properties: {
            value: { description: "Any JSON value" },
            ttl: { type: ["number", "null"], description: "Seconds until expiry; null/0 removes expiry" },
            expiresAt: { type: ["string", "null"], format: "date-time" },
            keepTtl: { type: "boolean", description: "Keep the existing expiry when overwriting" },
            metadata: { type: ["object", "null"] },
            ifVersion: { type: "integer", description: "Only write if the current version matches (0 = must not exist)" },
            ifNotExists: { type: "boolean" },
            ifExists: { type: "boolean" },
          },
        },
        Op: {
          type: "object",
          required: ["op", "key"],
          properties: {
            op: { enum: ["get", "set", "update", "delete", "incr"] },
            key: { type: "string" },
            value: {},
            by: { type: "number" },
            ttl: { type: ["number", "null"] },
            expiresAt: { type: ["string", "null"] },
            metadata: { type: ["object", "null"] },
            ifVersion: { type: "integer" },
            ifNotExists: { type: "boolean" },
            ifExists: { type: "boolean" },
          },
        },
        Database: {
          type: "object",
          properties: {
            slug: { type: "string" },
            name: { type: "string" },
            description: { type: "string" },
            cacheTtlMs: { type: "integer" },
            createdAt: { type: "string" },
            sheetUrl: { type: "string" },
          },
        },
      },
    },
    paths: {
      "/api/v1/me": {
        get: { summary: "Describe the calling API key and its scopes", responses: { 200: { description: "OK" }, 401: err } },
      },
      "/api/v1/databases": {
        get: { summary: "List databases visible to this key", responses: { 200: { description: "OK" } } },
        post: {
          summary: "Create a database (databases:write)",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["slug"],
                  properties: {
                    slug: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,62}$" },
                    name: { type: "string" },
                    description: { type: "string" },
                    cacheTtlMs: { type: "integer" },
                  },
                },
              },
            },
          },
          responses: { 201: { description: "Created" }, 403: err, 412: err },
        },
      },
      "/api/v1/databases/{db}": {
        parameters: [db],
        get: {
          summary: "Get a database",
          parameters: [{ name: "stats", in: "query", schema: { type: "boolean" } }, consistent],
          responses: { 200: { description: "OK" }, 404: err },
        },
        patch: { summary: "Update name, description or cacheTtlMs (databases:write)", responses: { 200: { description: "OK" } } },
        delete: {
          summary: "Delete a database (databases:write). The tab is hidden and renamed unless purge=true.",
          parameters: [{ name: "purge", in: "query", schema: { type: "boolean" } }],
          responses: { 200: { description: "OK" } },
        },
      },
      "/api/v1/databases/{db}/compact": {
        parameters: [db],
        post: {
          summary: "Rewrite the tab, removing expired keys and empty rows (databases:write)",
          responses: { 200: { description: "OK" } },
        },
      },
      "/api/v1/databases/{db}/keys": {
        parameters: [db],
        get: {
          summary: "List keys in lexicographic order (db:<slug>:read)",
          parameters: [
            { name: "prefix", in: "query", schema: { type: "string" } },
            { name: "cursor", in: "query", schema: { type: "string" }, description: "Value of `cursor` from the previous page" },
            { name: "limit", in: "query", schema: { type: "integer", maximum: 1000, default: 100 } },
            { name: "values", in: "query", schema: { type: "boolean" }, description: "Include values" },
            {
              name: "delimiter",
              in: "query",
              schema: { type: "string" },
              description: "Return folder groups (next path segment after prefix) instead of keys",
            },
            consistent,
          ],
          responses: { 200: { description: "{ items, cursor }" } },
        },
      },
      "/api/v1/databases/{db}/keys/{key}": {
        parameters: [db, key],
        get: {
          summary: "Get a key (db:<slug>:read). Supports If-None-Match.",
          parameters: [consistent, { name: "raw", in: "query", schema: { type: "boolean" }, description: "Return only the value" }],
          responses: {
            200: { description: "OK", content: { "application/json": { schema: { $ref: "#/components/schemas/Entry" } } } },
            304: { description: "Not modified" },
            404: err,
          },
        },
        head: { summary: "Check existence; returns ETag", responses: { 200: { description: "Exists" }, 404: { description: "Missing" } } },
        put: {
          summary: "Create or replace a key (db:<slug>:write). Supports If-Match and If-None-Match: *.",
          requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/SetBody" } } } },
          responses: { 200: { description: "Updated" }, 201: { description: "Created" }, 412: err, 413: err },
        },
        patch: {
          summary: "Increment (`incr`), or change ttl/metadata without touching the value",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    incr: { type: "number" },
                    ttl: { type: ["number", "null"] },
                    expiresAt: { type: ["string", "null"] },
                    metadata: { type: ["object", "null"] },
                    ifVersion: { type: "integer" },
                  },
                },
              },
            },
          },
          responses: { 200: { description: "OK" }, 404: err, 409: err, 412: err },
        },
        delete: {
          summary: "Delete a key (db:<slug>:write). Supports If-Match.",
          responses: { 200: { description: "{ deleted: boolean }" }, 412: err },
        },
      },
      "/api/v1/databases/{db}/batch": {
        parameters: [db],
        post: {
          summary:
            "Run up to 500 operations. With atomic=true, all writes commit in a single atomic spreadsheet update or none do.",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ops"],
                  properties: {
                    ops: { type: "array", items: { $ref: "#/components/schemas/Op" } },
                    atomic: { type: "boolean" },
                    consistent: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: { 200: { description: "{ ok, results[] }" } },
        },
      },
      "/api/v1/api-keys": {
        get: { summary: "List API keys (keys:read)", responses: { 200: { description: "OK" } } },
        post: {
          summary: "Create an API key (keys:write). Only scopes you hold can be granted. The token is returned once.",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["name", "scopes"],
                  properties: {
                    name: { type: "string" },
                    scopes: { type: "array", items: { type: "string" } },
                    expiresAt: { type: ["string", "null"], format: "date-time" },
                  },
                },
              },
            },
          },
          responses: { 201: { description: "{ key, token }" } },
        },
      },
      "/api/v1/api-keys/{id}": {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        delete: {
          summary: "Revoke a key (keys:write); with purge=true delete a revoked key",
          parameters: [{ name: "purge", in: "query", schema: { type: "boolean" } }],
          responses: { 200: { description: "OK" } },
        },
      },
    },
  };
}
