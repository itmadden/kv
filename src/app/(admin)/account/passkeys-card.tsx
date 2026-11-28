"use client";

import { useState, useTransition } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { Cloud, Fingerprint, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { TimeAgo } from "@/components/app/time-ago";
import { deletePasskeyAction, passkeyRegisterOptionsAction, passkeyRegisterVerifyAction } from "../actions";

interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  backedUp: boolean;
}

export function PasskeysCard({ passkeys }: { passkeys: Passkey[] }) {
  const [name, setName] = useState("");
  const [pending, start] = useTransition();

  const add = () =>
    start(async () => {
      const opts = await passkeyRegisterOptionsAction();
      if (!opts.ok) return void toast.error(opts.error);
      try {
        const response = await startRegistration({ optionsJSON: opts.data });
        const res = await passkeyRegisterVerifyAction(response, name || guessName());
        if (!res.ok) return void toast.error(res.error);
        toast.success("Passkey added");
        setName("");
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Passkey registration was cancelled");
      }
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Fingerprint className="size-4" /> Passkeys
        </CardTitle>
        <CardDescription>
          Use Touch ID, Face ID, Windows Hello or a security key as a second factor. Phishing-resistant and recommended.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {passkeys.length === 0 && <p className="text-sm text-muted-foreground">No passkeys registered.</p>}
        {passkeys.map((p) => (
          <div key={p.id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium">
                {p.name}
                {p.backedUp && (
                  <Badge variant="outline">
                    <Cloud /> synced
                  </Badge>
                )}
              </div>
              <div className="text-xs text-muted-foreground">
                Added <TimeAgo iso={p.createdAt} /> · last used <TimeAgo iso={p.lastUsedAt} fallback="never" />
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  if (!confirm(`Remove passkey "${p.name}"?`)) return;
                  const res = await deletePasskeyAction(p.id);
                  if (res.ok) toast.success("Passkey removed");
                  else toast.error(res.error);
                })
              }
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </CardContent>
      <CardFooter className="flex gap-2">
        <Input
          placeholder="Name (e.g. MacBook Touch ID)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="max-w-64"
        />
        <Button onClick={add} disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : <Plus />}
          Add passkey
        </Button>
      </CardFooter>
    </Card>
  );
}

function guessName() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return "iPhone / iPad";
  if (/Mac/.test(ua)) return "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  return "Passkey";
}
