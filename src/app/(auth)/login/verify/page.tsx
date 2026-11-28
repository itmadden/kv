import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getMfaUserId } from "@/lib/auth/session";
import { mfaOptions } from "@/lib/services/users";
import { VerifyForm } from "./verify-form";

export const metadata: Metadata = { title: "Two-factor authentication" };

export default async function VerifyPage() {
  const userId = await getMfaUserId();
  if (!userId) redirect("/login");
  const options = await mfaOptions(userId);
  return <VerifyForm options={options} />;
}
