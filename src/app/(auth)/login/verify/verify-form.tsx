"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { startAuthentication } from "@simplewebauthn/browser";
import { Fingerprint, KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Separator } from "@/components/ui/separator";
import { FormError } from "@/components/app/form-error";
import { passkeyLoginOptionsAction, passkeyLoginVerifyAction, verifyTotpAction } from "../../actions";

export function VerifyForm({ options }: { options: { totp: boolean; passkeys: boolean; recovery: boolean } }) {
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [pending, start] = useTransition();

  const submitCode = (value: string) =>
    start(async () => {
      setError(null);
      const res = await verifyTotpAction(value);
      if (res && !res.ok) {
        setError(res.error);
        setCode("");
      }
    });

  const usePasskey = () =>
    start(async () => {
      setError(null);
      const opts = await passkeyLoginOptionsAction();
      if (!opts.ok) return setError(opts.error);
      try {
        const response = await startAuthentication({ optionsJSON: opts.data });
        const res = await passkeyLoginVerifyAction(response);
        if (res && !res.ok) setError(res.error);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Passkey sign-in was cancelled");
      }
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Two-factor authentication</CardTitle>
        <CardDescription>Confirm it&apos;s you to finish signing in.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <FormError message={error} />
        {options.passkeys && (
          <Button onClick={usePasskey} disabled={pending} className="w-full">
            {pending ? <Loader2 className="animate-spin" /> : <Fingerprint />}
            Use a passkey
          </Button>
        )}
        {options.passkeys && options.totp && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Separator className="flex-1" /> or <Separator className="flex-1" />
          </div>
        )}
        {options.totp && !recovery && (
          <div className="grid justify-items-center gap-2">
            <p className="text-sm text-muted-foreground">Enter the 6-digit code from your authenticator app</p>
            <InputOTP
              maxLength={6}
              value={code}
              onChange={setCode}
              onComplete={submitCode}
              disabled={pending}
              autoFocus={!options.passkeys}
              inputMode="numeric"
              pattern="^[0-9]*$"
            >
              <InputOTPGroup>
                {Array.from({ length: 6 }, (_, i) => (
                  <InputOTPSlot key={i} index={i} />
                ))}
              </InputOTPGroup>
            </InputOTP>
          </div>
        )}
        {options.totp && recovery && (
          <form
            className="grid gap-2"
            action={(fd) => submitCode(String(fd.get("code") ?? ""))}
          >
            <Input name="code" placeholder="xxxxx-xxxxx" autoComplete="one-time-code" autoFocus required />
            <Button type="submit" variant="secondary" disabled={pending}>
              <KeyRound /> Use recovery code
            </Button>
          </form>
        )}
      </CardContent>
      <CardFooter className="flex justify-between text-sm">
        <Link href="/login" className="text-muted-foreground hover:underline">
          Start over
        </Link>
        {options.totp && options.recovery && (
          <button type="button" className="text-muted-foreground hover:underline" onClick={() => setRecovery((r) => !r)}>
            {recovery ? "Use authenticator code" : "Use a recovery code"}
          </button>
        )}
      </CardFooter>
    </Card>
  );
}
