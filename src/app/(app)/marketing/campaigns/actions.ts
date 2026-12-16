"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { CampaignStatus, EmailCategory, EmailJobStatus, Prisma, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { htmlToPlainText, plainTextToEmailHtml } from "@/lib/plain-text-email";
import { requireRole } from "@/lib/auth/session";
import { computeAudience } from "@/server/segments/compile";
import { ruleTreeSchema } from "@/server/segments/schema";
import { audienceTypeCounts, campaignListIds, countListsAudience } from "@/server/campaigns/audience";
import { refreshKlymbListsForCampaign } from "@/server/klymb/sync";
import { MARKETING_TEMPLATE_CATEGORIES } from "../templates/categories";
import { extractVariables, renderTemplate } from "@/server/email/render";
import { EmailService } from "@/server/email";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { brandForAddress, defaultBrand, listBrands, senderBrand } from "@/server/brands";
import { canSendAs, canUseTemplate, contactListWhere, currentScope } from "@/server/access/scope";
import { requirePermission } from "@/server/access/permissions";
import { parseCampaignSeedInboxes } from "@/lib/campaign-seed-inboxes";
import { oneClickUnsubscribeUrl } from "@/server/unsubscribe/token";
import { hasIntelligenceApproval } from "@/server/mail-intelligence/approval";
import { renderCampaignHtml } from "@/server/campaigns/launcher";

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)+/g, "")
      .slice(0, 80) || `campaign-${Date.now().toString(36)}`
  );
}

async function uniqueSlug(base: string, ignoreId?: string): Promise<string> {
  let slug = base;
  for (let i = 1; i < 20; i++) {
    const existing = await db.campaign.findUnique({ where: { slug }, select: { id: true } });
    if (!existing || existing.id === ignoreId) return slug;
    slug = `${base}-${i + 1}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Campaign actions only work on campaigns sent from this person's brands. */
async function hasCampaignAccess(id: string): Promise<boolean> {
  const c = await db.campaign.findUnique({ where: { id }, select: { fromEmail: true } });
  return Boolean(c) && canSendAs(await currentScope(), c!.fromEmail);
}

async function assertCampaignAccess(id: string): Promise<void> {
  if (!(await hasCampaignAccess(id))) throw new Error("You don't have access to this campaign's sender.");
}

async function updateEditableCampaign(id: string, data: Prisma.CampaignUncheckedUpdateManyInput) {
  const updated = await db.campaign.updateMany({
    where: { id, OR: [{ intelligenceProjectId: null }, { status: "DRAFT" }] },
    data,
  });
  if (!updated.count) throw new Error("Only draft Studio campaigns can change sender, audience, subject or design.");
}

// Create a fresh DRAFT. Only the campaign name is required — sender defaults
// come from env, and the audience/subject/template are set on the edit page.
const createSchema = z.object({
  name: z.string().min(1).max(200),
  initialAudience: z
    .string()
    .regex(/^(segment|list):.+$/)
    .optional(),
});

export async function createDraftCampaign(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const env = getServerEnv();
  const parsed = createSchema.parse({
    name: formData.get("name"),
    initialAudience: formData.get("initialAudience") || undefined,
  });

  let segmentId: string | null = null;
  let listId: string | null = null;
  if (parsed.initialAudience) {
    const [kind, id] = parsed.initialAudience.split(":") as ["segment" | "list", string];
    if (kind === "segment") segmentId = id;
    else listId = id;
  }

  const slug = await uniqueSlug(slugify(parsed.name));
  // New campaigns start on the default brand (Settings → Senders).
  const scope = await currentScope();
  const brand = scope.all
    ? await defaultBrand()
    : scope.brands.find((b) => b.isDefault && b.sesVerified) ?? scope.brands.find((b) => b.sesVerified) ?? scope.brands[0];
  if (!brand) throw new Error("You don't have access to any sender yet. Ask an admin to give you one.");

  const campaign = await db.campaign.create({
    data: {
      name: parsed.name,
      slug,
      subject: "",
      previewText: null,
      fromName: brand.fromName,
      fromEmail: brand.fromAddresses[0] ?? env.SES_FROM_EMAIL,
      replyTo: brand.replyTo ?? env.SES_REPLY_TO ?? null,
      segmentId,
      listId,
      listIds: listId ? [listId] : [],
      status: CampaignStatus.DRAFT,
      createdById: user.id,
    },
  });

  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.create", resource: `campaign:${campaign.id}`, result: "success" },
  });
  revalidatePath("/marketing/campaigns");
  redirect(`/marketing/campaigns/${campaign.id}/edit`);
}

// Rename the draft (inline pencil on the edit page header).
export async function updateCampaignName(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const id = String(formData.get("id") ?? "");
  await assertCampaignAccess(id);
  const name = String(formData.get("name") ?? "").trim();
  if (!name) throw new Error("Name required");
  await db.campaign.update({ where: { id }, data: { name } });
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.rename", resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}`);
  revalidatePath(`/marketing/campaigns/${id}/edit`);
  redirect(`/marketing/campaigns/${id}/edit`);
}

