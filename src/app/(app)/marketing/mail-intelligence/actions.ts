"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { briefSchema, contentSchema, createVariant, designs, renderDesign, sections, variantSchema, variantsSchema } from "@/lib/mail-intelligence/design";
import { intelligenceAccess, reserveIntelligenceAction } from "@/server/mail-intelligence/access";
import { generateMail, reviseSection } from "@/server/mail-intelligence/ai";
import { inspectDraft, safeFixes, sandboxPreview } from "@/server/mail-intelligence/validate";
import { checkDestinations } from "@/server/mail-intelligence/links";
import { approvalHash } from "@/server/mail-intelligence/approval";
import { checkSuppressionBulk } from "@/server/email/suppression";
import { listBrands, senderBrand } from "@/server/brands";
import { createAndSendCheck } from "@/server/inbox-check/service";

const path = "/marketing/mail-intelligence";
const id = z.string().min(1).max(100);
const hosts = () => (process.env.MAIL_INTELLIGENCE_LINK_CHECK_HOSTS ?? "").split(/[,\s]+/);
const requestSchema = z.object({ projectId: id, revision: z.number().int().positive() });

async function loadProject(projectId: string, revision?: number) {
  const project = await db.mailIntelligenceProject.findUnique({ where: { id: id.parse(projectId) } });
  if (!project) throw new Error("Project could not be found.");
  if (revision !== undefined && project.revision !== revision) throw new Error("This project changed. Reload it before continuing.");
  return { project, brief: briefSchema.parse(project.brief), variants: variantsSchema.parse(project.variants) };
}

