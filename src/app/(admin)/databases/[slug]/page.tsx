import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/app/page-header";
import { requireSession, requestContext } from "@/lib/auth/session";
import { getDatabase, getDatabaseStats } from "@/lib/services/databases";
import { isAppError } from "@/lib/errors";
import { dbAccess, hasScope } from "@/lib/auth/scopes";
import { getDriver } from "@/lib/sheets";
import { DatabaseSettings } from "./settings";
import { ConnectPanel } from "./connect";
import { StatsCards } from "./stats";
import { Explorer } from "./explorer";

export async function generateMetadata({ params }: PageProps<"/databases/[slug]">): Promise<Metadata> {
  return { title: (await params).slug };
}

export default async function DatabasePage({ params, searchParams }: PageProps<"/databases/[slug]">) {
  const { slug } = await params;
  const sp = await searchParams;
  const { principal } = await requireSession();
  const db = await getDatabase(principal, slug).catch((e) => {
    if (isAppError(e) && e.code === "database_not_found") notFound();
    throw e;
  });
  const stats = await getDatabaseStats(principal, slug);
  const { origin } = await requestContext();
  const canWriteDb = hasScope(principal.scopes, "databases:write");
  const canWriteKeys = !!dbAccess(principal.scopes, slug, "write");
  const tab = typeof sp.tab === "string" ? sp.tab : "explorer";

  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <span className="font-mono">{db.slug}</span>
            {db.name !== db.slug && <span className="text-base font-normal text-muted-foreground">{db.name}</span>}
          </span>
        }
        description={db.description || undefined}
        actions={
          getDriver().kind === "google" && (
            <Button variant="outline" size="sm" nativeButton={false} render={<a href={db.sheetUrl} target="_blank" rel="noreferrer" />}>
              View tab <ExternalLink className="size-3" />
            </Button>
          )
        }
      />
      <StatsCards stats={stats} />
      <Tabs defaultValue={tab} className="mt-6">
        <TabsList>
          <TabsTrigger value="explorer">Explorer</TabsTrigger>
          <TabsTrigger value="connect">Connect</TabsTrigger>
          {canWriteDb && <TabsTrigger value="settings">Settings</TabsTrigger>}
        </TabsList>
        <TabsContent value="explorer" className="mt-4">
          <Explorer slug={db.slug} canWrite={canWriteKeys} />
        </TabsContent>
        <TabsContent value="connect" className="mt-4">
          <ConnectPanel slug={db.slug} origin={origin} />
        </TabsContent>
        {canWriteDb && (
          <TabsContent value="settings" className="mt-4">
            <DatabaseSettings db={db} reclaimable={stats.reclaimableRows} />
          </TabsContent>
        )}
      </Tabs>
      <div className="mt-6 flex flex-wrap gap-2 text-xs text-muted-foreground">
        <Badge variant="outline">tab {db.sheetTitle}</Badge>
        <Badge variant="outline">generation {stats.generation}</Badge>
        <Badge variant="outline">cache {db.cacheTtlMs === 0 ? "off" : `${db.cacheTtlMs / 1000}s`}</Badge>
      </div>
    </>
  );
}