// Sender section.
const senderSchema = z.object({
  fromName: z.string().min(1).max(120),
  fromEmail: z.string().email(),
  replyTo: z.string().email().optional(),
});

export async function updateCampaignSender(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const id = String(formData.get("id") ?? "");
  await assertCampaignAccess(id);
  const result = senderSchema.safeParse({
    fromName: formData.get("fromName"),
    fromEmail: formData.get("fromEmail"),
    replyTo: formData.get("replyTo") || undefined,
  });
  // Problems go back to the form as a message, not an error page.
  const back = (msg: string) =>
    redirect(`/marketing/campaigns/${id}/edit?open=sender&senderError=${encodeURIComponent(msg)}`);
  if (!result.success) back("Pick a From email and enter a From name (and a valid reply-to, if any).");
  const parsed = result.data!;
  if (!canSendAs(await currentScope(), parsed.fromEmail)) {
    back(`You don't have access to send as ${parsed.fromEmail}. Ask an admin for access to that sender.`);
  }
  if (!senderBrand(await listBrands(), parsed.fromEmail)) {
    back(`${parsed.fromEmail} can't send yet — its domain isn't verified in SES. Pick another sender, or click "Check SES" in Settings → Senders once it's verified.`);
  }
  await updateEditableCampaign(id, parsed);
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.update_sender", resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}/edit`);
  redirect(`/marketing/campaigns/${id}/edit`);
}

// Recipients section: one or more lists, OR a single segment.
export async function updateCampaignAudience(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const id = String(formData.get("id") ?? "");
  await assertCampaignAccess(id);
  const requestedListIds = Array.from(new Set(formData.getAll("listIds").map(String).filter(Boolean)));
  const segmentId = String(formData.get("segmentId") ?? "") || null;

  let data: { segmentId: string | null; listId: string | null; listIds: string[] };
  if (requestedListIds.length > 0) {
    // Keep the user's selection order; drop ids that no longer exist.
    const found = await db.contactList.findMany({
      where: { AND: [{ id: { in: requestedListIds } }, contactListWhere(await currentScope())] },
      select: { id: true },
    });
    const valid = new Set(found.map((l) => l.id));
    const listIds = requestedListIds.filter((l) => valid.has(l));
    if (listIds.length === 0) throw new Error("Selected lists no longer exist");
    data = { segmentId: null, listId: listIds[0] ?? null, listIds };
  } else if (segmentId) {
    data = { segmentId, listId: null, listIds: [] };
  } else {
    throw new Error("Select at least one list or a segment");
  }

  await updateEditableCampaign(id, data);
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.update_audience", resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}/edit`);
  redirect(`/marketing/campaigns/${id}/edit`);
}

// Subject section — subject line + preview text.
const subjectSchema = z.object({
  subject: z.string().min(1).max(300),
  previewText: z.string().max(300).optional(),
});

export async function updateCampaignSubject(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const id = String(formData.get("id") ?? "");
  await assertCampaignAccess(id);
  const parsed = subjectSchema.parse({
    subject: formData.get("subject"),
    previewText: formData.get("previewText") || undefined,
  });
  await updateEditableCampaign(id, parsed);
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.update_subject", resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}/edit`);
  redirect(`/marketing/campaigns/${id}/edit`);
}

