import type { Metadata } from "next";
import Link from "next/link";
import { Activity, Database, ExternalLink, KeyRound, Sheet, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/app/page-header";
import { requireSession } from "@/lib/auth/session";
import { listDatabases, spreadsheetUsage } from "@/lib/services/databases";
import { listApiKeys } from "@/lib/services/api-keys";
import { hasScope } from "@/lib/auth/scopes";
import { metrics } from "@/lib/sheets/metrics";
import { getDriver } from "@/lib/sheets";
import { tables } from "@/lib/store/schema";

export const metadata: Metadata = { title: "Overview" };

export default async function DashboardPage() {
  const { user, principal } = await requireSession();
  const t = await tables();
  const [databases, usage, keys, passkeys] = await Promise.all([
    listDatabases(principal),
    spreadsheetUsage(),
    hasScope(principal.scopes, "keys:read") ? listApiKeys(principal) : Promise.resolve([]),
    t.passkeys.all(),
  ]);
  const m = metrics.snapshot();
  const pct = (usage.cells / usage.cellLimit) * 100;
  const has2fa = user.totp_enabled || passkeys.some((p) => p.user_id === user.id);
  const isMemory = getDriver().kind === "memory";

  return (
    <>
      <PageHeader
        title={`Welcome back, ${user.username}`}
        description="Your key-value store, backed by a single Google Sheets document."
        actions={
          !isMemory && (
            <Button variant="outline" nativeButton={false} render={<a href={usage.url} target="_blank" rel="noreferrer" />}>
              <Sheet /> Open spreadsheet <ExternalLink className="size-3" />
            </Button>
          )
        }
      />
      {isMemory && (
        <Alert className="mb-6">
          <ShieldAlert />
          <AlertTitle>In-memory driver</AlertTitle>
          <AlertDescription>
            KV_SHEETS_DRIVER=memory is set. Data is stored in a local file, not Google Sheets. Use this for development only.
          </AlertDescription>
        </Alert>
      )}
      {!has2fa && (
        <Alert className="mb-6">
          <ShieldAlert />
          <AlertTitle>Protect your account</AlertTitle>
          <AlertDescription>
            You haven&apos;t set up two-factor authentication.{" "}
            <Link href="/account" className="font-medium underline underline-offset-4">
              Add a passkey or authenticator app
            </Link>
            .
          </AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <Database className="size-4" /> Databases
            </CardDescription>
            <CardTitle className="text-3xl tabular-nums">{databases.length}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <KeyRound className="size-4" /> Active API keys
            </CardDescription>
            <CardTitle className="text-3xl tabular-nums">{keys.filter((k) => k.status === "active").length}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <Sheet className="size-4" /> Spreadsheet cells
            </CardDescription>
            <CardTitle className="text-3xl tabular-nums">{pct < 0.1 ? "<0.1" : pct.toFixed(1)}%</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary" style={{ width: `${Math.max(1, Math.min(100, pct))}%` }} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {usage.cells.toLocaleString()} of {usage.cellLimit.toLocaleString()} cells across {usage.tabs} tabs
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription className="flex items-center gap-2">
              <Activity className="size-4" /> Sheets API (this instance, 60s)
            </CardDescription>
            <CardTitle className="text-3xl tabular-nums">
              {m.readsLastMinute}
              <span className="text-base font-normal text-muted-foreground"> reads · </span>
              {m.writesLastMinute}
              <span className="text-base font-normal text-muted-foreground"> writes</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            p50 {m.p50LatencyMs}ms · p95 {m.p95LatencyMs}ms · {m.rateLimited} rate-limited
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Databases</CardTitle>
            <CardDescription>Each database is a tab in the spreadsheet.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            {databases.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No databases yet.{" "}
                <Link href="/databases" className="underline underline-offset-4">
                  Create one
                </Link>
                .
              </p>
            )}
            {databases.slice(0, 8).map((db) => (
              <Link
                key={db.slug}
                href={`/databases/${db.slug}`}
                className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm hover:bg-muted"
              >
                <span className="font-mono">{db.slug}</span>
                <span className="truncate pl-4 text-muted-foreground">{db.name !== db.slug ? db.name : db.description}</span>
              </Link>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Quick start</CardTitle>
            <CardDescription>Create an API key, then:</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed">{`curl -X PUT $KV_URL/api/v1/databases/<db>/keys/hello \\
  -H "Authorization: Bearer $KV_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"value": {"world": true}, "ttl": 3600}'

curl $KV_URL/api/v1/databases/<db>/keys/hello \\
  -H "Authorization: Bearer $KV_KEY"`}</pre>
            <Link href="/docs" className="mt-3 inline-block text-sm underline underline-offset-4">
              Full API reference →
            </Link>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
