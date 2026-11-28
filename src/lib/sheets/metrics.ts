/**
 * Per-instance counters for Google Sheets API usage. Serverless instances are
 * short-lived, so these are indicative only (shown on the dashboard).
 */
const WINDOW_MS = 60_000;

class Metrics {
  private reads: number[] = [];
  private writes: number[] = [];
  private latencies: number[] = [];
  errors = 0;
  rateLimited = 0;
  totalReads = 0;
  totalWrites = 0;
  readonly startedAt = Date.now();

  record(kind: "read" | "write") {
    const now = Date.now();
    if (kind === "read") {
      this.reads.push(now);
      this.totalReads++;
    } else {
      this.writes.push(now);
      this.totalWrites++;
    }
    this.prune(now);
  }

  recordLatency(ms: number) {
    this.latencies.push(ms);
    if (this.latencies.length > 200) this.latencies.shift();
  }

  recordError(rateLimited = false) {
    this.errors++;
    if (rateLimited) this.rateLimited++;
  }

  private prune(now: number) {
    while (this.reads.length && this.reads[0] < now - WINDOW_MS) this.reads.shift();
    while (this.writes.length && this.writes[0] < now - WINDOW_MS) this.writes.shift();
  }

  snapshot() {
    this.prune(Date.now());
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const pct = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
    return {
      readsLastMinute: this.reads.length,
      writesLastMinute: this.writes.length,
      totalReads: this.totalReads,
      totalWrites: this.totalWrites,
      errors: this.errors,
      rateLimited: this.rateLimited,
      p50LatencyMs: pct(0.5),
      p95LatencyMs: pct(0.95),
      instanceStartedAt: this.startedAt,
    };
  }
}

const g = globalThis as unknown as { __kvMetrics?: Metrics };
export const metrics = (g.__kvMetrics ??= new Metrics());