// Design section — template only.
/**
 * Design section. Either pick a library template, or paste HTML for this
 * campaign only — optionally also saving it to the template library, in which
 * case the campaign simply points at the new template.
 */
export async function updateCampaignDesign(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const id = String(formData.get("id") ?? "");
  await assertCampaignAccess(id);
  const mode = String(formData.get("mode") ?? "template");
  const campaign = await db.campaign.findUnique({ where: { id }, select: { id: true, subject: true, status: true } });
  if (!campaign) throw new Error("Campaign not found");
  if (campaign.status !== CampaignStatus.DRAFT) throw new Error("Only draft campaigns can change design");

  let action = "campaign.update_template";
  if (mode === "text") {
    const text = String(formData.get("text") ?? "");
    if (!text.trim()) throw new Error("Write your message first");
    if (text.length > 100_000) throw new Error("The message is too long (max 100,000 characters)");
    await updateEditableCampaign(id, { customHtml: plainTextToEmailHtml(text), templateId: null });
    action = "campaign.update_design";
  } else if (mode === "html") {
    const html = String(formData.get("html") ?? "");
    if (!html.trim()) throw new Error("Paste some HTML first");
    if (html.length > 2_000_000) throw new Error("HTML is too large (max ~2 MB)");

    if (formData.get("saveAsTemplate") === "on") {
      const name = String(formData.get("templateName") ?? "").trim();
      const category = String(formData.get("templateCategory") ?? "Custom");
      if (!name) throw new Error("Template name is required");
      if (!(MARKETING_TEMPLATE_CATEGORIES as readonly string[]).includes(category)) throw new Error("Invalid category");
      const owner = await db.campaign.findUnique({ where: { id }, select: { fromEmail: true } });
      const template = await db.emailTemplate.create({
        data: {
          // Saved from a campaign: it belongs to that campaign's brand.
          brandKey: owner ? (await brandForAddress(owner.fromEmail)).key : null,
          name,
          category,
          subject: campaign.subject.trim() || name,
          designJson: { mode: "raw" },
          html,
          variables: extractVariables(html),
          createdById: user.id,
        },
      });
      await db.auditLog.create({
        data: {
          userId: user.id,
          action: "marketing_template.create",
          resource: `template:${template.id}`,
          metadata: { name, category, from: `campaign:${id}` },
          result: "success",
        },
      });
      await updateEditableCampaign(id, { templateId: template.id, customHtml: null });
      revalidatePath("/marketing/templates");
    } else {
      await updateEditableCampaign(id, { customHtml: html, templateId: null });
    }
    action = "campaign.update_design";
  } else {
    const templateId = z.string().min(1).parse(formData.get("templateId"));
    const template = await db.emailTemplate.findUnique({ where: { id: templateId }, select: { brandKey: true } });
    if (!template || !canUseTemplate(await currentScope(), template)) throw new Error("You can't use that template.");
    await updateEditableCampaign(id, { templateId, customHtml: null });
  }

  await db.auditLog.create({
    data: { userId: user.id, action, resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}/edit`);
  redirect(`/marketing/campaigns/${id}/edit`);
}

export async function sendCampaignTest(campaignId: string, rawRecipients: string) {
  await requirePermission("campaigns.manage");
  await assertCampaignAccess(campaignId);
  const recipients = parseCampaignSeedInboxes(rawRecipients);
  if (!recipients.ok) return { ok: false as const, error: recipients.error };
  const campaign = await db.campaign.findUnique({ where: { id: campaignId }, include: { template: true } });
  const designHtml = campaign?.customHtml ?? campaign?.template?.html;
  if (campaign?.intelligenceProjectId) return { ok: false as const, error: "Run allowlisted tests in Mail Intelligence." };
  if (!campaign || !designHtml) return { ok: false as const, error: "campaign design not found" };
  const brand = await brandForAddress(campaign.fromEmail);
  const variables = [...new Set([...extractVariables(campaign.subject), ...extractVariables(designHtml)])];
  const results: Array<{ email: string; ok: boolean; providerMessageId?: string; error?: string }> = [];

  // Send independently: each seed inbox receives the recipient-specific
  // unsubscribe URL and exact production headers/body shape.
  for (const email of recipients.emails) {
    const sample = Object.fromEntries(variables.map((v) => [v, v === "email" ? email : `sample_${v}`]));
    const listUnsub = oneClickUnsubscribeUrl({
      email,
      category: EmailCategory.MARKETING,
      campaignId: campaign.id,
      brandKey: brand.key,
    });
    try {
      const subject = renderTemplate(campaign.subject, sample);
      const html = renderCampaignHtml(designHtml, sample, {
        email,
        campaignId: campaign.id,
        slug: campaign.slug,
        previewText: campaign.previewText,
        brand,
      });
      const res = await EmailService.sendTest({
        to: email,
        subject,
        subjectPrefix: "",
        html,
        text: htmlToPlainText(html),
        fromEmail: campaign.fromEmail,
        fromName: campaign.fromName,
        replyTo: campaign.replyTo ?? undefined,
        headers: {
          "List-Unsubscribe": `<${listUnsub}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
        tags: { kind: "seed", campaignId: campaign.id },
      });
      results.push({ email, ok: true, providerMessageId: res.providerMessageId });
    } catch (err) {
      results.push({ email, ok: false, error: (err as Error).message });
    }
  }

  const sent = results.filter((result) => result.ok).length;
  return sent === results.length
    ? { ok: true as const, sent, results }
    : { ok: false as const, error: `Sent to ${sent} of ${results.length} seed inboxes.`, sent, results };
}

