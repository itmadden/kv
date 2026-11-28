import type { Metadata } from "next";
import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PageHeader } from "@/components/app/page-header";
import { requireSession } from "@/lib/auth/session";
import { listPasskeys } from "@/lib/services/users";
import { PasswordCard } from "./password-card";
import { TotpCard } from "./totp-card";
import { PasskeysCard } from "./passkeys-card";
import { SessionsCard } from "./sessions-card";

export const metadata: Metadata = { title: "Account" };

export default async function AccountPage({ searchParams }: PageProps<"/account">) {
  const { user } = await requireSession({ allowPasswordChange: true });
  const sp = await searchParams;
  const passkeys = await listPasskeys(user.id);

  return (
    <>
      <PageHeader title="Account & security" description={`Signed in as ${user.username} (${user.role}).`} />
      {(user.must_change_password || sp.force === "password") && (
        <Alert variant="destructive" className="mb-6">
          <AlertTriangle />
          <AlertTitle>Change your password</AlertTitle>
          <AlertDescription>You&apos;re using a temporary password. Choose a new one to continue.</AlertDescription>
        </Alert>
      )}
      {sp.force === "2fa" && !user.must_change_password && (
        <Alert variant="destructive" className="mb-6">
          <AlertTriangle />
          <AlertTitle>Two-factor authentication required</AlertTitle>
          <AlertDescription>Add a passkey or an authenticator app to continue.</AlertDescription>
        </Alert>
      )}
      <div className="grid max-w-3xl gap-6">
        <PasswordCard />
        <PasskeysCard
          passkeys={passkeys.map((p) => ({
            id: p.id,
            name: p.name,
            createdAt: p.created_at,
            lastUsedAt: p.last_used_at || null,
            backedUp: p.backed_up,
          }))}
        />
        <TotpCard enabled={user.totp_enabled} recoveryRemaining={(user.recovery_codes ?? []).length} />
        <SessionsCard />
      </div>
    </>
  );
}
