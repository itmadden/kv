"use client";

import { useTransition } from "react";
import { LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { signOutEverywhereAction } from "../actions";

export function SessionsCard() {
  const [pending, start] = useTransition();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sessions</CardTitle>
        <CardDescription>Sign out of every browser, including this one.</CardDescription>
      </CardHeader>
      <CardFooter>
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await signOutEverywhereAction();
              if (res && !res.ok) toast.error(res.error);
            })
          }
        >
          <LogOut /> Sign out everywhere
        </Button>
      </CardFooter>
    </Card>
  );
}
