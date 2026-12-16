"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { confirmDialog, toast } from "@/components/overlay";
import { removeSeed } from "./actions";

export function RemoveSeedButton({ id, email }: { id: string; email: string }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={busy}
      onClick={async () => {
        const yes = await confirmDialog({
          title: `Remove ${email}?`,
          message: "The checker stops reading this inbox. Past results stay. You can connect it again any time.",
          confirmLabel: "Remove",
          tone: "danger",
        });
        if (!yes) return;
        start(async () => {
          const out = await removeSeed(id);
          if (!out.ok) toast.error(out.error);
          router.refresh();
        });
      }}
    >
      Remove
    </Button>
  );
}
