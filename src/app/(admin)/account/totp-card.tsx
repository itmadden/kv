"use client";

import { useState, useTransition } from "react";
import { Loader2, RefreshCw, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { FormError } from "@/components/app/form-error";
import { CopyButton } from "@/components/app/copy-button";
import {
  beginTotpAction,
  confirmTotpAction,
  disableTotpAction,
  regenerateRecoveryCodesAction,
} from "../actions";

export function TotpCard({ enabled, recoveryRemaining }: { enabled: boolean; recoveryRemaining: number }) {
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [pending, start] = useTransition();

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="size-4" /> Authenticator app
          {enabled && <Badge>enabled</Badge>}
        </CardTitle>
        <CardDescription>Time-based one-time codes from 1Password, Authy, Google Authenticator and similar apps.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <FormError message={error} />
        {codes && (
          <div className="grid gap-2 rounded-lg border bg-muted/40 p-4">
            <p className="text-sm font-medium">Recovery codes</p>
            <p className="text-xs text-muted-foreground">
              Each code works once if you lose your device. Save them somewhere safe. They won&apos;t be shown again.
            </p>
            <div className="grid grid-cols-2 gap-1 font-mono text-sm">
              {codes.map((c) => (
                <span key={c}>{c}</span>
              ))}
            </div>
            <CopyButton value={codes.join("\n")} label="Copy codes" className="w-fit" />
          </div>
        )}
        {!enabled && setup && (
          <div className="grid gap-4 sm:grid-cols-[auto_1fr]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={setup.qr} alt="TOTP QR code" className="size-44 rounded-lg border bg-white p-1" />
            <div className="grid content-start gap-3">
              <p className="text-sm">Scan the QR code, or enter this secret manually:</p>
              <div className="flex gap-2">
                <Input readOnly value={setup.secret} className="font-mono text-xs" />
                <CopyButton value={setup.secret} />
              </div>
              <p className="text-sm">Then enter the 6-digit code:</p>
              <InputOTP
                maxLength={6}
                value={code}
                onChange={setCode}
                inputMode="numeric"
                pattern="^[0-9]*$"
                onComplete={(v) =>
                  start(async () => {
                    setError(null);
                    const res = await confirmTotpAction(v);
                    if (!res.ok) {
                      setCode("");
                      return setError(res.error);
                    }
                    setCodes(res.data);
                    setSetup(null);
                    toast.success("Authenticator app enabled");
                  })
                }
              >
                <InputOTPGroup>
                  {Array.from({ length: 6 }, (_, i) => (
                    <InputOTPSlot key={i} index={i} />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            </div>
          </div>
        )}
        {enabled && !codes && (
          <p className="text-sm text-muted-foreground">{recoveryRemaining} unused recovery codes remaining.</p>
        )}
        {enabled && disabling && (
          <form
            className="flex gap-2"
            action={(fd) =>
              start(async () => {
                setError(null);
                const res = await disableTotpAction(String(fd.get("password")));
                if (!res.ok) return setError(res.error);
                setDisabling(false);
                setCodes(null);
                toast.success("Authenticator app removed");
              })
            }
          >
            <Input name="password" type="password" placeholder="Confirm your password" required className="max-w-64" />
            <Button type="submit" variant="destructive" disabled={pending}>
              Disable
            </Button>
          </form>
        )}
      </CardContent>
      <CardFooter className="flex gap-2">
        {!enabled && !setup && (
          <Button
            disabled={pending}
            onClick={() =>
              start(async () => {
                setError(null);
                const res = await beginTotpAction();
                if (!res.ok) return setError(res.error);
                setSetup(res.data);
              })
            }
          >
            {pending && <Loader2 className="animate-spin" />}
            Set up authenticator app
          </Button>
        )}
        {enabled && (
          <>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await regenerateRecoveryCodesAction();
                  if (!res.ok) return void toast.error(res.error);
                  setCodes(res.data);
                })
              }
            >
              <RefreshCw /> New recovery codes
            </Button>
            {!disabling && (
              <Button variant="ghost" onClick={() => setDisabling(true)}>
                Disable
              </Button>
            )}
          </>
        )}
      </CardFooter>
    </Card>
  );
}
