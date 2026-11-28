"use client";

import { useSyncExternalStore } from "react";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

export function formatRelative(iso: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  if (Math.abs(diff) < 45) return "just now";
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  for (const [unit, secs] of UNITS) {
    if (Math.abs(diff) >= secs || unit === "second") return rtf.format(Math.round(diff / secs), unit);
  }
  return iso;
}

// Quantised so getSnapshot is stable between renders but never far behind.
const tick = () => Math.floor(Date.now() / 15_000) * 15_000;
let clock = tick();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(cb: () => void) {
  listeners.add(cb);
  timer ??= setInterval(() => {
    clock = tick();
    listeners.forEach((l) => l());
  }, 15_000);
  return () => {
    listeners.delete(cb);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function TimeAgo({ iso, fallback = "—" }: { iso?: string | null; fallback?: string }) {
  // null on the server so markup is deterministic; relative time after hydration.
  const now = useSyncExternalStore(subscribe, () => (clock = Math.max(clock, tick())), () => null);
  if (!iso) return <span className="text-muted-foreground">{fallback}</span>;
  return (
    <time dateTime={iso} title={new Date(iso).toLocaleString()} suppressHydrationWarning>
      {now === null ? new Date(iso).toISOString().slice(0, 16).replace("T", " ") : formatRelative(iso, now)}
    </time>
  );
}
