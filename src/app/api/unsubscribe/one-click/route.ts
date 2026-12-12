import { NextResponse } from "next/server";
import { EmailCategory, SuppressionReason } from "@prisma/client";
import { db } from "@/lib/db";
import { LEGACY_BRAND_KEY } from "@/server/brands";
import { addSuppression } from "@/server/email/suppression";
import { verifyUnsubscribeToken } from "@/server/unsubscribe/token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** RFC 8058 receiver-initiated unsubscribe. The signed token is the authority. */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("t") ?? "";
  const claims = verifyUnsubscribeToken(token);
  if (!claims || claims.category !== EmailCategory.MARKETING) {
    return NextResponse.json({ error: "invalid_token" }, { status: 400 });
  }

  const body = await req.text();
  const form = new URLSearchParams(body);
  if (form.get("List-Unsubscribe") !== "One-Click") {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const email = claims.email.toLowerCase();
  const brandKey = claims.brandKey ?? LEGACY_BRAND_KEY;
  const existing = await db.suppression.findUnique({
    where: {
      email_category_brandKey: {
        email,
        category: EmailCategory.MARKETING,
        brandKey,
      },
    },
    select: { id: true },
  });

  await addSuppression(
    email,
    EmailCategory.MARKETING,
    SuppressionReason.UNSUBSCRIBE,
    "provider one-click unsubscribe",
    brandKey,
  );

  // Providers may retry the POST. Count and audit the first effective request,
  // while every retry remains a successful idempotent unsubscribe.
  if (!existing) {
    if (claims.campaignId) {
      await db.campaign
        .update({
          where: { id: claims.campaignId },
          data: { unsubscribedCount: { increment: 1 } },
        })
        .catch(() => {});
    }
    await db.auditLog.create({
      data: {
        action: "unsubscribe.one_click",
        resource: `email:${email}`,
        metadata: { brandKey, campaignId: claims.campaignId ?? null },
        result: "success",
      },
    });
  }

  return new Response(null, { status: 204 });
}
