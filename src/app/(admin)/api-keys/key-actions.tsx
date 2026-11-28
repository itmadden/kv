"use client";

import { useTransition } from "react";
import { Ban, MoreHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteApiKeyAction, revokeApiKeyAction } from "../actions";

export function KeyActions({ id, name, revoked }: { id: string; name: string; revoked: boolean }) {
  const [pending, start] = useTransition();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} />}>
        <MoreHorizontal />
        <span className="sr-only">Actions</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {!revoked ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() =>
              start(async () => {
                if (!confirm(`Revoke "${name}"? Applications using it will lose access within ~10 seconds.`)) return;
                const res = await revokeApiKeyAction(id);
                if (res.ok) toast.success("Key revoked");
                else toast.error(res.error);
              })
            }
          >
            <Ban /> Revoke
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            variant="destructive"
            onClick={() =>
              start(async () => {
                const res = await deleteApiKeyAction(id);
                if (res.ok) toast.success("Key deleted");
                else toast.error(res.error);
              })
            }
          >
            <Trash2 /> Delete record
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
