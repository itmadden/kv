"use client";

import { useState, useTransition } from "react";
import { Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormError } from "@/components/app/form-error";
import { CopyButton } from "@/components/app/copy-button";
import { createUserAction } from "../actions";
import type { Role } from "@/lib/store/schema";

export const ROLES: { label: string; value: Role; description: string }[] = [
  { label: "Viewer", value: "viewer", description: "Read-only access to databases, keys and audit log" },
  { label: "Admin", value: "admin", description: "Manage databases, data and API keys" },
  { label: "Owner", value: "owner", description: "Everything, including managing users" },
];

export function CreateUserDialog() {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<Role>("admin");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ username: string; password: string } | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setCreated(null);
          setError(null);
        }
      }}
    >
      <DialogTrigger render={<Button />}>
        <UserPlus /> Add user
      </DialogTrigger>
      <DialogContent>
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>User created</DialogTitle>
              <DialogDescription>
                Share this temporary password with <b>{created.username}</b> through a secure channel. They&apos;ll
                be asked to change it when they first sign in.
              </DialogDescription>
            </DialogHeader>
            <div className="flex gap-2">
              <Input readOnly value={created.password} className="font-mono" />
              <CopyButton value={created.password} />
            </div>
            <DialogFooter>
              <Button onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="grid gap-4"
            action={(fd) =>
              start(async () => {
                setError(null);
                const res = await createUserAction({ username: String(fd.get("username")), role });
                if (!res.ok) return setError(res.error);
                setCreated({ username: res.data.user.username, password: res.data.temporaryPassword });
              })
            }
          >
            <DialogHeader>
              <DialogTitle>Add user</DialogTitle>
              <DialogDescription>A temporary password will be generated.</DialogDescription>
            </DialogHeader>
            <FormError message={error} />
            <div className="grid gap-2">
              <Label htmlFor="new-username">Username</Label>
              <Input id="new-username" name="username" required minLength={3} maxLength={32} autoComplete="off" />
            </div>
            <div className="grid gap-2">
              <Label>Role</Label>
              <Select items={ROLES} value={role} onValueChange={(v) => setRole(v as Role)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{ROLES.find((r) => r.value === role)?.description}</p>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={pending}>
                {pending && <Loader2 className="animate-spin" />}
                Create user
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
