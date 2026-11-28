"use client";

import { useState, useTransition } from "react";
import { Loader2, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { compactDatabaseAction, deleteDatabaseAction, updateDatabaseAction } from "../../actions";
import type { DatabaseView } from "@/lib/services/databases";

export function DatabaseSettings({ db, reclaimable }: { db: DatabaseView; reclaimable: number }) {
  const [pending, start] = useTransition();
  const [compacting, startCompact] = useTransition();
  const [deleting, startDelete] = useTransition();
  const [confirm, setConfirm] = useState("");
  const [purge, setPurge] = useState(false);

  return (
    <div className="grid max-w-3xl gap-6">
      <Card>
        <CardHeader>
          <CardTitle>General</CardTitle>
        </CardHeader>
        <form
          action={(fd) =>
            start(async () => {
              const res = await updateDatabaseAction(db.slug, {
                name: String(fd.get("name")),
                description: String(fd.get("description")),
                cacheTtlMs: Math.round(Number(fd.get("cacheTtl")) * 1000),
              });
              if (res.ok) toast.success("Saved");
              else toast.error(res.error);
            })
          }
        >
          <CardContent className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="name">Display name</Label>
              <Input id="name" name="name" defaultValue={db.name} required maxLength={100} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="description">Description</Label>
              <Textarea id="description" name="description" defaultValue={db.description} maxLength={500} rows={2} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="cacheTtl">Read cache (seconds)</Label>
              <Input
                id="cacheTtl"
                name="cacheTtl"
                type="number"
                min={0}
                max={600}
                step="0.5"
                defaultValue={db.cacheTtlMs / 1000}
                className="max-w-40"
              />
              <p className="text-xs text-muted-foreground">
                Each server instance caches the whole tab for this long. Clients can always force a fresh read with{" "}
                <code>?consistent=true</code>.
              </p>
            </div>
          </CardContent>
          <CardFooter className="mt-4 border-t pt-4">
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="animate-spin" />}
              Save changes
            </Button>
          </CardFooter>
        </form>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Compact</CardTitle>
          <CardDescription>
            Deleted keys leave empty rows behind, and expired keys stay until they are overwritten. Compaction rewrites
            the tab, sorted by key, without them. Writes pause for a few seconds while it runs.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button
            variant="outline"
            disabled={compacting}
            onClick={() =>
              startCompact(async () => {
                const res = await compactDatabaseAction(db.slug);
                if (res.ok) toast.success(`Compacted: removed ${res.data.removedRows} rows`);
                else toast.error(res.error);
              })
            }
          >
            {compacting ? <Loader2 className="animate-spin" /> : <Sparkles />}
            Compact now {reclaimable > 0 && `(${reclaimable} reclaimable)`}
          </Button>
        </CardFooter>
      </Card>

      <Card className="ring-destructive/30">
        <CardHeader>
          <CardTitle className="text-destructive">Delete database</CardTitle>
          <CardDescription>
            Removes the database and revokes access through it. By default the tab is renamed and hidden in the
            spreadsheet, so you can still recover the data.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="destructive" />}>
              <Trash2 /> Delete database
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {db.slug}?</AlertDialogTitle>
                <AlertDialogDescription>
                  API keys scoped to this database will stop working for it. Type <b>{db.slug}</b> to confirm.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} className="font-mono" />
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={purge} onCheckedChange={(v) => setPurge(!!v)} className="mt-0.5" />
                <span>
                  Permanently delete the tab too. <span className="text-muted-foreground">This cannot be undone.</span>
                </span>
              </label>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={confirm !== db.slug || deleting}
                  onClick={() =>
                    startDelete(async () => {
                      const res = await deleteDatabaseAction(db.slug, purge);
                      if (res && !res.ok) toast.error(res.error);
                    })
                  }
                >
                  {deleting && <Loader2 className="animate-spin" />}
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardFooter>
      </Card>
    </div>
  );
}