function errorResult(error: unknown) {
  if (error instanceof z.ZodError) return { ok: false as const, error: "Check the required fields and length limits." };
  if (error instanceof Error && ("digest" in error || error.message.includes("NEXT_"))) throw error;
  if (error instanceof Error && !/Prisma|Invalid `|\n|Failed to fetch|fetch failed|abort|JSON/i.test(error.message)) {
    return { ok: false as const, error: error.message.slice(0, 250) };
  }
  logger.warn({ type: error instanceof Error ? error.name : typeof error }, "mail_intelligence.action.failed");
  return { ok: false as const, error: "The operation could not be completed. Try again." };
}

export async function createStudioProject(input: unknown) {
  const { user } = await intelligenceAccess("edit");
  try {
    const { brief, count } = z.object({ brief: briefSchema, count: z.number().int().min(0).max(5) }).parse(input);
    await reserveIntelligenceAction(user.id, count ? "ai" : "draft_create", 20, 60 * 60_000);
    const variants = count ? await generateMail(brief, count) : [
      createVariant({ label: "Draft", subject: brief.name, previewText: "", headline: brief.name,
        copy: "Add your email copy here.", cta: "Learn more" }, "v1", brief.style, brief.url),
    ];
    const project = await db.$transaction(async (tx) => {
      const created = await tx.mailIntelligenceProject.create({
        data: { name: brief.name, brief, variants, createdById: user.id },
      });
      await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.project.create",
        resource: `project:${created.id}`, metadata: { variantCount: variants.length, ai: !!count }, result: "success" } });
      return created;
    });
    revalidatePath(path);
    return { ok: true as const, id: project.id };
  } catch (error) { return errorResult(error); }
}

export async function saveStudioProject(input: unknown) {
  const { user } = await intelligenceAccess("edit");
  try {
    const { projectId, revision, variants } = requestSchema.extend({ variants: variantsSchema }).parse(input);
    await db.$transaction(async (tx) => {
      const result = await tx.mailIntelligenceProject.updateMany({
        where: { id: projectId, revision }, data: { variants, revision: { increment: 1 } },
      });
      if (!result.count) throw new Error("This project changed. Reload it before saving.");
      await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.project.save",
        resource: `project:${projectId}`, metadata: { revision: revision + 1 }, result: "success" } });
    });
    revalidatePath(`${path}/${projectId}`);
    return { ok: true as const, revision: revision + 1 };
  } catch (error) { return errorResult(error); }
}

export async function regenerateStudioSection(input: unknown) {
  const { user } = await intelligenceAccess("edit");
  try {
    const { projectId, revision, variant, section, style } = requestSchema.extend({
      variant: variantSchema, section: z.enum(sections), style: z.enum(designs).optional(),
    }).parse(input);
    const { brief } = await loadProject(projectId, revision);
    if (section === "design") {
      if (!style) throw new Error("Choose an email design.");
      return { ok: true as const, variant: createVariant(contentSchema.parse(variant), variant.key, style, brief.url) };
    }
    if ((section === "copy" || section === "headline" || section === "cta") &&
        variant.html !== renderDesign(variant, variant.style, brief.url)) {
      throw new Error("This variant has custom HTML. Edit the HTML directly or apply a template before regenerating its copy.");
    }
    await reserveIntelligenceAction(user.id, "ai", 20, 60 * 60_000);
    const result = await reviseSection(brief, variant, section);
    await db.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.section.regenerate",
      resource: `project:${projectId}`, metadata: { section }, result: "success" } });
    return { ok: true as const, variant: result };
  } catch (error) { return errorResult(error); }
}

export async function validateStudioVariant(input: unknown) {
  const { user } = await intelligenceAccess("edit");
  try {
    const { variant, tracking, fix, live } = z.object({
      variant: variantSchema, tracking: z.enum(["standard", "no-tracking"]),
      fix: z.boolean(), live: z.boolean(),
    }).parse(input);
    const next = fix ? { ...variant, ...safeFixes(variant) } : variant;
    const report = inspectDraft(next, tracking);
    if (live) await reserveIntelligenceAction(user.id, "link_check", 20, 60 * 60_000);
    const network = live && !report.blocking ? await checkDestinations(report.links, hosts()) : [];
    return { ok: true as const, variant: next, findings: [...report.findings, ...network],
      preview: sandboxPreview(next.html), blocking: report.blocking || network.some((result) => result.severity === "error") };
  } catch (error) { return errorResult(error); }
}

export async function startStudioPlacement(input: unknown) {
  const { user, senders } = await intelligenceAccess("edit");
  try {
    const form = requestSchema.extend({
      keys: z.array(id).min(1).max(5), sender: z.string().email(),
      tracking: z.enum(["standard", "no-tracking"]), request: z.string().uuid(),
    }).parse(input);
    const sender = senders.find((item) => item.email === form.sender);
    if (!sender) throw new Error("Choose a verified Klymb sender.");
    const { project, variants } = await loadProject(form.projectId, form.revision);
    const selected = variants.filter((variant) => form.keys.includes(variant.key));
    if (selected.length !== form.keys.length) throw new Error("Select saved versions to test.");
    for (const variant of selected) {
      const report = inspectDraft(variant, form.tracking);
      if (report.blocking) throw new Error(`Fix technical validation errors in ${variant.label}.`);
    }
    await reserveIntelligenceAction(user.id, "test", 5, 60 * 60_000);
    const brand = senderBrand(await listBrands(), sender.email)!;
    const run = await createAndSendCheck({
      name: project.name, campaignSlug: `klymb-${project.id}`, campaignId: null, fromEmail: sender.email,
      fromName: brand.fromName, replyTo: brand.replyTo, variants: selected.map((variant) => ({ ...variant, why: "" })),
      projectId: project.id, userId: user.id, trackingMode: form.tracking,
      requestKey: `studio-${user.id}-${project.id}-${form.request}`,
    });
    revalidatePath(`${path}/${project.id}`);
    return { ok: true as const, id: run.id };
  } catch (error) { return errorResult(error); }
}

export async function exportStudioCampaign(input: unknown) {
  const { user, senders } = await intelligenceAccess("edit");
  try {
    const form = requestSchema.extend({ key: id, sender: z.string().email() }).parse(input);
    const sender = senders.find((item) => item.email === form.sender);
    if (!sender) throw new Error("Choose a verified Klymb sender.");
    const { project, variants } = await loadProject(form.projectId, form.revision);
    const variant = variants.find((item) => item.key === form.key);
    if (!variant) throw new Error("Choose a saved version.");
    if (inspectDraft(variant).blocking) throw new Error("Fix technical validation errors before exporting.");
    const brand = senderBrand(await listBrands(), sender.email)!;
    const campaign = await db.$transaction(async (tx) => {
      const draft = await tx.campaign.create({ data: {
        name: `${project.name} / ${variant.label}`.slice(0, 200), slug: `klymb-${randomUUID()}`,
        fromEmail: sender.email, fromName: brand.fromName, replyTo: brand.replyTo,
        subject: variant.subject, previewText: variant.previewText, customHtml: variant.html,
        intelligencePlainText: variant.plainText, intelligenceProjectId: project.id, createdById: user.id,
      }, select: { id: true } });
      await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.campaign.export",
        resource: `campaign:${draft.id}`, metadata: { projectId: project.id, variant: variant.key, revision: form.revision },
        result: "success" } });
      return draft;
    });
    revalidatePath("/marketing/campaigns");
    return { ok: true as const, id: campaign.id };
  } catch (error) { return errorResult(error); }
}

export async function approveStudioCampaign(campaignId: string) {
  const { user, senders } = await intelligenceAccess("admin");
  try {
    const campaign = await db.campaign.findUnique({
      where: { id: id.parse(campaignId) }, include: { segment: true, template: { select: { html: true } } },
    });
    if (!campaign?.intelligenceProjectId || campaign.status !== "DRAFT" ||
        !senders.some((sender) => sender.email === campaign.fromEmail)) throw new Error("Choose a Klymb Studio draft.");
    if (!campaign.listId && !campaign.listIds.length && !campaign.segment) throw new Error("Choose an audience first.");
    const html = campaign.customHtml ?? campaign.template?.html;
    if (!html || html.length > 100_000) throw new Error("Add supported HTML in the Studio.");
    const draft = { ...campaign, html, previewText: campaign.previewText ?? "", plainText: campaign.intelligencePlainText ?? "" };
    const report = inspectDraft(draft);
    if (report.blocking) throw new Error(report.findings.find((finding) => finding.severity === "error")!.message);
    if ((await checkDestinations(report.links, hosts())).some((finding) => finding.severity === "error")) {
      throw new Error("Fix the broken links before approving this draft.");
    }
    await db.$transaction(async (tx) => {
      const updated = await tx.campaign.updateMany({
        where: { id: campaign.id, status: "DRAFT", updatedAt: campaign.updatedAt }, data: {
          intelligenceApprovalHash: approvalHash(campaign, html, campaign.segment?.rules),
          intelligenceApprovedAt: new Date(), intelligenceApprovedById: user.id,
        },
      });
      if (!updated.count) throw new Error("Draft changed. Reload and review it before approving.");
      await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.campaign.approve",
        resource: `campaign:${campaign.id}`, result: "success" } });
    });
    revalidatePath(`/marketing/campaigns/${campaign.id}/edit`);
    return { ok: true as const };
  } catch (error) { return errorResult(error); }
}

export async function optimizeStudioCheck(input: unknown) {
  const { user, senders } = await intelligenceAccess("edit");
  try {
    const { optimizationReady, queueOptimization } = await import("@/server/mail-intelligence/optimize");
    const { chooseControl } = await import("@/server/mail-intelligence/experiment");
    const form = z.object({ checkId: id, variable: z.enum(["subject", "previewText", "copy", "design"]),
      rounds: z.number().int().min(1).max(3).default(3), request: z.string().uuid() }).parse(input);
    if (!optimizationReady()) throw new Error("Configure OpenAI and QStash before starting automatic rounds.");
    const check = await db.inboxCheck.findUnique({ where: { id: form.checkId }, include: { results: true, project: true } });
    if (!check?.project || !senders.some((sender) => sender.email === check.fromEmail)) throw new Error("Choose a Klymb Studio run.");
    if (check.results.some((result) => result.placement === "PENDING")) throw new Error("Wait for the current observations.");
    const variants = variantsSchema.parse(check.variants);
    if (!chooseControl(variants.map((variant) => variant.key), check.results)) throw new Error("This test has no paired observations.");
    const requestKey = `optimize-${user.id}-${check.id}-${form.request}`;
    const existing = await db.mailIntelligenceOptimization.findUnique({ where: { requestKey } });
    if (!existing) await reserveIntelligenceAction(user.id, "optimize", 2, 60 * 60_000);
    const run = existing ?? await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${check.project!.id}))`;
      const prior = await tx.mailIntelligenceOptimization.findUnique({ where: { requestKey } });
      if (prior) return prior;
      const running = await tx.mailIntelligenceOptimization.findFirst({
        where: { projectId: check.project!.id, status: "RUNNING" }, select: { id: true },
      });
      if (running) throw new Error("Stop the current experiment or wait for it to finish.");
      const created = await tx.mailIntelligenceOptimization.create({
        data: { projectId: check.project!.id, createdById: user.id, baselineCheckId: check.id, requestKey,
          variable: form.variable, maxRounds: form.rounds },
      });
      await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.optimization.start",
        resource: `optimization:${created.id}`, metadata: { variable: form.variable, rounds: form.rounds }, result: "success" } });
      return created;
    });
    await queueOptimization(run.id, 0);
    revalidatePath(`${path}/${check.project.id}`);
    return { ok: true as const, projectId: check.project.id };
  } catch (error) { return errorResult(error); }
}

