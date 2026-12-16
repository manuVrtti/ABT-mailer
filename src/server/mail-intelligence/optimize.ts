import type { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { getServerEnv } from "@/lib/env";
import { briefSchema, experimentVariables, variantsSchema } from "@/lib/mail-intelligence/design";
import { permissionsForRole } from "@/server/access/permissions";
import { scopeForUser, sendableSenders } from "@/server/access/scope";
import { createAndSendCheck, queueInboxCheck, refreshPlacements } from "@/server/inbox-check/service";
import { qstashClient } from "@/server/queue/qstash";
import { chooseControl, createCandidate, summarizePlacement } from "./experiment";
import { recommendMail } from "./ai";

export function optimizationReady() {
  return !!(process.env.OPENAI_API_KEY && process.env.QSTASH_TOKEN &&
    process.env.QSTASH_CURRENT_SIGNING_KEY && process.env.QSTASH_NEXT_SIGNING_KEY);
}

export async function queueOptimization(id: string, tick: number, delay = 0, recovery = "") {
  await qstashClient().publishJSON({
    url: new URL("/api/qstash/mail-intelligence", getServerEnv().NEXT_PUBLIC_APP_URL).toString(),
    body: { id, tick, chain: recovery }, delay, retries: 3, deduplicationId: `mi_${id}_${tick}${recovery}`,
  });
}

async function authorized(user: { id: string; role: Role; isActive: boolean } | null, sender: string) {
  return !!user?.isActive && (await permissionsForRole(user.role)).has("campaigns.manage") &&
    sendableSenders(await scopeForUser(user.id, user.role)).some((s) => s.brandKey === "klymb" && s.email === sender);
}

export async function recoverOptimizations() {
  if (!optimizationReady()) return;
  const stale = await db.mailIntelligenceOptimization.findMany({
    where: { status: "RUNNING", updatedAt: { lt: new Date(Date.now() - 3 * 60_000) },
      OR: [{ workerLeaseUntil: null }, { workerLeaseUntil: { lt: new Date() } }] },
    select: { id: true }, orderBy: { updatedAt: "asc" }, take: 10,
  });
  await Promise.all(stale.map(({ id }) => queueOptimization(id, 0, 0, `_recovery_${Math.floor(Date.now() / 60_000)}`)));
}

export async function stepOptimization(id: string, tick: number, chain = "") {
  const lease = new Date(Date.now() + 180_000);
  const claimed = await db.mailIntelligenceOptimization.updateMany({
    where: { id, status: "RUNNING", OR: [{ workerLeaseUntil: null }, { workerLeaseUntil: { lt: new Date() } }] },
    data: { workerLeaseUntil: lease },
  });
  if (!claimed.count) return;
  try {
    await performOptimizationStep(id, tick, chain);
  } finally {
    await db.mailIntelligenceOptimization.updateMany({ where: { id, workerLeaseUntil: lease }, data: { workerLeaseUntil: null } });
  }
}

async function performOptimizationStep(id: string, tick: number, chain: string) {
  const run = await db.mailIntelligenceOptimization.findUnique({
    where: { id }, include: { project: { select: { brief: true } },
      checks: { select: { id: true, round: true }, orderBy: { round: "desc" }, take: 1 } },
  });
  if (!run || run.status !== "RUNNING") return;
  const stop = (status: string, error?: string, recommendedVariant?: import("@/lib/mail-intelligence/design").MailVariant) => db.mailIntelligenceOptimization.updateMany({
    where: { id, status: "RUNNING", nextRound: run.nextRound }, data: { status, error, recommendedVariant },
  });
  const priorId = run.checks[0]?.id ?? run.baselineCheckId;
  const prior = await db.inboxCheck.findUnique({ where: { id: priorId }, include: { results: true } });
  if (!prior || prior.projectId !== run.projectId) {
    await stop("STOPPED", "The baseline check is unavailable.");
    return;
  }
  const user = await db.user.findUnique({ where: { id: run.createdById }, select: { id: true, role: true, isActive: true } });
  if (!(await authorized(user, prior.fromEmail))) {
    await stop("STOPPED", "The requester's sender access changed.");
    return;
  }
  if (tick >= 100 || Date.now() - run.createdAt.getTime() > 2 * 60 * 60_000) {
    await stop("STOPPED", "The experiment reached its time limit.");
    return;
  }
  if (prior.results.some((row) => row.placement === "PENDING")) {
    await queueInboxCheck(prior.id);
    await refreshPlacements(prior.id);
    await queueOptimization(id, tick + 1, 35, chain);
    return;
  }
  const variants = variantsSchema.parse(prior.variants);
  const keys = variants.map((variant) => variant.key);
  const automatic = run.variable === "auto";
  const variables = ["subject", "previewText", "copy"] as const;
  const variable = automatic ? variables[(run.nextRound - 1) % variables.length]
    : experimentVariables.find((item) => item === run.variable);
  const key = chooseControl(keys, prior.results);
  if (!variable || !key) {
    await stop("STOPPED", "The test panel had no comparable Gmail observations.");
    return;
  }
  const evidence = summarizePlacement(keys, prior.results);
  const control = variants.find((variant) => variant.key === key)!;
  const paired = evidence.variants.find((item) => item.key === key)!;
  if (automatic && evidence.pairedCount < 4) {
    await stop("STOPPED", "Fewer than four Gmail accounts produced comparable observations.", control);
    return;
  }
  await db.mailIntelligenceOptimization.updateMany({
    where: { id, status: "RUNNING", nextRound: run.nextRound }, data: { recommendedVariant: control },
  });
  const complete = run.nextRound > run.maxRounds || (automatic && paired.primary === evidence.panelSize);
  const feedback = prior.aiSummary ?? await recommendMail(evidence, variable);
  if (!prior.aiSummary) {
    await db.inboxCheck.update({ where: { id: prior.id }, data: { aiSummary: feedback } });
  }
  if (complete) {
    await stop("COMPLETED", undefined, control);
    return;
  }
  let revision;
  try {
    revision = await createCandidate(briefSchema.parse(run.project.brief), control, variable, feedback);
  } catch {
    if (automatic && run.nextRound < run.maxRounds) {
      const skipped = await db.mailIntelligenceOptimization.updateMany({
        where: { id, status: "RUNNING", nextRound: run.nextRound }, data: { nextRound: { increment: 1 } },
      });
      if (skipped.count) await queueOptimization(id, tick + 1, 5, chain);
      return;
    }
    await stop("STOPPED", "A validated single-variable candidate could not be generated.", control);
    return;
  }
  await createAndSendCheck({
    name: `${prior.name.replace(/ \/ round \d+$/, "")} / round ${run.nextRound}`,
    campaignId: null, campaignSlug: `klymb-${run.projectId}`,
    fromEmail: prior.fromEmail, fromName: prior.fromName, replyTo: prior.replyTo,
    variants: [{ ...revision.baseline, why: "Control from the previous round." },
      { ...revision.candidate, why: `Changed ${variable}.` }],
    userId: run.createdById, projectId: run.projectId, requestKey: `optimization-${id}-${run.nextRound}`,
    trackingMode: prior.trackingMode === "no-tracking" ? "no-tracking" : "standard",
    seedIds: [...new Set(prior.results.map((row) => row.seedId))],
    optimization: { id, round: run.nextRound, nextRound: run.nextRound + 1 },
  });
  await queueOptimization(id, tick + 1, 35, chain);
}
