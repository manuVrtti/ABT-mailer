import { NextResponse } from "next/server";
import { verifyQStashSignature } from "@/server/queue/verify";
import { pruneOldMail } from "@/server/maintenance/prune";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * QStash-scheduled retention cleanup. Add a daily QStash schedule:
 *
 *   POST {NEXT_PUBLIC_APP_URL}/api/qstash/maintenance/prune
 *
 * Drops per-mail detail older than MAIL_RETENTION_DAYS (default 7); campaign
 * summary counters stay. See docs/ops/data-retention.md.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const ok = await verifyQStashSignature(req, raw);
  if (!ok) return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await pruneOldMail()) });
  } catch (err) {
    logger.error({ err }, "maintenance.prune_endpoint_failed");
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
