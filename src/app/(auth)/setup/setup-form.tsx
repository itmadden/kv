"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/app/form-error";
import { setupAction } from "../actions";

export function SetupForm({ requireToken }: { requireToken: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Welcome to SheetKV</CardTitle>
        <CardDescription>
          Create the first owner account. The storage tabs are created in your spreadsheet automatically.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4"
          action={(fd) =>
            start(async () => {
              setError(null);
              if (fd.get("password") !== fd.get("confirm")) {
                setError("Passwords don't match");
                return;
              }
              const res = await setupAction({
                username: String(fd.get("username") ?? ""),
                password: String(fd.get("password") ?? ""),
                setupToken: String(fd.get("setupToken") ?? ""),
              });
              if (res && !res.ok) setError(res.error);
            })
          }
        >
          <FormError message={error} />
          {requireToken && (
            <div className="grid gap-2">
              <Label htmlFor="setupToken">Setup token</Label>
              <Input id="setupToken" name="setupToken" required autoComplete="off" />
              <p className="text-xs text-muted-foreground">The value of the SETUP_TOKEN environment variable.</p>
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="username">Username</Label>
            <Input id="username" name="username" autoComplete="username" required minLength={3} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="confirm">Confirm password</Label>
            <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required minLength={10} />
          </div>
          <Button type="submit" disabled={pending} className="w-full">
            {pending && <Loader2 className="animate-spin" />}
            Create owner account
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
