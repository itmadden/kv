import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app/page-header";
import { TimeAgo } from "@/components/app/time-ago";
import { requireSession } from "@/lib/auth/session";
import { listAudit } from "@/lib/services/audit";
import { hasScope } from "@/lib/auth/scopes";
import { PruneButton } from "./prune-button";

export const metadata: Metadata = { title: "Audit log" };

const FILTERS = [
  { label: "All", value: "" },
  { label: "Sign-ins", value: "auth." },
  { label: "Databases", value: "database." },
  { label: "API keys", value: "apikey." },
  { label: "Users", value: "user." },
  { label: "Account", value: "account." },
];

export default async function AuditPage({ searchParams }: PageProps<"/audit">) {
  const { principal } = await requireSession();
  const sp = await searchParams;
  const action = typeof sp.action === "string" ? sp.action : "";
  const events = await listAudit(principal, { limit: 200, action: action || undefined });

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Administrative and security events (data reads/writes are not logged). Newest 200 shown."
        actions={hasScope(principal.scopes, "admin") && <PruneButton />}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link key={f.value} href={f.value ? `/audit?action=${f.value}` : "/audit"}>
            <Badge variant={action === f.value ? "default" : "outline"}>{f.label}</Badge>
          </Link>
        ))}
      </div>
      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Actor</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Target</TableHead>
              <TableHead className="hidden lg:table-cell">Details</TableHead>
              <TableHead className="hidden lg:table-cell">IP</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  No events.
                </TableCell>
              </TableRow>
            )}
            {events.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="whitespace-nowrap">
                  <TimeAgo iso={e.ts} />
                </TableCell>
                <TableCell className="font-mono text-xs">{e.actor}</TableCell>
                <TableCell>
                  <Badge
                    variant={e.action.includes("failed") || e.action.includes("delete") ? "destructive" : "secondary"}
                    className="font-mono text-[11px]"
                  >
                    {e.action}
                  </Badge>
                </TableCell>
                <TableCell className="font-mono text-xs">{e.target}</TableCell>
                <TableCell className="hidden max-w-xs truncate font-mono text-xs text-muted-foreground lg:table-cell">
                  {e.details ? JSON.stringify(e.details) : ""}
                </TableCell>
                <TableCell className="hidden font-mono text-xs text-muted-foreground lg:table-cell">{e.ip}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
