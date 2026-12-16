"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { intelligenceAccess, reserveIntelligenceAction } from "@/server/mail-intelligence/access";
import { decryptToken } from "@/server/inbox-check/crypto";
import { revokeInboxToken } from "@/server/inbox-check/google";
import { db } from "@/lib/db";
import { requirePermission } from "@/server/access/permissions";
import { canSendAs, currentScope } from "@/server/access/scope";
import {
  MAX_VARIANTS,
  createAndSendCheck,
  generateVariants,
  originalVariant,
  queueInboxCheck,
  refreshPlacements,
  writeVerdict,
  type Variant,
} from "@/server/inbox-check/service";
import { plainTextToEmailHtml } from "@/lib/plain-text-email";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function campaignFor(id: string) {
  const c = await db.campaign.findUnique({ where: { id }, include: { template: { select: { html: true } } } });
  if (!c || !canSendAs(await currentScope(), c.fromEmail)) throw new Error("Campaign not found.");
  return c;
}

export async function removeSeed(id: string): Promise<Result<object>> {
  const { user } = await intelligenceAccess("admin");
  const seed = await db.inboxSeed.findUnique({ where: { id } });
  if (!seed || seed.disconnectedAt) return { ok: false, error: "Already disconnected." };
  const disconnected = await db.inboxSeed.updateMany({
    where: { id, updatedAt: seed.updatedAt },
    data: { refreshToken: "", disconnectedAt: new Date(), lastError: null },
  });
  if (!disconnected.count) return { ok: false, error: "Inbox changed. Reload and try again." };
  let revoked = true;
  try {
    await revokeInboxToken(decryptToken(seed.refreshToken));
  } catch {
    revoked = false;
  }
  await db.auditLog.create({ data: { userId: user.id, action: "inbox_check.seed.remove", resource: `inbox_seed:${seed.email}`,
    metadata: { revoked }, result: "success" } });
  revalidatePath("/marketing/inbox-check");
  return { ok: true };
}

/** The campaign's own version plus `count` AI-written ones. */
export async function draftVersions(campaignId: string, count: number): Promise<Result<{ variants: Variant[] }>> {
  const user = await requirePermission("campaigns.manage");
  try {
    if (count > 0) await reserveIntelligenceAction(user.id, "ai", 20, 60 * 60_000);
    const c = await campaignFor(campaignId);
    const original = originalVariant(c);
    if (!original) return { ok: false, error: "This campaign has no subject or design yet." };
    const ai = count > 0 ? await generateVariants(original, count, c.fromName) : [];
    return { ok: true, variants: [original, ...ai] };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

const variantSchema = z.object({
  key: z.string().max(40),
  label: z.string().trim().min(1).max(60),
  subject: z.string().trim().min(1).max(200),
  previewText: z.string().max(300),
  /** Either the design (unchanged original) or plain text for edited / hand-written versions. */
  html: z.string().max(500_000).optional(),
  body: z.string().max(20_000).optional(),
  why: z.string().max(400),
});

export async function startCheck(input: { campaignId: string; variants: unknown[] }): Promise<Result<{ id: string; sent: number; failed: number }>> {
  const user = await requirePermission("campaigns.manage");
  try {
    await reserveIntelligenceAction(user.id, "test", 5, 60 * 60_000);
    const c = await campaignFor(input.campaignId);
    if (c.intelligenceProjectId) throw new Error("Open the project in Mail Intelligence to test this campaign.");
    const parsed = z.array(variantSchema).min(1).max(MAX_VARIANTS).parse(input.variants);
    const original = originalVariant(c);
    const variants: Variant[] = parsed.map((v, i) => {
      // The original's design is taken from the campaign itself, never from the browser.
      const html = v.body !== undefined ? plainTextToEmailHtml(v.body) : v.key === "v1" && original ? original.html : null;
      if (!html || !html.trim()) throw new Error(`"${v.label}" has no body.`);
      return { key: `v${i + 1}`, label: v.label, subject: v.subject, previewText: v.previewText, html, why: v.why };
    });
    const out = await createAndSendCheck({
      name: c.name,
      campaignId: c.id,
      campaignSlug: c.slug,
      fromEmail: c.fromEmail,
      fromName: c.fromName,
      replyTo: c.replyTo,
      variants,
      userId: user.id,
      requestKey: `legacy-${randomUUID()}`,
    });
    await db.auditLog.create({
      data: { userId: user.id, action: "inbox_check.run", resource: `inbox_check:${out.id}`, result: "success", metadata: { campaignId: c.id, sent: out.sent, failed: out.failed } },
    });
    return { ok: true, ...out };
  } catch (err) {
    return { ok: false, error: err instanceof z.ZodError ? "Every version needs a name and a subject." : (err as Error).message };
  }
}

async function visibleCheck(id: string) {
  const check = await db.inboxCheck.findUnique({ where: { id }, select: { id: true, fromEmail: true } });
  if (!check || !canSendAs(await currentScope(), check.fromEmail)) throw new Error("Check not found.");
  return check;
}

export async function refreshCheck(id: string): Promise<Result<{ pending: number }>> {
  await requirePermission("campaigns.manage");
  try {
    await visibleCheck(id);
    await queueInboxCheck(id);
    const out = await refreshPlacements(id);
    revalidatePath(`/marketing/inbox-check/${id}`);
    return { ok: true, ...out };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function askVerdict(id: string): Promise<Result<object>> {
  const user = await requirePermission("campaigns.manage");
  try {
    await visibleCheck(id);
    await reserveIntelligenceAction(user.id, "ai", 20, 60 * 60_000);
    await writeVerdict(id);
    revalidatePath(`/marketing/inbox-check/${id}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
