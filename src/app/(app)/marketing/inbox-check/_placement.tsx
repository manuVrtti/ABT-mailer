import type { InboxPlacement } from "@prisma/client";
import { Badge } from "@/components/ui";

export const PLACEMENT: Record<InboxPlacement, { label: string; tone: "success" | "warning" | "destructive" | "info" | "muted" }> = {
  PRIMARY: { label: "Primary", tone: "success" },
  PROMOTIONS: { label: "Promotions", tone: "warning" },
  UPDATES: { label: "Updates", tone: "info" },
  SOCIAL: { label: "Social", tone: "info" },
  FORUMS: { label: "Forums", tone: "info" },
  SPAM: { label: "Spam", tone: "destructive" },
  NOT_FOUND: { label: "Not found", tone: "muted" },
  FAILED: { label: "Send failed", tone: "destructive" },
  INCONCLUSIVE: { label: "Inconclusive", tone: "muted" },
  SUPPRESSED: { label: "Suppressed", tone: "warning" },
  PENDING: { label: "Waiting…", tone: "muted" },
};

export function PlacementBadge({ placement }: { placement: InboxPlacement }) {
  const p = PLACEMENT[placement];
  return (
    <Badge tone={p.tone} dot>
      {p.label}
    </Badge>
  );
}
