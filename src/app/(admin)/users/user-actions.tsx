"use client";

import { useState, useTransition } from "react";
import { KeyRound, MoreHorizontal, ShieldOff, Trash2, UserCog } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CopyButton } from "@/components/app/copy-button";
import { deleteUserAction, resetUser2faAction, resetUserPasswordAction, updateUserRoleAction } from "../actions";
import type { Role } from "@/lib/store/schema";
import { ROLES } from "./create-user-dialog";

export function UserActions({ id, username, role }: { id: string; username: string; role: Role }) {
  const [pending, start] = useTransition();
  const [tempPassword, setTempPassword] = useState<string | null>(null);

  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, msg: string) =>
    start(async () => {
      const res = await fn();
      if (res.ok) toast.success(msg);
      else toast.error(res.error);
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} />}>
          <MoreHorizontal />
          <span className="sr-only">Actions</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Change role</DropdownMenuLabel>
            {ROLES.filter((r) => r.value !== role).map((r) => (
              <DropdownMenuItem key={r.value} onClick={() => act(() => updateUserRoleAction(id, r.value), `${username} is now ${r.label}`)}>
                <UserCog /> Make {r.label.toLowerCase()}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() =>
              start(async () => {
                if (!confirm(`Reset ${username}'s password? They'll be signed out.`)) return;
                const res = await resetUserPasswordAction(id);
                if (res.ok) setTempPassword(res.data);
                else toast.error(res.error);
              })
            }
          >
            <KeyRound /> Reset password
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              if (confirm(`Remove all 2FA methods (TOTP and passkeys) for ${username}?`))
                act(() => resetUser2faAction(id), "2FA reset");
            }}
          >
            <ShieldOff /> Reset 2FA
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              if (confirm(`Delete ${username}? This cannot be undone.`)) act(() => deleteUserAction(id), "User deleted");
            }}
          >
            <Trash2 /> Delete user
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={!!tempPassword} onOpenChange={(o) => !o && setTempPassword(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Temporary password</DialogTitle>
            <DialogDescription>{username} must change it at next sign-in.</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input readOnly value={tempPassword ?? ""} className="font-mono" />
            <CopyButton value={tempPassword ?? ""} />
          </div>
          <DialogFooter>
            <Button onClick={() => setTempPassword(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
