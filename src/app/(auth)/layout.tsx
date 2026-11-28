import { DatabaseZap } from "lucide-react";

export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 p-6">
      <div className="flex items-center gap-2 text-lg font-semibold">
        <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <DatabaseZap className="size-4" />
        </div>
        SheetKV
      </div>
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}
