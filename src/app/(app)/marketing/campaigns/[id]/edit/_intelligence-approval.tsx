"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Card } from "@/components/ui";
import { approveStudioCampaign } from "../../../mail-intelligence/actions";

export function IntelligenceApproval({ campaignId, projectId, approved, canApprove }: {
  campaignId: string; projectId: string; approved: boolean; canApprove: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  return <Card className="border-l-4 border-l-[#83050B]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-sm">Mail Intelligence approval</strong>
      <Badge tone={approved ? "success" : "warning"}>{approved ? "Approved" : "Needs approval"}</Badge>
    </div>
    <p className="my-2 text-sm text-muted-foreground">
      {approved ? "The current campaign has production approval." : "Review the content, sender and audience. An admin must approve the current draft before launch."}
    </p>
    <Link href={`/marketing/mail-intelligence/${projectId}`} className="text-sm underline">Open Studio project</Link>
    {canApprove && !approved && <Button className="ml-3" size="sm" disabled={busy} onClick={async () => {
      setBusy(true);
      setMessage("");
      try {
        const result = await approveStudioCampaign(campaignId);
        if (result.ok) router.refresh();
        else setMessage(result.error);
      } catch {
        setMessage("Approval could not be saved.");
      } finally {
        setBusy(false);
      }
    }}>{busy ? "Reviewing…" : "Approve production campaign"}</Button>}
    {message && <p role="alert" className="mt-2 text-sm text-destructive">{message}</p>}
  </Card>;
}
