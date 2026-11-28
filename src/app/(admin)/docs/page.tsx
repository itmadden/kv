import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app/page-header";
import { requireSession, requestContext } from "@/lib/auth/session";
import { openApiSpec } from "@/lib/api/openapi";
import { GLOBAL_SCOPES, SCOPE_DESCRIPTIONS } from "@/lib/auth/scopes";
import { LIMITS } from "@/lib/kv/engine";

export const metadata: Metadata = { title: "API docs" };

const METHOD_COLORS: Record<string, string> = {
  get: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  head: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  put: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  patch: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  post: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  delete: "bg-red-500/15 text-red-700 dark:text-red-300",
};

export default async function DocsPage() {
  await requireSession();
  const { origin } = await requestContext();
  const spec = openApiSpec(origin);
  const endpoints = Object.entries(spec.paths).flatMap(([path, ops]) =>
    Object.entries(ops as Record<string, { summary?: string }>)
      .filter(([m]) => m !== "parameters")
      .map(([method, op]) => ({ path, method, summary: op.summary ?? "" })),
  );

  return (
    <>
      <PageHeader
        title="API reference"
        description={
          <>
            Base URL <code className="font-mono">{origin}</code>. Machine-readable spec:{" "}
            <a href="/api/v1/openapi.json" className="underline underline-offset-4">
              /api/v1/openapi.json
            </a>
          </>
        }
      />
      <div className="grid gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Authentication</CardTitle>
            <CardDescription>
              Send an API key as <code className="font-mono">Authorization: Bearer kv_…</code> (or{" "}
              <code className="font-mono">X-API-Key</code>). Errors are JSON:{" "}
              <code className="font-mono">{`{"error":{"code","message"}}`}</code>.
            </CardDescription>
          </CardHeader>
        </Card>

        <Card className="pb-0">
          <CardHeader>
            <CardTitle>Endpoints</CardTitle>
          </CardHeader>
          <Table>
            <TableBody>
              {endpoints.map((e) => (
                <TableRow key={e.method + e.path}>
                  <TableCell className="w-20">
                    <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase ${METHOD_COLORS[e.method]}`}>
                      {e.method}
                    </span>
                  </TableCell>
                  <TableCell className="font-mono text-xs whitespace-nowrap">{e.path}</TableCell>
                  <TableCell className="text-sm whitespace-normal text-muted-foreground">{e.summary}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        <Card className="pb-0">
          <CardHeader>
            <CardTitle>Scopes</CardTitle>
            <CardDescription>
              Database scopes take the form <code className="font-mono">db:&lt;slug|*&gt;:&lt;read|write&gt;[:&lt;key prefix&gt;]</code>.
              Write does not imply read.
            </CardDescription>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Scope</TableHead>
                <TableHead>Grants</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {GLOBAL_SCOPES.map((s) => (
                <TableRow key={s}>
                  <TableCell className="font-mono text-xs">{s}</TableCell>
                  <TableCell className="text-sm whitespace-normal">{SCOPE_DESCRIPTIONS[s]}</TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell className="font-mono text-xs">db:orders:read</TableCell>
                <TableCell className="text-sm whitespace-normal">Read any key in the orders database</TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-mono text-xs">db:*:write</TableCell>
                <TableCell className="text-sm whitespace-normal">Write keys in every database</TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-mono text-xs">db:app:write:sessions/</TableCell>
                <TableCell className="text-sm whitespace-normal">Write only keys starting with sessions/ in app</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Consistency</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm text-muted-foreground">
              <p>
                <b className="text-foreground">Writes</b> are group-committed: concurrent writes on a server instance
                share one fresh read and one atomic spreadsheet update. Batches with <code>atomic: true</code> apply all
                or nothing.
              </p>
              <p>
                <b className="text-foreground">Reads</b> are served from a per-instance snapshot cached for the
                database&apos;s read-cache TTL. You always read your own writes on the same instance. Pass{" "}
                <code>consistent=true</code> for a fresh read.
              </p>
              <p>
                <b className="text-foreground">Optimistic concurrency</b>: every key has a <code>version</code>. Use{" "}
                <code>ifVersion</code> / <code>If-Match</code> to compare-and-swap, and <code>ifVersion: 0</code> or{" "}
                <code>If-None-Match: *</code> to create only.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Limits</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-1 text-sm">
              {[
                ["Key length", `${LIMITS.keyLength.toLocaleString()} chars`],
                ["Value size (JSON)", `${LIMITS.valueChars.toLocaleString()} chars`],
                ["Metadata size", `${LIMITS.metadataChars.toLocaleString()} chars`],
                ["Ops per batch", String(LIMITS.batchOps)],
                ["Keys per list page", LIMITS.listLimit.toLocaleString()],
                ["Spreadsheet size", "10M cells (Google limit)"],
                ["Sheets API quota", "≈60 reads + 60 writes / min per service account (default)"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 border-b py-1 last:border-0">
                  <span className="text-muted-foreground">{k}</span>
                  <Badge variant="outline">{v}</Badge>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
