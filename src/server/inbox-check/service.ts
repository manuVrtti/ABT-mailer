import { randomBytes } from "node:crypto";
import { EmailCategory, EmailType, type InboxCheck, type InboxPlacement, type Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getServerEnv } from "@/lib/env";
import { enqueueDeliveries } from "@/server/queue/publish";
import { isQStashConfigured } from "@/server/queue/qstash";
import { INBOX_CHECK_EVENT, allowedInboxAddresses, inboxAllowed } from "@/server/mail-intelligence/seeds";
import { inspectReceived } from "@/server/mail-intelligence/evidence";
import { renderCampaignText } from "@/server/mail-intelligence/presentation";
import { sampleVariables, type Tracking } from "@/server/mail-intelligence/validate";
import { getEmailProvider } from "@/server/email/provider-factory";
import { renderTemplate } from "@/server/email/render";
import { renderCampaignHtml } from "@/server/campaigns/launcher";
import { brandForAddress } from "@/server/brands";
import { unsubscribeUrl } from "@/server/unsubscribe/token";
import { htmlToPlainText, plainTextSource, plainTextToEmailHtml, stripPlainTextMarker } from "@/lib/plain-text-email";
import { accessToken, placementFromLabels, recentFromSender, type ReceivedMessage } from "./google";
import { decryptToken } from "./crypto";
import { respondJson } from "./openai";

/** One version of the mail under test. `html` is the design (plain-text versions carry the abt:plain-text marker). */
export type Variant = {
  key: string;
  label: string;
  subject: string;
  previewText: string;
  html: string;
  plainText?: string;
  /** Why the AI wrote it this way (empty for the original or hand-written versions). */
  why: string;
};

export const MAX_VARIANTS = 5;
export const MAX_SEEDS = 8;
/** After this long, a mail still not found in a seed's Gmail counts as NOT_FOUND. */
const GIVE_UP_MS = 10 * 60_000;

export function readVariants(check: Pick<InboxCheck, "variants">): Variant[] {
  return Array.isArray(check.variants) ? (check.variants as unknown as Variant[]) : [];
}

/** The campaign as it would go out today: its subject, preview text and design. */
export function originalVariant(c: { subject: string; previewText: string | null; customHtml: string | null; template: { html: string } | null }): Variant | null {
  const html = c.customHtml ?? c.template?.html;
  if (!html || !c.subject) return null;
  return { key: "v1", label: "Original", subject: c.subject, previewText: c.previewText ?? "", html, why: "" };
}

/** Hidden preheader: the line Gmail shows after the subject in the inbox list. */
export function withPreheader(html: string, previewText: string): string {
  const text = previewText.trim();
  if (!text) return html;
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // The trailing zero-width spaces stop Gmail from pulling body text in after a short preheader.
  const pad = "&#847;&zwnj;&nbsp;".repeat(40);
  const div = `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:transparent;opacity:0">${esc}${pad}</div>`;
  return /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, (m) => m + div) : div + html;
}

// ---------------------------------------------------------------------------
// AI versions
// ---------------------------------------------------------------------------

const AI_INSTRUCTIONS = `Write factual Klymb.ai or ABTalksOnAI email alternatives for opted-in readers.
Keep the same offer, sender, and exact main URL. Never invent facts, dates, prices or urgency.
Use a short conversational subject and clear plain-text paragraphs. If using personalization, use
{{first_name | default: "there"}}. Give each variant a short label and explain what changed in one sentence.
Never claim to know where an email will land or suggest interfering with inbox classification.`;

const AI_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["variants"],
  properties: {
    variants: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "subject", "previewText", "body", "why"],
        properties: {
          label: { type: "string" },
          subject: { type: "string" },
          previewText: { type: "string" },
          body: { type: "string" },
          why: { type: "string" },
        },
      },
    },
  },
};

