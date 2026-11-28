import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { needsSetup } from "@/lib/services/users";
import { env } from "@/lib/env";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Setup" };

export default async function SetupPage() {
  await connection(); // always evaluate at request time
  if (!(await needsSetup())) redirect("/login");
  return <SetupForm requireToken={!!env.setupToken} />;
}
