import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Separator } from "@/components/ui/separator";
import { AppSidebar } from "@/components/app/app-sidebar";
import { requireSession } from "@/lib/auth/session";
import { listDatabases } from "@/lib/services/databases";
import { hasScope } from "@/lib/auth/scopes";

export default async function AdminLayout({ children }: LayoutProps<"/">) {
  // Pages enforce password-change / 2FA requirements; the layout must still render /account.
  const { user, principal } = await requireSession({ allowPasswordChange: true });
  const databases = await listDatabases(principal);
  return (
    <SidebarProvider>
      <AppSidebar
        user={{ username: user.username, role: user.role }}
        databases={databases.map((d) => ({ slug: d.slug, name: d.name }))}
        canManageUsers={hasScope(principal.scopes, "users:read")}
      />
      <SidebarInset>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 h-4" />
          <span className="text-sm text-muted-foreground">Admin</span>
        </header>
        <main className="flex-1 p-4 md:p-6">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}