export async function generateVariants(original: Variant, count: number, senderName: string): Promise<Variant[]> {
  const n = Math.max(1, Math.min(count, MAX_VARIANTS - 1));
  const body = plainTextSource(original.html) ?? htmlToPlainText(stripPlainTextMarker(original.html));
  const out = await respondJson<{ variants: { label: string; subject: string; previewText: string; body: string; why: string }[] }>({
    instructions: AI_INSTRUCTIONS,
    schemaName: "email_versions",
    schema: AI_SCHEMA,
    text: [
      `Write exactly ${n} alternative version(s).`,
      `Sender name shown in the inbox: ${senderName}`,
      `Subject: ${original.subject}`,
      `Preview text: ${original.previewText || "(none)"}`,
      `Body:\n${body.slice(0, 8000)}`,
    ].join("\n\n"),
  });
  return out.variants.slice(0, n).map((v, i) => ({
    key: `v${i + 2}`,
    label: v.label.slice(0, 60) || `Version ${i + 2}`,
    subject: v.subject.slice(0, 200),
    previewText: v.previewText.slice(0, 300),
    html: plainTextToEmailHtml(v.body),
    why: v.why.slice(0, 400),
  }));
}

const VERDICT_INSTRUCTIONS = `You read the results of a Gmail inbox-placement test: several versions of one email were each sent to the same few test Gmail accounts, and you get where each landed (Primary, Promotions, Updates, Spam...).
Write a short verdict for a non-technical marketing team, in plain English: describe the observed outcomes and missing data, and suggest a single change to test. Explain the uncertainty from a small test panel and make no guarantees. No more than 150 words. No markdown headings; short paragraphs or a short list is fine.`;