/**
 * Estimate audience + cost from the campaign's segment. Runs on demand from the
 * detail page's "Refresh estimate" button and before launch.
 */
export async function estimateCampaign(campaignId: string, opts: { refreshKlymb?: boolean } = {}) {
  const user = await requireRole([Role.ADMIN, Role.MARKETER, Role.VIEWER]);
  if (!(await hasCampaignAccess(campaignId))) return { ok: false as const, error: "campaign not found" };
  const env = getServerEnv();
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    include: { segment: true, list: true },
  });
  if (!campaign) return { ok: false as const, error: "campaign not found" };

  const listIds = campaignListIds(campaign);
  // Live Klymb lists are re-read first so the estimate matches what a launch
  // would send. Viewers only see the last refresh.
  if (opts.refreshKlymb && listIds.length > 0 && user.role !== Role.VIEWER) {
    try {
      await refreshKlymbListsForCampaign(listIds, user.id);
    } catch (err) {
      return { ok: false as const, error: (err as Error).message };
    }
  }
  const byType = await audienceTypeCounts(campaign);

  if (listIds.length > 0) {
    const matching = await countListsAudience(listIds);
    const cost = (matching / 1000) * env.SES_COST_PER_THOUSAND_USD;
    return {
      ok: true as const,
      matching,
      suppressed: 0,
      final: matching,
      costUsd: Number(cost.toFixed(2)),
      byType,
    };
  }

  if (!campaign.segment) return { ok: false as const, error: "audience not set" };
  const rules = ruleTreeSchema.safeParse(campaign.segment.rules);
  if (!rules.success) return { ok: false as const, error: "segment rules invalid" };
  const audience = await computeAudience(rules.data);
  const cost = (audience.final / 1000) * env.SES_COST_PER_THOUSAND_USD;
  return { ok: true as const, ...audience, costUsd: Number(cost.toFixed(2)), byType };
}

/**
 * Schedule or send-now the campaign. Actual fan-out (creating one EmailJob per
 * recipient and enqueueing them) is implemented in Phase 13's worker; here we
 * flip status to SCHEDULED/QUEUED and record the scheduled time. Phase 13's
 * launcher picks up SCHEDULED campaigns whose time has arrived.
 */
