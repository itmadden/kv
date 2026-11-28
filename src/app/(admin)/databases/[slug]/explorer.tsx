"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronRight,
  Download,
  FileJson,
  Folder,
  FolderTree,
  Home,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TimeAgo } from "@/components/app/time-ago";
import { deleteKeysAction, exportKeysAction, listFoldersAction, listKeysAction } from "../../actions";
import { KeyEditor } from "./key-editor";
import { ImportDialog } from "./import-dialog";

interface KeyInfo {
  key: string;
  version: number;
  updatedAt: string;
  expiresAt: string | null;
  size?: number;
}

const DELIMITERS = ["/", ":", "."];

function formatBytes(n?: number) {
  if (n === undefined) return "";
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

export function Explorer({ slug, canWrite }: { slug: string; canWrite: boolean }) {
  const router = useRouter();
  const [prefix, setPrefix] = useState("");
  const [search, setSearch] = useState("");
  const [delimiter, setDelimiter] = useState<string | null>("/");
  const [items, setItems] = useState<KeyInfo[]>([]);
  const [folders, setFolders] = useState<{ prefix: string; count: number }[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ key: string | null } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [busy, start] = useTransition();
  const requestId = useRef(0);

  // Searching switches to a flat view of everything matching the typed prefix.
  const effectivePrefix = search ? prefix + search : prefix;
  const treeMode = !!delimiter && !search;

  const load = useCallback(
    async (opts: { append?: boolean; consistent?: boolean } = {}) => {
      const id = ++requestId.current;
      setLoading(true);
      setError(null);
      const [keysRes, foldersRes] = await Promise.all([
        listKeysAction(slug, {
          prefix: effectivePrefix,
          cursor: opts.append ? (cursor ?? undefined) : undefined,
          limit: 200,
          consistent: opts.consistent,
          delimiter: treeMode ? delimiter! : undefined,
        }),
        treeMode && !opts.append
          ? listFoldersAction(slug, { prefix: effectivePrefix, delimiter: delimiter!, consistent: false })
          : Promise.resolve(null),
      ]);
      if (id !== requestId.current) return;
      setLoading(false);
      if (!keysRes.ok) return setError(keysRes.error);
      const page = keysRes.data.items as KeyInfo[];
      setItems((prev) => (opts.append ? [...prev, ...page] : page));
      setCursor(keysRes.data.cursor);
      if (foldersRes) {
        if (foldersRes.ok) setFolders(foldersRes.data.folders);
      } else if (!opts.append) setFolders([]);
      if (!opts.append) setSelected(new Set());
    },
    [slug, effectivePrefix, cursor, treeMode, delimiter],
  );

  // Reload when the view changes (debounced for typing).
  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 250 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, prefix, search, delimiter]);

  const crumbs = useMemo(() => {
    if (!delimiter || !prefix) return [];
    const parts = prefix.split(delimiter).filter(Boolean);
    return parts.map((p, i) => ({ label: p, prefix: parts.slice(0, i + 1).join(delimiter) + delimiter }));
  }, [prefix, delimiter]);

  const refresh = () => {
    void load({ consistent: true });
    router.refresh();
  };

  const allChecked = items.length > 0 && items.every((i) => selected.has(i.key));

  const deleteSelected = () =>
    start(async () => {
      const keys = [...selected];
      if (!confirm(`Delete ${keys.length} key${keys.length > 1 ? "s" : ""}? This cannot be undone.`)) return;
      const res = await deleteKeysAction(slug, keys);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Deleted ${res.data.deleted} key${res.data.deleted === 1 ? "" : "s"}`);
      refresh();
    });

  const exportJson = () =>
    start(async () => {
      const res = await exportKeysAction(slug, effectivePrefix);
      if (!res.ok) return void toast.error(res.error);
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${slug}${effectivePrefix ? "-" + effectivePrefix.replace(/[^a-z0-9]+/gi, "_") : ""}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast.success(`Exported ${Object.keys(res.data).length} keys`);
    });

  return (
    <div className="grid gap-3">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={prefix ? `Search in ${prefix}…` : "Search keys by prefix…"}
            className="pl-8 font-mono text-sm"
          />
        </div>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant={delimiter ? "secondary" : "outline"}
                size="sm"
                onClick={() => {
                  const next = delimiter === null ? DELIMITERS[0] : DELIMITERS[DELIMITERS.indexOf(delimiter) + 1] ?? null;
                  setDelimiter(next);
                  setPrefix("");
                }}
              />
            }
          >
            <FolderTree />
            {delimiter ? (
              <span className="font-mono">
                tree <b>{delimiter}</b>
              </span>
            ) : (
              "flat"
            )}
          </TooltipTrigger>
          <TooltipContent>Group keys into folders by a delimiter (click to cycle /, :, ., off)</TooltipContent>
        </Tooltip>
        <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
          <RefreshCw className={loading ? "animate-spin" : undefined} /> Refresh
        </Button>
        <Button variant="outline" size="sm" onClick={exportJson} disabled={busy}>
          <Download /> Export
        </Button>
        {canWrite && (
          <>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Upload /> Import
            </Button>
            <Button size="sm" onClick={() => setEditing({ key: null })}>
              <Plus /> New key
            </Button>
          </>
        )}
      </div>

      {/* Breadcrumbs */}
      {delimiter && (
        <div className="flex flex-wrap items-center gap-1 text-sm">
          <button
            type="button"
            onClick={() => setPrefix("")}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Home className="size-3.5" /> {slug}
          </button>
          {crumbs.map((c) => (
            <span key={c.prefix} className="flex items-center gap-1">
              <ChevronRight className="size-3.5 text-muted-foreground" />
              <button
                type="button"
                onClick={() => setPrefix(c.prefix)}
                className="rounded px-1.5 py-0.5 font-mono hover:bg-muted"
              >
                {c.label}
              </button>
            </span>
          ))}
        </div>
      )}

      {selected.size > 0 && canWrite && (
        <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
          {selected.size} selected
          <Button variant="destructive" size="sm" className="ml-auto" onClick={deleteSelected} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete
          </Button>
        </div>
      )}

      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              {canWrite && (
                <TableHead className="w-8">
                  <Checkbox
                    checked={allChecked}
                    onCheckedChange={(v) => setSelected(v ? new Set(items.map((i) => i.key)) : new Set())}
                    aria-label="Select all"
                  />
                </TableHead>
              )}
              <TableHead>Key</TableHead>
              <TableHead className="hidden w-24 text-right sm:table-cell">Size</TableHead>
              <TableHead className="hidden w-16 text-right sm:table-cell">Ver.</TableHead>
              <TableHead className="hidden w-36 md:table-cell">Updated</TableHead>
              <TableHead className="hidden w-36 lg:table-cell">Expires</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {treeMode &&
              folders.map((f) => (
                <TableRow key={f.prefix} className="cursor-pointer" onClick={() => setPrefix(f.prefix)}>
                  {canWrite && <TableCell />}
                  <TableCell>
                    <span className="flex items-center gap-2 font-mono text-sm">
                      <Folder className="size-4 text-amber-500" />
                      {f.prefix.slice(effectivePrefix.length)}
                    </span>
                  </TableCell>
                  <TableCell className="hidden text-right text-xs text-muted-foreground sm:table-cell" colSpan={1}>
                    {f.count} key{f.count === 1 ? "" : "s"}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell" />
                  <TableCell className="hidden md:table-cell" />
                  <TableCell className="hidden lg:table-cell" />
                </TableRow>
              ))}
            {items.map((k) => (
              <TableRow
                key={k.key}
                className="cursor-pointer"
                data-state={selected.has(k.key) ? "selected" : undefined}
                onClick={() => setEditing({ key: k.key })}
              >
                {canWrite && (
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={selected.has(k.key)}
                      onCheckedChange={(v) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (v) n.add(k.key);
                          else n.delete(k.key);
                          return n;
                        })
                      }
                      aria-label={`Select ${k.key}`}
                    />
                  </TableCell>
                )}
                <TableCell className="max-w-0">
                  <span className="flex items-center gap-2 font-mono text-sm">
                    <FileJson className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">
                      {treeMode && effectivePrefix ? (
                        <>
                          <span className="text-muted-foreground">{effectivePrefix}</span>
                          {k.key.slice(effectivePrefix.length)}
                        </>
                      ) : (
                        k.key
                      )}
                    </span>
                  </span>
                </TableCell>
                <TableCell className="hidden text-right text-xs tabular-nums text-muted-foreground sm:table-cell">
                  {formatBytes(k.size)}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{k.version}</TableCell>
                <TableCell className="hidden text-sm md:table-cell">
                  <TimeAgo iso={k.updatedAt} />
                </TableCell>
                <TableCell className="hidden text-sm lg:table-cell">
                  {k.expiresAt ? <TimeAgo iso={k.expiresAt} /> : <span className="text-muted-foreground">—</span>}
                </TableCell>
              </TableRow>
            ))}
            {!loading && items.length === 0 && folders.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  {error ? (
                    <span className="text-destructive">{error}</span>
                  ) : effectivePrefix ? (
                    <>No keys under <code className="font-mono">{effectivePrefix}</code></>
                  ) : (
                    "This database is empty."
                  )}
                </TableCell>
              </TableRow>
            )}
            {loading && items.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center">
                  <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {items.length} key{items.length === 1 ? "" : "s"}
          {treeMode && folders.length > 0 && ` · ${folders.length} folder${folders.length === 1 ? "" : "s"}`}
          {treeMode && " at this level"}
        </span>
        {cursor && (
          <Button variant="outline" size="sm" onClick={() => void load({ append: true })} disabled={loading}>
            {loading && <Loader2 className="animate-spin" />}
            Load more
          </Button>
        )}
      </div>
      {editing && (
        <KeyEditor
          slug={slug}
          keyName={editing.key}
          defaultPrefix={effectivePrefix}
          canWrite={canWrite}
          onClose={() => setEditing(null)}
          onChanged={() => {
            void load({ consistent: true });
            router.refresh();
          }}
        />
      )}
      <ImportDialog
        slug={slug}
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={() => {
          void load({ consistent: true });
          router.refresh();
        }}
      />
      {delimiter && !treeMode && (
        <p className="text-xs text-muted-foreground">
          Showing all keys starting with <Badge variant="outline" className="font-mono">{effectivePrefix}</Badge>
        </p>
      )}
    </div>
  );
}
