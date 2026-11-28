"use client";

import { useMemo, useState, useTransition } from "react";
import { AlertTriangle, Loader2, Plus, X } from "lucide-react";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FormError } from "@/components/app/form-error";
import { CopyButton } from "@/components/app/copy-button";
import { GLOBAL_SCOPES, SCOPE_DESCRIPTIONS, formatDbScope } from "@/lib/auth/scopes";
import { createApiKeyAction } from "../actions";

interface DbRow {
  id: number;
  db: string;
  read: boolean;
  write: boolean;
  prefix: string;
}

const EXPIRY = [
  { label: "Never", value: "never" },
  { label: "7 days", value: "7" },
  { label: "30 days", value: "30" },
  { label: "90 days", value: "90" },
  { label: "1 year", value: "365" },
];

export function CreateKeyDialog({ databases, presetDb }: { databases: string[]; presetDb?: string }) {
  const [open, setOpen] = useState(!!presetDb);
  const [name, setName] = useState(presetDb ? `${presetDb} app` : "");
  const [globals, setGlobals] = useState<string[]>([]);
  const [rows, setRows] = useState<DbRow[]>(
    presetDb ? [{ id: 1, db: presetDb, read: true, write: true, prefix: "" }] : [],
  );
  const [expiry, setExpiry] = useState("never");
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const scopes = useMemo(() => {
    const out = new Set(globals);
    for (const r of rows) {
      if (!r.db) continue;
      if (r.read) out.add(formatDbScope({ db: r.db, access: "read", prefix: r.prefix }));
      if (r.write) out.add(formatDbScope({ db: r.db, access: "write", prefix: r.prefix }));
    }
    return [...out];
  }, [globals, rows]);

  const reset = () => {
    setName("");
    setGlobals([]);
    setRows([]);
    setExpiry("never");
    setError(null);
    setToken(null);
  };

  const dbItems = [{ label: "All databases (*)", value: "*" }, ...databases.map((d) => ({ label: d, value: d }))];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger render={<Button />}>
        <Plus /> New API key
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        {token ? (
          <>
            <DialogHeader>
              <DialogTitle>Your new API key</DialogTitle>
              <DialogDescription>Copy it now — it won&apos;t be shown again.</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2">
              <Input readOnly value={token} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <CopyButton value={token} />
            </div>
            <Alert>
              <AlertTriangle />
              <AlertTitle>Store it securely</AlertTitle>
              <AlertDescription>
                Only a hash is kept. If you lose it, revoke the key and create a new one.
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <Button onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="grid gap-5"
            action={() =>
              start(async () => {
                setError(null);
                const expiresAt =
                  expiry === "never" ? null : new Date(Date.now() + Number(expiry) * 86400_000).toISOString();
                const res = await createApiKeyAction({ name, scopes, expiresAt });
                if (!res.ok) return setError(res.error);
                setToken(res.data.token);
              })
            }
          >
            <DialogHeader>
              <DialogTitle>Create API key</DialogTitle>
              <DialogDescription>Grant only the scopes this application needs.</DialogDescription>
            </DialogHeader>
            <FormError message={error} />
            <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
              <div className="grid gap-2">
                <Label htmlFor="key-name">Name</Label>
                <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
              </div>
              <div className="grid gap-2">
                <Label>Expires</Label>
                <Select items={EXPIRY} value={expiry} onValueChange={(v) => setExpiry(String(v))}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRY.map((e) => (
                      <SelectItem key={e.value} value={e.value}>
                        {e.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label>Database access</Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setRows((r) => [...r, { id: Date.now(), db: databases[0] ?? "*", read: true, write: false, prefix: "" }])
                  }
                >
                  <Plus /> Add database
                </Button>
              </div>
              {rows.length === 0 && (
                <p className="rounded-lg border border-dashed p-3 text-center text-sm text-muted-foreground">
                  No database access. Add a database to let this key read or write keys.
                </p>
              )}
              {rows.map((row) => {
                const update = (patch: Partial<DbRow>) =>
                  setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, ...patch } : r)));
                return (
                  <div key={row.id} className="grid items-center gap-2 rounded-lg border p-2 sm:grid-cols-[170px_auto_1fr_auto]">
                    <Select items={dbItems} value={row.db} onValueChange={(v) => update({ db: String(v) })}>
                      <SelectTrigger className="w-full font-mono text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {dbItems.map((d) => (
                          <SelectItem key={d.value} value={d.value} className="font-mono text-xs">
                            {d.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="flex items-center gap-3 px-1 text-sm">
                      <label className="flex items-center gap-1.5">
                        <Checkbox checked={row.read} onCheckedChange={(v) => update({ read: !!v })} /> Read
                      </label>
                      <label className="flex items-center gap-1.5">
                        <Checkbox checked={row.write} onCheckedChange={(v) => update({ write: !!v })} /> Write
                      </label>
                    </div>
                    <Input
                      placeholder="Key prefix (optional), e.g. users/"
                      value={row.prefix}
                      onChange={(e) => update({ prefix: e.target.value })}
                      className="font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setRows((rs) => rs.filter((r) => r.id !== row.id))}
                    >
                      <X />
                    </Button>
                  </div>
                );
              })}
            </div>

            <div className="grid gap-2">
              <Label>Management scopes</Label>
              <div className="grid gap-2 sm:grid-cols-2">
                {GLOBAL_SCOPES.map((s) => (
                  <label key={s} className="flex items-start gap-2 rounded-lg border p-2 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={globals.includes(s)}
                      onCheckedChange={(v) => setGlobals((g) => (v ? [...g, s] : g.filter((x) => x !== s)))}
                    />
                    <span>
                      <span className="font-mono text-xs font-medium">{s}</span>
                      <span className="block text-xs text-muted-foreground">{SCOPE_DESCRIPTIONS[s]}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex min-h-6 flex-wrap gap-1">
              {scopes.map((s) => (
                <Badge key={s} variant="secondary" className="font-mono text-[11px]">
                  {s}
                </Badge>
              ))}
            </div>

            <DialogFooter>
              <Button type="submit" disabled={pending || !name || scopes.length === 0}>
                {pending && <Loader2 className="animate-spin" />}
                Create key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
