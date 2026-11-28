import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function StatsCards({
  stats,
}: {
  stats: { keys: number; expired: number; bytes: number; usedRows: number; reclaimableRows: number; compacting: boolean };
}) {
  const items = [
    { label: "Keys", value: stats.keys.toLocaleString() },
    { label: "Data size", value: formatBytes(stats.bytes) },
    { label: "Rows used", value: stats.usedRows.toLocaleString() },
    {
      label: "Reclaimable rows",
      value: stats.reclaimableRows.toLocaleString(),
      hint: stats.expired ? `${stats.expired} expired` : undefined,
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {items.map((i) => (
        <Card key={i.label} size="sm">
          <CardHeader>
            <CardDescription>{i.label}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {i.value}
              {i.hint && <span className="ml-2 text-xs font-normal text-muted-foreground">{i.hint}</span>}
            </CardTitle>
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}
