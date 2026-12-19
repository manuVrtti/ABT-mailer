/**
 * One-off retention cleanup, the same as the nightly QStash job. Run with:
 *
 *   DATABASE_URL="<neon direct url>" npx tsx scripts/prune-old-mail.ts
 *
 * Optional: MAIL_RETENTION_DAYS (default 7). Loops until everything older
 * than the cutoff is gone. See docs/ops/data-retention.md.
 */
import { pruneOldMail } from "../src/server/maintenance/prune";
import { db } from "../src/lib/db";

async function main() {
  for (;;) {
    const r = await pruneOldMail({ budgetMs: 10 * 60_000 });
    console.log(r);
    if (r.finished) break;
  }
  console.log(
    "Done. Run VACUUM FULL on email_events, email_jobs, email_logs, campaign_recipients to shrink storage.",
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
