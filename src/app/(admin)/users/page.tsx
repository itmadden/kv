import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Fingerprint, Lock, Smartphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/app/page-header";
import { TimeAgo } from "@/components/app/time-ago";
import { requireSession } from "@/lib/auth/session";
import { hasScope } from "@/lib/auth/scopes";
import { listUsers } from "@/lib/services/users";
import { CreateUserDialog } from "./create-user-dialog";
import { UserActions } from "./user-actions";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage() {
  const { principal, user: me } = await requireSession();
  if (!hasScope(principal.scopes, "users:read")) redirect("/dashboard");
  const users = await listUsers(principal);
  const canWrite = hasScope(principal.scopes, "users:write");

  return (
    <>
      <PageHeader
        title="Users"
        description="People who can sign in to this admin panel. Owners manage users; admins manage data; viewers are read-only."
        actions={canWrite && <CreateUserDialog />}
      />
      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>User</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>2FA</TableHead>
              <TableHead className="hidden md:table-cell">Last sign-in</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <div className="flex items-center gap-2 font-medium">
                    {u.username}
                    {u.id === me.id && <Badge variant="outline">you</Badge>}
                    {u.locked && (
                      <Badge variant="destructive">
                        <Lock /> locked
                      </Badge>
                    )}
                    {u.mustChangePassword && <Badge variant="outline">must change password</Badge>}
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={u.role === "owner" ? "default" : "secondary"} className="capitalize">
                    {u.role}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    {u.totpEnabled && (
                      <Badge variant="secondary">
                        <Smartphone /> TOTP
                      </Badge>
                    )}
                    {u.passkeyCount > 0 && (
                      <Badge variant="secondary">
                        <Fingerprint /> {u.passkeyCount} passkey{u.passkeyCount > 1 ? "s" : ""}
                      </Badge>
                    )}
                    {!u.totpEnabled && u.passkeyCount === 0 && <span className="text-sm text-muted-foreground">none</span>}
                  </div>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <TimeAgo iso={u.lastLoginAt} fallback="never" />
                </TableCell>
                <TableCell>
                  {canWrite && u.id !== me.id && <UserActions id={u.id} username={u.username} role={u.role} />}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </>
  );
}
