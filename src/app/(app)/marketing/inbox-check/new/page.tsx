import { redirect } from "next/navigation";
import { Inbox } from "lucide-react";
import { db } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/access/permissions";
import { currentScope, fromEmailWhere } from "@/server/access/scope";
import { aiConfigured } from "@/server/inbox-check/openai";
import { MAX_VARIANTS } from "@/server/inbox-check/service";
import { CheckBuilder } from "./_builder";

export const dynamic = "force-dynamic";
// Sending every version to every test inbox runs inside the server action.
export const maxDuration = 60;
export const metadata = { title: "New inbox check" };

export default async function NewInboxCheckPage({ searchParams }: { searchParams: { campaign?: string } }) {
  await requirePermission("campaigns.manage");
  const seeds = await db.inboxSeed.count();
  if (seeds === 0) redirect("/marketing/inbox-check");
  const campaigns = await db.campaign.findMany({
    where: {
      ...fromEmailWhere(await currentScope()),
      subject: { not: "" },
      OR: [{ customHtml: { not: null } }, { templateId: { not: null } }],
    },
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: { id: true, name: true, subject: true, status: true, fromName: true, fromEmail: true },
  });

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        icon={Inbox}
        title="New inbox check"
        description={`Pick a campaign. The AI writes a few versions of it, you edit them if you like, and each one goes to your ${seeds} test inbox${seeds === 1 ? "" : "es"} exactly as a real campaign mail would.`}
      />
      <CheckBuilder campaigns={campaigns} initialCampaignId={searchParams.campaign} seedCount={seeds} aiReady={aiConfigured()} maxVariants={MAX_VARIANTS} />
    </div>
  );
}
