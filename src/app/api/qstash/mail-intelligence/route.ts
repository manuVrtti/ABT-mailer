import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { stepOptimization } from "@/server/mail-intelligence/optimize";
import { verifyQStashSignature } from "@/server/queue/verify";

export const runtime = "nodejs";
export const maxDuration = 180;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const raw = await req.text();
  if (!(await verifyQStashSignature(req, raw))) return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "bad_body" }, { status: 400 }); }
  const parsed = z.object({ id: z.string().min(1).max(100), tick: z.number().int().min(0).max(100), chain: z.string().regex(/^(?:_recovery_[0-9]+)?$/).optional() })
    .safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "bad_body" }, { status: 400 });
  try {
    await stepOptimization(parsed.data.id, parsed.data.tick, parsed.data.chain);
    return NextResponse.json({ ok: true });
  } catch (error) {
    logger.warn({ id: parsed.data.id, type: error instanceof Error ? error.name : typeof error }, "mail_intelligence.optimization.retry");
    return NextResponse.json({ error: "round_retry" }, { status: 503 });
  }
}
