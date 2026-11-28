import type { Metadata } from "next";
import Link from "next/link";
import { Database } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app/page-header";
import { TimeAgo } from "@/components/app/time-ago";
import { requireSession } from "@/lib/auth/session";
import { listDatabases } from "@/lib/services/databases";
import { hasScope } from "@/lib/auth/scopes";
import { CreateDatabaseDialog } from "./create-database-dialog";

export const metadata: Metadata = { title: "Databases" };

export default async function DatabasesPage() {
  const { principal } = await requireSession();
  const databases = await listDatabases(principal);
  const canWrite = hasScope(principal.scopes, "databases:write");

  return (
    <>
      <PageHeader
        title="Databases"
        description="Isolated key spaces. Each one is stored in its own tab of the spreadsheet."
        actions={canWrite && <CreateDatabaseDialog />}
      />
      {databases.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <Database className="size-10 text-muted-foreground" />
            <div>
              <p className="font-medium">No databases yet</p>
              <p className="text-sm text-muted-foreground">Create your first database to start storing keys.</p>
            </div>
            {canWrite && <CreateDatabaseDialog />}
          </CardContent>
        </Card>
      ) : (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Slug</TableHead>
                <TableHead>Name</TableHead>
                <TableHead className="hidden md:table-cell">Read cache</TableHead>
                <TableHead className="hidden md:table-cell">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {databases.map((db) => (
                <TableRow key={db.id}>
                  <TableCell>
                    <Link href={`/databases/${db.slug}`} className="font-mono font-medium hover:underline">
                      {db.slug}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div>{db.name}</div>
                    {db.description && <div className="max-w-md truncate text-xs text-muted-foreground">{db.description}</div>}
                  </TableCell>
                  <TableCell className="hidden tabular-nums md:table-cell">
                    {db.cacheTtlMs === 0 ? "off" : `${db.cacheTtlMs / 1000}s`}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <TimeAgo iso={db.createdAt} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </>
  );
}
