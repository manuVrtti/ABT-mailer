"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui";
import { toast } from "@/components/overlay";
import { askVerdict, refreshCheck } from "../actions";

/** While mails are still pending, look them up in Gmail every 25 seconds. */
export function LiveRefresh({ id, pending }: { id: string; pending: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const running = useRef(false);

  const run = (manual: boolean) => {
    if (running.current) return;
    running.current = true;
    start(async () => {
      const out = await refreshCheck(id);
      running.current = false;
      if (!out.ok && manual) toast.error("Couldn't read the test inboxes", out.error);
      router.refresh();
    });
  };

  useEffect(() => {
    if (pending === 0) return;
    const t = setInterval(() => run(false), 25000);
    run(false);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, pending > 0]);

  return (
    <Button variant="secondary" size="sm" onClick={() => run(true)} disabled={busy}>
      <RefreshCw className={busy ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
      {pending > 0 ? `Checking inboxes… (${pending} left)` : "Check again"}
    </Button>
  );
}

export function VerdictButton({ id, again }: { id: string; again: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <Button
        size="sm"
        variant={again ? "secondary" : "primary"}
        disabled={busy}
        onClick={() =>
          start(async () => {
            const out = await askVerdict(id);
            setErr(out.ok ? null : out.error);
            router.refresh();
          })
        }
      >
        <Sparkles className="h-3.5 w-3.5" /> {busy ? "Reading results…" : again ? "Ask the AI again" : "Analyze results"}
      </Button>
      {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
    </div>
  );
}
