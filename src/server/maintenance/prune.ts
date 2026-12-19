import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";

/**
 * Retention: keep full per-mail detail (email jobs, their logs and SES
 * events, campaign recipient rows) for RETENTION days, then drop it.
 *
 * What stays forever: campaigns and their counters (sent / delivered /
 * opened / clicked / bounced / complained / unsubscribed live on the
 * campaigns row), contacts, lists, templates, brands, users, suppressions,
 * unsubscribe tokens, audit logs.
 *
 * Only finished mail is removed: a job must be in a final status, and a
 * campaign job only once its campaign is COMPLETED / CANCELLED / FAILED.
 * A job and its events go together, so the webhook's first-open / first-click
 * dedupe (counts events per job) never sees a kept job with missing events.
 *
 * Deletes run in small batches so a nearly full database can still make
 * progress, and stop at a time budget; the next run carries on.
 */

const FINAL_JOB = ["SENT", "DELIVERED", "BOUNCED", "COMPLAINED", "FAILED", "SKIPPED"];
const FINISHED_CAMPAIGN = ["COMPLETED", "CANCELLED", "FAILED"];
const FINISHED_IMPORT = ["COMPLETED", "FAILED", "CANCELLED"];

export function retentionDays(): number {
  const n = Number(process.env.MAIL_RETENTION_DAYS);
  return Number.isInteger(n) && n >= 1 ? n : 7;
}

export type PruneResult = {
  retentionDays: number;
  cutoff: string;
  events: number;
  jobs: number;
  recipients: number;
  importErrors: number;
  finished: boolean;
};

type Opts = { days?: number; batch?: number; budgetMs?: number; now?: Date };

export async function pruneOldMail(opts: Opts = {}): Promise<PruneResult> {
  const days = opts.days ?? retentionDays();
  const batch = opts.batch ?? 5000;
  const deadline = Date.now() + (opts.budgetMs ?? 240_000);
  const cutoff = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000);

  const finalJob = Prisma.join(FINAL_JOB);
  const finishedCampaign = Prisma.join(FINISHED_CAMPAIGN);
  const finishedImport = Prisma.join(FINISHED_IMPORT);

  // A job that may go: old, final, and not part of a campaign still running.
  const prunableJob = Prisma.sql`
    j.created_at < ${cutoff}
    AND j.status::text IN (${finalJob})
    AND (j.campaign_id IS NULL OR EXISTS (
      SELECT 1 FROM campaigns c WHERE c.id = j.campaign_id AND c.status::text IN (${finishedCampaign})))`;

  const steps: Array<[keyof Omit<PruneResult, "retentionDays" | "cutoff" | "finished">, Prisma.Sql]> = [
    [
      "events",
      Prisma.sql`DELETE FROM email_events WHERE id IN (
        SELECT e.id FROM email_events e LEFT JOIN email_jobs j ON j.id = e.job_id
        WHERE e.created_at < ${cutoff} AND (e.job_id IS NULL OR (${prunableJob}))
        LIMIT ${batch})`,
    ],
    [
      "jobs",
      // email_logs cascade; campaign_recipients.email_job_id is SET NULL.
      Prisma.sql`DELETE FROM email_jobs WHERE id IN (
        SELECT j.id FROM email_jobs j WHERE ${prunableJob} LIMIT ${batch})`,
    ],
    [
      "recipients",
      Prisma.sql`DELETE FROM campaign_recipients WHERE id IN (
        SELECT r.id FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
        WHERE c.status::text IN (${finishedCampaign})
          AND COALESCE(c.completed_at, c.cancelled_at, c.updated_at) < ${cutoff}
        LIMIT ${batch})`,
    ],
    [
      "importErrors",
      Prisma.sql`DELETE FROM import_row_errors WHERE id IN (
        SELECT x.id FROM import_row_errors x JOIN import_jobs i ON i.id = x.import_job_id
        WHERE i.status::text IN (${finishedImport}) AND i.created_at < ${cutoff}
        LIMIT ${batch})`,
    ],
  ];

  const result: PruneResult = {
    retentionDays: days,
    cutoff: cutoff.toISOString(),
    events: 0,
    jobs: 0,
    recipients: 0,
    importErrors: 0,
    finished: true,
  };

  for (const [key, sql] of steps) {
    for (;;) {
      if (Date.now() > deadline) {
        result.finished = false;
        logger.info(result, "maintenance.prune.budget_reached");
        return result;
      }
      const n = await db.$executeRaw(sql);
      result[key] += n;
      if (n < batch) break;
    }
  }

  logger.info(result, "maintenance.prune.done");
  return result;
}
