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

  const ts = `// Copy sdk/sheetkv.ts from the SheetKV repository into your project.
import { SheetKV } from "./sheetkv";

const kv = new SheetKV({ url: "${origin}", apiKey: process.env.KV_KEY! });
const db = kv.db("${slug}");

await db.set("users/42", { name: "Ada" }, { ttl: 86_400 });
const user = await db.get<{ name: string }>("users/42"); // null if missing

await db.incr("visits");

// Optimistic concurrency
const entry = await db.getEntry("users/42");
if (entry) await db.set("users/42", { ...entry.value as object, admin: true }, { ifVersion: entry.version });

// All-or-nothing
await db.transaction([
  { op: "set", key: "orders/1", value: { total: 10 }, ifVersion: 0 },
  { op: "incr", key: "orders/count" },
]);

for await (const e of db.entries({ prefix: "users/" })) console.log(e.key, e.value);`;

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
              <TabsTrigger value="ts">TypeScript SDK</TabsTrigger>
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
