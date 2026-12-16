import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { intelligenceAccess, reserveIntelligenceAction } from "@/server/mail-intelligence/access";
import { allowedInboxAddresses } from "@/server/mail-intelligence/seeds";
import { authUrl, googleConfigured } from "@/server/inbox-check/google";

export const dynamic = "force-dynamic";

export async function GET() {
  const { user } = await intelligenceAccess("admin");
  if (!googleConfigured() || !allowedInboxAddresses().length || !process.env.MAIL_INTELLIGENCE_TOKEN_KEY) {
    return NextResponse.json({ error: "Set up OAuth, the encryption key and the test inbox allowlist first." }, { status: 503 });
  }
  try {
    await reserveIntelligenceAction(user.id, "oauth", 10, 60 * 60_000);
  } catch {
    return NextResponse.json({ error: "Try again later." }, { status: 429 });
  }
  const verifier = randomBytes(32).toString("base64url");
  const response = NextResponse.redirect(await authUrl(user.id, verifier));
  response.cookies.set("mi-oauth", verifier, {
    httpOnly: true, secure: process.env.NEXT_PUBLIC_APP_URL?.startsWith("https:"),
    sameSite: "lax", path: "/api/inbox-check/google", maxAge: 600,
  });
  return response;
}