export async function launchCampaign(formData: FormData) {
  const user = await requirePermission("campaigns.manage");
  const id = String(formData.get("id") ?? "");
  await assertCampaignAccess(id);
  const scheduledForRaw = String(formData.get("scheduledFor") ?? "");
  const sendNow = formData.get("sendNow") === "on";

  const campaign = await db.campaign.findUnique({ where: { id }, include: { segment: true, template: { select: { html: true } } } });
  if (!campaign) throw new Error("Campaign not found");
  if (campaign.status !== CampaignStatus.DRAFT && campaign.status !== CampaignStatus.SCHEDULED) {
    throw new Error(`Campaign cannot be launched from status ${campaign.status}`);
  }
  if (!hasIntelligenceApproval(campaign, campaign.customHtml ?? campaign.template?.html, campaign.segment?.rules)) {
    throw new Error("An admin must approve the current Studio campaign before launch.");
  }
  // SES rejects every email from an unverified domain — stop before sending any.
  if (!senderBrand(await listBrands(), campaign.fromEmail)) {
    throw new Error(`The sender ${campaign.fromEmail} is not on a domain verified in SES. Check it in Settings → Senders.`);
  }
  // Mailing professionals or recruiters by mistake is hard to undo: the
  // sender has to tick a box that says they mean to.
  const types = await audienceTypeCounts(campaign);
  if ((types.PROFESSIONAL > 0 || types.RECRUITER > 0) && formData.get("confirmAudience") !== "on") {
    throw new Error(
      `This audience includes ${types.PROFESSIONAL} professional(s) and ${types.RECRUITER} recruiter(s). ` +
        `Tick "I mean to email professionals / recruiters" to send, or change the audience.`,
    );
  }

  let data: Prisma.CampaignUpdateInput;
  if (sendNow) {
    data = { status: CampaignStatus.QUEUED, scheduledAt: new Date() };
  } else {
    if (!scheduledForRaw) {
      throw new Error("Pick a date and time, or tick 'Send now'.");
    }
    const parsed = new Date(scheduledForRaw);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error("Schedule date is invalid — pick a valid date and time.");
    }
    data = { status: CampaignStatus.SCHEDULED, scheduledAt: parsed };
  }

  if (campaign.intelligenceProjectId) {
    const changed = await db.campaign.updateMany({
      where: { id, status: campaign.status, updatedAt: campaign.updatedAt },
      data: data as Prisma.CampaignUpdateManyMutationInput,
    });
    if (!changed.count) throw new Error("Campaign changed. Review the current draft first.");
  } else {
    await db.campaign.update({ where: { id }, data });
  }
  await db.auditLog.create({
    data: {
      userId: user.id,
      action: sendNow ? "campaign.send_now" : "campaign.schedule",
      resource: `campaign:${id}`,
      metadata: { scheduledFor: data.scheduledAt?.toString?.() ?? null, audienceByType: types },
      result: "success",
    },
  });

  // Phase 13's launcher endpoint will pick this up and create per-recipient jobs.
  // For send-now, run the fanout inline so the pipeline flows end-to-end.
  //
  // We MUST await here: on Vercel serverless a fire-and-forget promise dies
  // the moment the response ships (the function is frozen), so the fanout
  // would never enqueue anything and the campaign would sit in QUEUED
  // forever with Started=—. Awaiting keeps the function alive until the fan
  // out is done. For small tests (single recipient) this is a few hundred
  // ms; for larger sends we'll layer a QStash-backed batched launcher.
  if (sendNow) {
    const { launchCampaignFanout } = await import("@/server/campaigns/launcher");
    try {
      await launchCampaignFanout(id);
    } catch (err) {
      logger.error({ err, campaignId: id }, "campaign.launch.fanout_failed");
      throw new Error(
        `Fan-out failed: ${(err as Error).message}. The campaign is still in QUEUED; retry from the detail page.`,
      );
    }
  }

  revalidatePath(`/marketing/campaigns/${id}`);
  redirect(`/marketing/campaigns/${id}`);
}

const IN_FLIGHT: CampaignStatus[] = [CampaignStatus.QUEUED, CampaignStatus.SENDING, CampaignStatus.PAUSED];