export async function writeVerdict(checkId: string): Promise<string> {
  const check = await db.inboxCheck.findUniqueOrThrow({ where: { id: checkId }, include: { results: true } });
  if (!check.results.some((row) => ["PRIMARY", "PROMOTIONS", "UPDATES", "SOCIAL", "FORUMS", "SPAM"].includes(row.placement))) {
    throw new Error("Collect at least one observed Gmail placement first.");
  }
  const variants = readVariants(check);
  const lines = variants.map((v) => {
    const rs = check.results.filter((r) => r.variantKey === v.key);
    const counts = rs.reduce<Record<string, number>>((acc, r) => ((acc[r.placement] = (acc[r.placement] ?? 0) + 1), acc), {});
    const body = (plainTextSource(v.html) ?? htmlToPlainText(stripPlainTextMarker(v.html))).slice(0, 1500);
    return [
      `Version "${v.label}" (${plainTextSource(v.html) !== null ? "plain text" : "designed HTML"})`,
      `Subject: ${v.subject}`,
      `Preview: ${v.previewText || "(none)"}`,
      `Results: ${JSON.stringify(counts)}`,
      `Body:\n${body}`,
    ].join("\n");
  });
  const out = await respondJson<{ verdict: string }>({
    instructions: VERDICT_INSTRUCTIONS,
    schemaName: "inbox_verdict",
    schema: { type: "object", additionalProperties: false, required: ["verdict"], properties: { verdict: { type: "string" } } },
    text: `Sender: ${check.fromName} <${check.fromEmail}>\n\n${lines.join("\n\n---\n\n")}`,
  });
  await db.inboxCheck.update({ where: { id: checkId }, data: { aiSummary: out.verdict } });
  return out.verdict;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export async function createAndSendCheck(input: {
  name: string;
  campaignId: string | null;
  campaignSlug: string;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;
  variants: Variant[];
  userId: string;
  projectId?: string;
  requestKey?: string;
  trackingMode?: Tracking;
  seedIds?: string[];
  optimization?: { id: string; round: number; nextRound: number };
}): Promise<{ id: string; sent: number; failed: number; queued: number }> {
  const trackingMode = input.trackingMode ?? "standard";
  if (trackingMode === "no-tracking" && process.env.MAIL_INTELLIGENCE_NO_TRACKING_ENABLED !== "true") {
    throw new Error("Configure the klymb-no-tracking SES configuration set first.");
  }
  if (getEmailProvider().name !== "mock" && (!isQStashConfigured() || !getServerEnv().SES_CONFIGURATION_SET)) {
    throw new Error("Live placement tests require QStash and the standard SES configuration set.");
  }
  const variants = input.variants.slice(0, MAX_VARIANTS);
  if (!variants.length) throw new Error("Add at least one version.");
  const brand = await brandForAddress(input.fromEmail);
  const existing = input.requestKey ? await db.inboxCheck.findUnique({ where: { requestKey: input.requestKey } }) : null;
  const checkId = existing?.id ?? await db.$transaction(async (tx) => {
    if (input.requestKey) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.requestKey}))`;
      const prior = await tx.inboxCheck.findUnique({ where: { requestKey: input.requestKey } });
      if (prior) return prior.id;
    }
    const seeds = await tx.inboxSeed.findMany({
      where: {
        disconnectedAt: null, email: { in: allowedInboxAddresses() },
        ...(input.seedIds ? { id: { in: input.seedIds } } : {}),
      },
      orderBy: { id: "asc" },
      take: MAX_SEEDS,
      select: { id: true, email: true },
    });
    if (!seeds.length || (input.seedIds && input.seedIds.length !== seeds.length)) {
      throw new Error("Connect all approved accounts for this test panel.");
    }
    if (input.optimization) {
      const changed = await tx.mailIntelligenceOptimization.updateMany({
        where: { id: input.optimization.id, status: "RUNNING", nextRound: input.optimization.round },
        data: { nextRound: input.optimization.nextRound },
      });
      if (!changed.count) throw new Error("This optimization round is no longer active.");
    }
    const check = await tx.inboxCheck.create({ data: {
      name: input.name.slice(0, 200), campaignId: input.campaignId, projectId: input.projectId,
      requestKey: input.requestKey, trackingMode, fromEmail: input.fromEmail, fromName: input.fromName,
      replyTo: input.replyTo, variants: variants as unknown as Prisma.InputJsonValue, createdById: input.userId,
      optimizationId: input.optimization?.id, round: input.optimization?.round,
    } });
    for (const [index, seed] of seeds.entries()) {
      for (const variant of [...variants.slice(index % variants.length), ...variants.slice(0, index % variants.length)]) {
        const marker = randomBytes(16).toString("hex");
        const vars = { ...sampleVariables, email: seed.email };
        const claims = { email: seed.email, category: "MARKETING" as const, brandKey: brand.key };
        const html = renderCampaignHtml(variant.html, vars, {
          ...claims, campaignId: check.id, slug: input.campaignSlug,
          previewText: renderTemplate(variant.previewText, vars, { escape: false }), brand,
        });
        const subject = renderTemplate(variant.subject, vars, { escape: false }).replace(/[\r\n\u0000]/g, " ");
        await tx.inboxCheckResult.create({ data: {
          seed: { connect: { id: seed.id } }, check: { connect: { id: check.id } }, variantKey: variant.key, marker,
          emailJob: { create: {
            idempotencyKey: `inbox-check-${marker}`, recipientEmail: seed.email,
            emailType: EmailType.MARKETING, category: EmailCategory.MARKETING, eventType: INBOX_CHECK_EVENT,
            fromEmail: input.fromEmail, fromName: input.fromName, replyTo: input.replyTo,
            subject, variables: {},
            renderedHtml: html, renderedText: renderCampaignText(variant.plainText, html, vars, input.campaignSlug, unsubscribeUrl(claims)),
          } },
        } });
      }
    }
    await tx.auditLog.create({ data: { userId: input.userId, action: "inbox_check.run",
      resource: `inbox_check:${check.id}`, metadata: { trackingMode, seedCount: seeds.length, variantCount: variants.length },
      result: "success" } });
    return check.id;
  }, { timeout: 15_000 });

  const queued = await queueInboxCheck(checkId);
  const [sent, failed] = await Promise.all([
    db.emailJob.count({ where: { inboxCheckResult: { checkId }, status: { in: ["SENT", "DELIVERED"] } } }),
    db.emailJob.count({ where: { inboxCheckResult: { checkId }, status: { in: ["FAILED", "SKIPPED", "BOUNCED", "COMPLAINED"] } } }),
  ]);
  return { id: checkId, sent, failed, queued };
}

export async function queueInboxCheck(checkId: string) {
  const jobs = await db.emailJob.findMany({
    where: { inboxCheckResult: { checkId }, status: "PENDING", queuedAt: null },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return enqueueDeliveries(jobs.map((job) => job.id));
}

export async function refreshPlacements(checkId: string): Promise<{ pending: number }> {
  const claimed = await db.inboxCheck.updateMany({
    where: { id: checkId, OR: [{ lastPolledAt: null }, { lastPolledAt: { lt: new Date(Date.now() - 25_000) } }] },
    data: { lastPolledAt: new Date() },
  });
  if (!claimed.count) return { pending: await db.inboxCheckResult.count({ where: { checkId, placement: "PENDING" } }) };
  const check = await db.inboxCheck.findUniqueOrThrow({
    where: { id: checkId },
    include: { results: { where: { placement: "PENDING" }, include: {
      seed: true, emailJob: { select: { status: true, sentAt: true, renderedHtml: true, providerMessageId: true } },
    } } },
  });
  const bySeed = new Map<string, typeof check.results>();
  for (const result of check.results) bySeed.set(result.seedId, [...(bySeed.get(result.seedId) ?? []), result]);
  let pending = 0;
  await Promise.all([...bySeed.values()].map(async (results) => {
    const seed = results[0]!.seed;
    const canRead = !seed.disconnectedAt && inboxAllowed(seed.email) && getEmailProvider().name !== "mock";
    const candidates = results.filter((result) => result.sentAt || result.emailJob?.sentAt);
    let found: Map<string, ReceivedMessage> | null = null;
    if (canRead && candidates.length) {
      try {
        found = await recentFromSender(await accessToken(decryptToken(seed.refreshToken)), check.fromEmail,
          new Date(Math.min(...candidates.map((r) => (r.sentAt ?? r.emailJob!.sentAt!).getTime()))),
          new Set(candidates.map((result) => result.marker)), AbortSignal.timeout(23_000));
        if (seed.lastError) await db.inboxSeed.update({ where: { id: seed.id }, data: { lastError: null } });
      } catch {
        await db.inboxSeed.update({ where: { id: seed.id }, data: { lastError: "Gmail read failed. Reconnect if the issue persists." } });
      }
    }
    for (const result of results) {
      const message = found?.get(result.marker);
      const sentAt = result.sentAt ?? result.emailJob?.sentAt;
      const expired = Date.now() - (sentAt ?? check.createdAt).getTime() > GIVE_UP_MS;
      const status = result.emailJob?.status;
      let placement: InboxPlacement | undefined;
      if (status === "SKIPPED") placement = "SUPPRESSED";
      else if (status === "FAILED" || status === "BOUNCED" || status === "COMPLAINED") placement = "FAILED";
      else if (message) placement = placementFromLabels(message.labels);
      else if ((sentAt && !canRead) || expired) placement = found && sentAt ? "NOT_FOUND" : "INCONCLUSIVE";

      if (!placement) {
        pending++;
        continue;
      }
      const evidence = message?.raw
        ? await inspectReceived(message.raw, result.emailJob?.renderedHtml ?? "", check.trackingMode).catch(() => null)
        : null;
      await db.inboxCheckResult.updateMany({
        where: { id: result.id, placement: "PENDING" },
        data: { placement, checkedAt: new Date(), sentAt,
          providerMessageId: result.emailJob?.providerMessageId ?? result.providerMessageId,
          receivedEvidence: evidence ?? undefined },
      });
    }
  }));
  return { pending };
}
