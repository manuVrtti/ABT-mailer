import { createHash } from "node:crypto";
import type { Campaign, Prisma } from "@prisma/client";

type ApprovalCampaign = Pick<Campaign, "id" | "intelligenceProjectId" | "intelligenceApprovedById" |
  "intelligenceApprovedAt" | "intelligenceApprovalHash" | "intelligencePlainText" |
  "subject" | "previewText" | "slug" | "fromEmail" | "fromName" | "replyTo" |
  "listId" | "listIds" | "segmentId" | "templateId" | "customHtml">;

export function approvalHash(campaign: ApprovalCampaign, html: string | null | undefined, segmentRules?: Prisma.JsonValue) {
  const fields = [
    campaign.id, campaign.intelligenceProjectId, campaign.subject, campaign.previewText,
    campaign.slug, campaign.fromEmail, campaign.fromName, campaign.replyTo,
    campaign.templateId, html, campaign.intelligencePlainText,
    campaign.listId, [...campaign.listIds].sort(), campaign.segmentId, segmentRules ?? null,
  ];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function hasIntelligenceApproval(campaign: ApprovalCampaign, html: string | null | undefined, segmentRules?: Prisma.JsonValue) {
  return !campaign.intelligenceProjectId || Boolean(
    html && campaign.intelligenceApprovedById && campaign.intelligenceApprovedAt &&
    campaign.intelligenceApprovalHash === approvalHash(campaign, html, segmentRules),
  );
}
