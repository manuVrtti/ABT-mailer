import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { intelligenceAccess } from "@/server/mail-intelligence/access";
import { inboxAllowed } from "@/server/mail-intelligence/seeds";
import { exchangeCode, revokeInboxToken, verifyState } from "@/server/inbox-check/google";
import { encryptToken } from "@/server/inbox-check/crypto";

export const dynamic = "force-dynamic";

function back(req: NextRequest, params: Record<string, string>) {
  const url = new URL("/marketing/inbox-check", process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = NextResponse.redirect(url);
  res.cookies.set("mi-oauth", "", { path: "/api/inbox-check/google", maxAge: 0 });
  return res;
}

export async function GET(req: NextRequest) {
  const { user } = await intelligenceAccess("admin");
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state") ?? "";
  const verifier = req.cookies.get("mi-oauth")?.value ?? "";
  if (req.nextUrl.searchParams.has("error")) return back(req, { error: "Google sign-in was cancelled." });
  if (!code || !(await verifyState(state, user.id, verifier))) return back(req, { error: "Start a new Google sign-in." });
  try {
    const { email, refreshToken } = await exchangeCode(code, verifier);
    if (!inboxAllowed(email)) {
      await revokeInboxToken(refreshToken).catch(() => {});
      return back(req, { error: "Choose an allowlisted test account." });
    }
    const token = encryptToken(refreshToken);
    await db.$transaction([
      db.inboxSeed.upsert({
        where: { email },
        create: { email, refreshToken: token, connectedById: user.id },
        update: { refreshToken: token, connectedById: user.id, lastError: null, disconnectedAt: null },
      }),
      db.auditLog.create({ data: { userId: user.id, action: "inbox_check.seed.connect", resource: `inbox_seed:${email}`, result: "success" } }),
    ]);
    return back(req, { connected: email });
  } catch {
    return back(req, { error: "Gmail could not be connected. Check the OAuth configuration and granted scope." });
  }
}
