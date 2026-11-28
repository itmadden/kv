import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { needsSetup } from "@/lib/services/users";

export default async function Home() {
  if (await needsSetup()) redirect("/setup");
  redirect((await getSession()) ? "/dashboard" : "/login");
}
