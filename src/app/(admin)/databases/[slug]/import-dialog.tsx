"use client";

import { useState, useTransition } from "react";
import { Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { FormError } from "@/components/app/form-error";
import { importKeysAction } from "../../actions";

export function ImportDialog({
  slug,
  open,
  onOpenChange,
  onImported,
}: {
  slug: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onImported: () => void;
}) {
  const [json, setJson] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import keys</DialogTitle>
          <DialogDescription>
            Paste or upload a JSON object of <code className="font-mono">{`{ "key": value }`}</code> pairs — the same format
            Export produces. Writes go in batches of 500.
          </DialogDescription>
        </DialogHeader>
        <FormError message={error} />
        <Textarea
          value={json}
          onChange={(e) => setJson(e.target.value)}
          placeholder={'{\n  "users/1": {"name": "Ada"},\n  "counter": 42\n}'}
          className="min-h-48 font-mono text-xs"
          spellCheck={false}
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={overwrite} onCheckedChange={(v) => setOverwrite(!!v)} />
            Overwrite existing keys
          </label>
          <Button variant="outline" size="sm" nativeButton={false} render={<label />}>
            <Upload /> Choose file
            <input
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setJson(await f.text());
              }}
            />
          </Button>
        </div>
        <DialogFooter>
          <Button
            disabled={pending || !json.trim()}
            onClick={() =>
              start(async () => {
                setError(null);
                const res = await importKeysAction(slug, json, overwrite);
                if (!res.ok) return setError(res.error);
                toast.success(
                  `Imported ${res.data.written} keys${res.data.skipped ? `, skipped ${res.data.skipped} existing` : ""}`,
                );
                setJson("");
                onOpenChange(false);
                onImported();
              })
            }
          >
            {pending && <Loader2 className="animate-spin" />}
            Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