export async function stopStudioOptimization(idValue: string) {
  const { user } = await intelligenceAccess("edit");
  try {
    const run = await db.mailIntelligenceOptimization.findUnique({ where: { id: id.parse(idValue) } });
    if (!run || (run.createdById !== user.id && user.role !== "ADMIN")) throw new Error("This experiment cannot be stopped from your account.");
    await db.$transaction([
      db.mailIntelligenceOptimization.updateMany({ where: { id: run.id, status: "RUNNING" }, data: { status: "CANCELLED" } }),
      db.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.optimization.stop",
        resource: `optimization:${run.id}`, result: "success" } }),
    ]);
    revalidatePath(`${path}/${run.projectId}`);
    return { ok: true as const };
  } catch (error) { return errorResult(error); }
}

export async function startAutomaticPlacement(input: unknown) {
  const { user, senders } = await intelligenceAccess("edit");
  try {
    const form = z.object({
      subject: z.string().trim().min(1).max(200).regex(/^[^\r\n\u0000]+$/),
      previewText: z.string().trim().max(300),
      html: z.string().trim().min(1).max(100_000),
      sender: z.string().email(),
      request: z.string().uuid(),
    }).parse(input);
    const sender = senders.find((item) => item.email === form.sender);
    if (!sender) throw new Error("Choose a verified Klymb sender.");
    const { optimizationReady, queueOptimization } = await import("@/server/mail-intelligence/optimize");
    const { allowedInboxAddresses } = await import("@/server/mail-intelligence/seeds");
    if (!optimizationReady()) throw new Error("Set up OpenAI and QStash to run automatic placement tests.");

    const requestKey = `automatic-${user.id}-${form.request}`;
    const prior = await db.mailIntelligenceOptimization.findUnique({ where: { requestKey } });
    if (prior) {
      if (prior.status === "RUNNING") await queueOptimization(prior.id, 0);
      return { ok: true as const, id: prior.projectId };
    }
    const seeds = await db.inboxSeed.findMany({
      where: { disconnectedAt: null, lastError: null, email: { in: allowedInboxAddresses() } },
      select: { id: true, email: true }, orderBy: { email: "asc" }, take: 8,
    });
    const suppression = await checkSuppressionBulk(seeds.map((seed) => seed.email), "MARKETING", "klymb");
    const panel = seeds.filter((seed) => suppression.get(seed.email)?.allowed !== false).slice(0, 5);
    if (panel.length < 4) throw new Error("Connect at least four eligible, allowlisted Gmail accounts before starting an automatic test.");
    const preliminary = safeFixes({ subject: form.subject, previewText: form.previewText, html: form.html, plainText: "" });
    const report = inspectDraft(preliminary);
    if (report.blocking) throw new Error(report.findings.find((finding) => finding.severity === "error")!.message);
    if ((await checkDestinations(report.links, hosts())).some((finding) => finding.severity === "error")) {
      throw new Error("The provided draft has a destination that returned a broken-link response.");
    }
    const brief = briefSchema.parse({
      name: form.subject.slice(0, 160), audience: "Opted-in Klymb recipients",
      brief: preliminary.plainText.slice(0, 4000), url: report.links[0] ?? "https://klymb.ai", style: "premium",
    });
    const variant = variantSchema.parse({
      ...preliminary, key: "original", label: "Original", headline: form.subject.slice(0, 180),
      copy: preliminary.plainText.slice(0, 5000), cta: "Learn more", style: brief.style,
    });
    const existing = await db.mailIntelligenceProject.findUnique({ where: { intakeRequestKey: requestKey } });
    if (!existing) await reserveIntelligenceAction(user.id, "optimize", 2, 60 * 60_000);
    const project = existing ?? await db.mailIntelligenceProject.upsert({
      where: { intakeRequestKey: requestKey }, update: {},
      create: { intakeRequestKey: requestKey, name: brief.name, brief, variants: [variant], createdById: user.id },
    });
    const brand = senderBrand(await listBrands(), sender.email)!;
    const baseline = await createAndSendCheck({
      name: project.name, campaignSlug: `klymb-${project.id}`, campaignId: null, projectId: project.id,
      fromEmail: sender.email, fromName: brand.fromName, replyTo: brand.replyTo, userId: user.id,
      variants: [{ ...variant, why: "Original draft provided for the automated test." }],
      seedIds: panel.map((seed) => seed.id), requestKey: `${requestKey}-baseline`,
    });
    const run = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${requestKey}))`;
      const priorRun = await tx.mailIntelligenceOptimization.findUnique({ where: { requestKey } });
      if (priorRun) return priorRun;
      const created = await tx.mailIntelligenceOptimization.create({
        data: { projectId: project.id, baselineCheckId: baseline.id, variable: "auto", maxRounds: 3,
          createdById: user.id, requestKey },
      });
      await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.optimization.start",
        resource: `optimization:${created.id}`, metadata: { automatic: true, maxRounds: 3, panelSize: panel.length }, result: "success" } });
      return created;
    });
    await queueOptimization(run.id, 0, 15);
    revalidatePath(path);
    return { ok: true as const, id: project.id };
  } catch (error) { return errorResult(error); }
}

export async function saveAutomaticRecommendation(runId: string) {
  const { user } = await intelligenceAccess("edit");
  try {
    const idValue = id.parse(runId);
    const run = await db.mailIntelligenceOptimization.findUnique({ where: { id: idValue }, include: { project: true } });
    if (!run?.recommendedVariant) throw new Error("This experiment has no saved recommendation.");
    const key = `recommended-${run.id}`;
    const current = variantsSchema.parse(run.project.variants);
    if (!current.some((variant) => variant.key === key)) {
      if (current.length === 5) throw new Error("This project already contains five versions.");
      const variant = variantSchema.parse({ ...variantSchema.parse(run.recommendedVariant), key, label: "Recommended from test" });
      await db.$transaction(async (tx) => {
        const changed = await tx.mailIntelligenceProject.updateMany({
          where: { id: run.projectId, revision: run.project.revision },
          data: { variants: [variant, ...current], revision: { increment: 1 } },
        });
        if (!changed.count) throw new Error("The project changed. Reload and try again.");
        await tx.auditLog.create({ data: { userId: user.id, action: "mail_intelligence.optimization.adopt",
          resource: `optimization:${run.id}`, result: "success" } });
      });
    }
    revalidatePath(`${path}/${run.projectId}`);
    return { ok: true as const, projectId: run.projectId };
  } catch (error) { return errorResult(error); }
}
