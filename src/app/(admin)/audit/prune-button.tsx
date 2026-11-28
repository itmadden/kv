"use client";

import { useTransition } from "react";
import { Eraser, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { pruneAuditAction } from "../actions";

export function PruneButton() {
  const [pending, start] = useTransition();
  const prune = (days: number) =>
    start(async () => {
      if (!confirm(`Permanently delete audit events older than ${days} days?`)) return;
      const res = await pruneAuditAction(days);
      if (res.ok) toast.success(`Removed ${res.data.removed} events`);
      else toast.error(res.error);
    });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" disabled={pending} />}>
        {pending ? <Loader2 className="animate-spin" /> : <Eraser />} Prune
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Delete events older than</DropdownMenuLabel>
          {[30, 90, 365].map((d) => (
            <DropdownMenuItem key={d} onClick={() => prune(d)}>
              {d} days
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
