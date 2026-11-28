import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app/page-header";
import { TimeAgo } from "@/components/app/time-ago";
import { requireSession } from "@/lib/auth/session";
import { listApiKeys } from "@/lib/services/api-keys";
import { listDatabases } from "@/lib/services/databases";
import { hasScope } from "@/lib/auth/scopes";
import { CreateKeyDialog } from "./create-key-dialog";
import { KeyActions } from "./key-actions";

export const metadata: Metadata = { title: "API keys" };

export default async function ApiKeysPage({ searchParams }: PageProps<"/api-keys">) {
  const { principal } = await requireSession();
  const sp = await searchParams;
  const canWrite = hasScope(principal.scopes, "keys:write");
  const [keys, databases] = await Promise.all([
    hasScope(principal.scopes, "keys:read") ? listApiKeys(principal) : Promise.resolve([]),
    listDatabases(principal),
  ]);
  const presetDb = typeof sp.db === "string" ? sp.db : undefined;

  return (
    <>
      <PageHeader
        title="API keys"
        description="Bearer tokens for the REST API. Scope each key to exactly what it needs."
        actions={canWrite && <CreateKeyDialog databases={databases.map((d) => d.slug)} presetDb={presetDb} />}
      />
      {keys.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <KeyRound className="size-10 text-muted-foreground" />
            <p className="font-medium">No API keys yet</p>
          </CardContent>
        </Card>
      ) : (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Scopes</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden lg:table-cell">Last used</TableHead>
                <TableHead className="hidden lg:table-cell">Expires</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((k) => (
                <TableRow key={k.id} className={k.status !== "active" ? "opacity-60" : undefined}>
                  <TableCell>
                    <div className="font-medium">{k.name}</div>
                    <div className="font-mono text-xs text-muted-foreground">{k.prefix}…</div>
                  </TableCell>
                  <TableCell>
                    <div className="flex max-w-md flex-wrap gap-1">
                      {k.scopes.slice(0, 6).map((s) => (
                        <Badge key={s} variant="secondary" className="font-mono text-[11px]">
                          {s}
                        </Badge>
                      ))}
                      {k.scopes.length > 6 && <Badge variant="outline">+{k.scopes.length - 6}</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={k.status === "active" ? "default" : k.status === "revoked" ? "destructive" : "outline"}>
                      {k.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    <TimeAgo iso={k.lastUsedAt} fallback="never" />
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    <TimeAgo iso={k.expiresAt} fallback="never" />
                  </TableCell>
                  <TableCell>{canWrite && <KeyActions id={k.id} name={k.name} revoked={k.status === "revoked"} />}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </>
  );
}
