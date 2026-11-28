"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Braces, Loader2, RotateCcw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormError } from "@/components/app/form-error";
import { TimeAgo } from "@/components/app/time-ago";
import { CopyButton } from "@/components/app/copy-button";
import { deleteKeysAction, getKeyAction, setKeyAction } from "../../actions";
import type { KvEntry } from "@/lib/kv/engine";

type ExpiryMode = "keep" | "none" | "ttl";

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return `array[${v.length}]`;
  return typeof v;
}

export function KeyEditor({
  slug,
  keyName,
  defaultPrefix,
  canWrite,
  onClose,
  onChanged,
}: {
  slug: string;
  keyName: string | null;
  defaultPrefix: string;
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const isNew = keyName === null;
  const [open, setOpen] = useState(true);
  const [entry, setEntry] = useState<KvEntry | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [key, setKey] = useState(keyName ?? defaultPrefix);
  const [value, setValue] = useState(isNew ? "{\n  \n}" : "");
  const [metadata, setMetadata] = useState("");
  const [expiry, setExpiry] = useState<ExpiryMode>(isNew ? "none" : "keep");
  const [ttl, setTtl] = useState("3600");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const fetchEntry = () => {
    if (!keyName) return;
    void getKeyAction(slug, keyName).then((res) => {
      setLoading(false);
      if (!res.ok) return setError(res.error);
      if (!res.data) return setError("This key no longer exists.");
      setEntry(res.data);
      setValue(JSON.stringify(res.data.value, null, 2));
      setMetadata(res.data.metadata ? JSON.stringify(res.data.metadata, null, 2) : "");
      setExpiry("keep");
    });
  };

  const reload = () => {
    setLoading(true);
    setError(null);
    fetchEntry();
  };

   
  useEffect(fetchEntry, [slug, keyName]);

  const parsed = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(value) as unknown };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Invalid JSON" };
    }
  }, [value]);

  const close = () => {
    setOpen(false);
    setTimeout(onClose, 200);
  };

  const save = () =>
    start(async () => {
      setError(null);
      if (!parsed.ok) return setError(`Value is not valid JSON: ${parsed.error}`);
      const ttlSeconds = Number(ttl);
      if (expiry === "ttl" && !(ttlSeconds > 0)) return setError("TTL must be a positive number of seconds");
      const res = await setKeyAction(slug, key, {
        valueJson: value,
        metadataJson: metadata,
        ifVersion: isNew ? 0 : entry?.version,
        ...(expiry === "keep" ? { keepTtl: true } : expiry === "none" ? { ttl: null } : { ttl: ttlSeconds }),
      });
      if (!res.ok) {
        if (res.code === "version_mismatch") {
          return setError("This key was changed by someone else since you opened it. Reload to see the latest value.");
        }
        if (res.code === "already_exists") return setError("A key with this name already exists.");
        return setError(res.error);
      }
      toast.success(isNew ? "Key created" : `Saved (version ${res.data?.version})`);
      onChanged();
      close();
    });

  const remove = () =>
    start(async () => {
      if (!keyName || !confirm(`Delete "${keyName}"?`)) return;
      const res = await deleteKeysAction(slug, [keyName]);
      if (!res.ok) return setError(res.error);
      toast.success("Key deleted");
      onChanged();
      close();
    });

  return (
    <Sheet open={open} onOpenChange={(o) => !o && close()}>
      <SheetContent className="flex w-full flex-col gap-0 sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2">
            {isNew ? "New key" : <span className="truncate font-mono">{keyName}</span>}
            {!isNew && keyName && <CopyButton value={keyName} />}
          </SheetTitle>
          <SheetDescription render={<div />}>
            {entry ? (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <span>version {entry.version}</span>
                <span>
                  created <TimeAgo iso={entry.createdAt} />
                </span>
                <span>
                  updated <TimeAgo iso={entry.updatedAt} />
                </span>
                {entry.expiresAt && (
                  <span>
                    expires <TimeAgo iso={entry.expiresAt} />
                  </span>
                )}
              </div>
            ) : isNew ? (
              "Values can be any JSON: objects, arrays, strings (in quotes), numbers, booleans or null."
            ) : null}
          </SheetDescription>
        </SheetHeader>

        <div className="grid flex-1 content-start gap-4 overflow-y-auto p-4">
          <FormError message={error} />
          {loading ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
          ) : (
            <>
              {isNew && (
                <div className="grid gap-2">
                  <Label htmlFor="kv-key">Key</Label>
                  <Input id="kv-key" value={key} onChange={(e) => setKey(e.target.value)} className="font-mono" autoFocus />
                </div>
              )}
              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="kv-value">Value</Label>
                  <div className="flex items-center gap-2">
                    {parsed.ok ? (
                      <Badge variant="secondary" className="font-mono text-[11px]">
                        {typeOf(parsed.value)}
                      </Badge>
                    ) : (
                      <Badge variant="destructive">invalid JSON</Badge>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={!parsed.ok}
                      onClick={() => parsed.ok && setValue(JSON.stringify(parsed.value, null, 2))}
                    >
                      <Braces /> Format
                    </Button>
                  </div>
                </div>
                <Textarea
                  id="kv-value"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  readOnly={!canWrite}
                  spellCheck={false}
                  className="min-h-64 font-mono text-xs leading-relaxed"
                  aria-invalid={!parsed.ok}
                />
                <p className="text-right text-xs text-muted-foreground">
                  {parsed.ok ? JSON.stringify(parsed.value).length.toLocaleString() : value.length.toLocaleString()} / 49,000
                  chars
                </p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="kv-meta">Metadata (optional JSON object)</Label>
                <Textarea
                  id="kv-meta"
                  value={metadata}
                  onChange={(e) => setMetadata(e.target.value)}
                  readOnly={!canWrite}
                  placeholder='{"contentType": "application/json"}'
                  spellCheck={false}
                  className="min-h-16 font-mono text-xs"
                />
              </div>
              {canWrite && (
                <div className="grid gap-2">
                  <Label>Expiry</Label>
                  <div className="flex gap-2">
                    <Select
                      items={[
                        ...(isNew ? [] : [{ label: "Keep current", value: "keep" }]),
                        { label: "Never expires", value: "none" },
                        { label: "Expires in…", value: "ttl" },
                      ]}
                      value={expiry}
                      onValueChange={(v) => setExpiry(v as ExpiryMode)}
                    >
                      <SelectTrigger className="w-44">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {!isNew && <SelectItem value="keep">Keep current</SelectItem>}
                        <SelectItem value="none">Never expires</SelectItem>
                        <SelectItem value="ttl">Expires in…</SelectItem>
                      </SelectContent>
                    </Select>
                    {expiry === "ttl" && (
                      <div className="flex items-center gap-2">
                        <Input type="number" min={1} value={ttl} onChange={(e) => setTtl(e.target.value)} className="w-28" />
                        <span className="text-sm text-muted-foreground">seconds</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {canWrite && (
          <SheetFooter className="flex-row border-t">
            {!isNew && (
              <Button variant="destructive" onClick={remove} disabled={pending}>
                <Trash2 /> Delete
              </Button>
            )}
            {!isNew && (
              <Button variant="ghost" onClick={reload} disabled={pending || loading}>
                <RotateCcw /> Reload
              </Button>
            )}
            <Button className="ml-auto" onClick={save} disabled={pending || loading || !key}>
              {pending ? <Loader2 className="animate-spin" /> : <Save />}
              {isNew ? "Create" : "Save"}
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
