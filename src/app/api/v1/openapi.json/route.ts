import type { NextRequest } from "next/server";
import { json, preflight } from "@/lib/api/handler";
import { openApiSpec } from "@/lib/api/openapi";

export const OPTIONS = preflight;

export function GET(req: NextRequest) {
  return json(openApiSpec(process.env.APP_URL ?? req.nextUrl.origin));
}
