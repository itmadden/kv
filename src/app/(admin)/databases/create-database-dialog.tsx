"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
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
import { Textarea } from "@/components/ui/textarea";
import { FormError } from "@/components/app/form-error";
import { createDatabaseAction } from "../actions";

export function CreateDatabaseDialog() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slug, setSlug] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>
        <Plus /> New database
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Create database</DialogTitle>
          <DialogDescription>A new tab named kv_{slug || "<slug>"} will be added to the spreadsheet.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          action={(fd) =>
            start(async () => {
              setError(null);
              const ttl = Number(fd.get("cacheTtl") ?? 5);
              const res = await createDatabaseAction({
                slug,
                name: String(fd.get("name") ?? "") || undefined,
                description: String(fd.get("description") ?? ""),
                cacheTtlMs: Number.isFinite(ttl) ? Math.round(ttl * 1000) : undefined,
              });
              if (!res.ok) return setError(res.error);
              toast.success(`Database ${res.data.slug} created`);
              setOpen(false);
              setSlug("");
              router.push(`/databases/${res.data.slug}`);
            })
          }
        >
          <FormError message={error} />
          <div className="grid gap-2">
            <Label htmlFor="slug">Slug</Label>
            <Input
              id="slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "-"))}
              placeholder="my-app"
              className="font-mono"
              required
              maxLength={63}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">Used in API URLs and scopes. Can&apos;t be changed later.</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="name">Display name</Label>
            <Input id="name" name="name" placeholder="My App" maxLength={100} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="description">Description</Label>
            <Textarea id="description" name="description" maxLength={500} rows={2} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cacheTtl">Read cache (seconds)</Label>
            <Input id="cacheTtl" name="cacheTtl" type="number" min={0} max={600} step="0.5" defaultValue={5} />
            <p className="text-xs text-muted-foreground">
              How long each server instance may serve reads from memory. Writes are always read-your-writes; use 0 for
              strictly fresh reads (uses more Sheets API quota).
            </p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending || !slug}>
              {pending && <Loader2 className="animate-spin" />}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
