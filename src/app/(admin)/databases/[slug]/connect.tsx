import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton } from "@/components/app/copy-button";

function Snippet({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-muted p-4 pr-12 font-mono text-xs leading-relaxed">{code}</pre>
      <CopyButton value={code} className="absolute top-2 right-2" />
    </div>
  );
}

export function ConnectPanel({ slug, origin }: { slug: string; origin: string }) {
  const base = `${origin}/api/v1/databases/${slug}`;
  const curl = `export KV_KEY="kv_..."   # an API key with db:${slug}:read / db:${slug}:write

# Write (with optional TTL in seconds and optimistic concurrency)
curl -X PUT "${base}/keys/users/42" \\
  -H "Authorization: Bearer $KV_KEY" -H "Content-Type: application/json" \\
  -d '{"value": {"name": "Ada"}, "ttl": 86400}'

# Read
curl "${base}/keys/users/42" -H "Authorization: Bearer $KV_KEY"

# Atomic counter
curl -X PATCH "${base}/keys/visits" \\
  -H "Authorization: Bearer $KV_KEY" -H "Content-Type: application/json" -d '{"incr": 1}'

# List by prefix
curl "${base}/keys?prefix=users/&limit=100" -H "Authorization: Bearer $KV_KEY"

# Atomic multi-key transaction
curl -X POST "${base}/batch" \\
  -H "Authorization: Bearer $KV_KEY" -H "Content-Type: application/json" \\
  -d '{"atomic": true, "ops": [
        {"op": "set", "key": "a", "value": 1, "ifVersion": 0},
        {"op": "incr", "key": "count"}
      ]}'`;

  const ts = `const KV = "${base}";
const headers = { Authorization: \`Bearer \${process.env.KV_KEY}\`, "Content-Type": "application/json" };

export async function kvGet<T>(key: string): Promise<T | null> {
  const res = await fetch(\`\${KV}/keys/\${encodeURIComponent(key)}\`, { headers });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error((await res.json()).error.message);
  return (await res.json()).value as T;
}

export async function kvSet(key: string, value: unknown, opts: { ttl?: number; ifVersion?: number } = {}) {
  const res = await fetch(\`\${KV}/keys/\${encodeURIComponent(key)}\`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ value, ...opts }),
  });
  if (!res.ok) throw new Error((await res.json()).error.message);
  return res.json(); // { key, value, version, ... }
}`;

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Connect to {slug}</CardTitle>
          <CardDescription>
            <Link href={`/api-keys?db=${slug}`} className="underline underline-offset-4">
              Create an API key
            </Link>{" "}
            scoped to this database (optionally to a key prefix), then call the REST API.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="curl">
            <TabsList>
              <TabsTrigger value="curl">curl</TabsTrigger>
              <TabsTrigger value="ts">TypeScript</TabsTrigger>
            </TabsList>
            <TabsContent value="curl" className="mt-3">
              <Snippet code={curl} />
            </TabsContent>
            <TabsContent value="ts" className="mt-3">
              <Snippet code={ts} />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