export async function deleteCampaign(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await requirePermission("campaigns.manage");
  if (!(await hasCampaignAccess(id))) return { ok: false, error: "You don't have access to this campaign's sender." };
  const campaign = await db.campaign.findUnique({ where: { id }, select: { status: true, name: true } });
  if (!campaign) return { ok: false, error: "Campaign not found." };
  if (IN_FLIGHT.includes(campaign.status)) {
    return { ok: false, error: `“${campaign.name}” is ${campaign.status.toLowerCase()}. Cancel it first, then delete.` };
  }

  // Email jobs survive the delete (their campaign link is nulled) so delivery
  // history stays intact. Anything still unsent must never go out afterwards.
  await db.$transaction([
    db.emailJob.updateMany({
      where: { campaignId: id, status: { in: [EmailJobStatus.PENDING, EmailJobStatus.QUEUED] } },
      data: { status: EmailJobStatus.SKIPPED, errorCode: "campaign_deleted" },
    }),
    db.campaign.delete({ where: { id } }),
  ]);
  await db.auditLog.create({
    data: {
      userId: user.id,
      action: "campaign.delete",
      resource: `campaign:${id}`,
      metadata: { name: campaign.name, status: campaign.status },
      result: "success",
    },
  });
  revalidatePath("/marketing/campaigns");
  return { ok: true };
}

/**
 * Copy a campaign into a new draft: name "<name> (copy)", same subject,
 * preview text, sender, audience and design. Nothing that belongs to a send
 * is copied — no schedule, no stats, no frozen snapshot — so the copy is
 * edited and launched like any new campaign.
 */
export async function duplicateCampaign(id: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const user = await requirePermission("campaigns.manage");
  if (!(await hasCampaignAccess(id))) return { ok: false, error: "You don't have access to this campaign's sender." };
  const src = await db.campaign.findUnique({ where: { id } });
  if (!src) return { ok: false, error: "Campaign not found." };

  const name = `${src.name} (copy)`.slice(0, 200);
  const copy = await db.campaign.create({
    data: {
      name,
      slug: await uniqueSlug(slugify(name)),
      subject: src.subject,
      previewText: src.previewText,
      fromName: src.fromName,
      fromEmail: src.fromEmail,
      replyTo: src.replyTo,
      templateId: src.templateId,
      // A launched campaign whose design was a template keeps it in
      // templateId; one that was pasted HTML keeps it in customHtml.
      customHtml: src.customHtml,
      intelligenceProjectId: src.intelligenceProjectId,
      intelligencePlainText: src.intelligencePlainText,
      segmentId: src.segmentId,
      listId: src.listId,
      listIds: src.listIds,
      status: CampaignStatus.DRAFT,
      createdById: user.id,
    },
    select: { id: true },
  });
  await db.auditLog.create({
    data: {
      userId: user.id,
      action: "campaign.duplicate",
      resource: `campaign:${copy.id}`,
      metadata: { from: id },
      result: "success",
    },
  });
  revalidatePath("/marketing/campaigns");
  return { ok: true, id: copy.id };
}

export async function cancelCampaign(id: string) {
  const user = await requirePermission("campaigns.manage");
  await assertCampaignAccess(id);
  const campaign = await db.campaign.findUnique({ where: { id } });
  if (!campaign) throw new Error("Not found");
  if (campaign.status === CampaignStatus.COMPLETED) throw new Error("Already completed");
  await db.campaign.update({
    where: { id },
    data: { status: CampaignStatus.CANCELLED, cancelledAt: new Date() },
  });
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.cancel", resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}`);
}

export async function pauseCampaign(id: string) {
  const user = await requirePermission("campaigns.manage");
  await assertCampaignAccess(id);
  await db.campaign.update({ where: { id }, data: { status: CampaignStatus.PAUSED } });
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.pause", resource: `campaign:${id}`, result: "success" },
  });
  revalidatePath(`/marketing/campaigns/${id}`);
}

export async function resumeCampaign(id: string) {
  const user = await requirePermission("campaigns.manage");
  await assertCampaignAccess(id);
  await db.campaign.update({ where: { id }, data: { status: CampaignStatus.SENDING } });
  await db.auditLog.create({
    data: { userId: user.id, action: "campaign.resume", resource: `campaign:${id}`, result: "success" },
  });
  // Requeue any still-PENDING recipients.
  const { requeuePendingRecipients } = await import("@/server/campaigns/launcher");
  await requeuePendingRecipients(id).catch((err) =>
    logger.error({ err, campaignId: id }, "campaign.resume.requeue_failed"),
  );
  revalidatePath(`/marketing/campaigns/${id}`);
}
