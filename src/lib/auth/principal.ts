import type { Role } from "@/lib/store/schema";

export type Principal =
  | { kind: "user"; id: string; username: string; role: Role; scopes: string[] }
  | { kind: "apikey"; id: string; name: string; scopes: string[] };

export function principalLabel(p: Principal | "system"): string {
  if (p === "system") return "system";
  return p.kind === "user" ? `user:${p.username}` : `key:${p.name} (${p.id})`;
}
