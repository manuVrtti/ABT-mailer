import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { InboxPlacement } from "@prisma/client";

/**
 * Google OAuth + Gmail API for the test inboxes. Read-only scope: the checker
 * only lists messages and reads their labels and one header.
 *
 * Needs GOOGLE_INBOX_CLIENT_ID and GOOGLE_INBOX_CLIENT_SECRET from a Google
 * Cloud OAuth client (Web application) with the Gmail API enabled, and
 * {NEXT_PUBLIC_APP_URL}/api/inbox-check/google/callback as a redirect URI.
 */

const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"];
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

export function googleConfigured(): boolean {
  return !!process.env.GOOGLE_INBOX_CLIENT_ID && !!process.env.GOOGLE_INBOX_CLIENT_SECRET;
}

function redirectUri(): string {
  return `${(process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "")}/api/inbox-check/google/callback`;
}

function stateKey(): Uint8Array {
  return new TextEncoder().encode(`inbox-check-state:${process.env.NEXTAUTH_SECRET ?? ""}`);
}

/** Where to send the person to connect a test inbox. The state is signed and expires in 10 minutes. */
export async function authUrl(userId: string, verifier: string): Promise<string> {
  const state = await new SignJWT({ uid: userId, browser: challenge(verifier) })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("10m")
    .sign(stateKey());
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_INBOX_CLIENT_ID ?? "",
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    // consent: Google only returns a refresh token on consent.
    prompt: "consent select_account",
    include_granted_scopes: "false",
    state,
    code_challenge: challenge(verifier),
    code_challenge_method: "S256",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

function challenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export async function verifyState(state: string, userId: string, verifier: string): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(state, stateKey());
    return !!verifier && payload.uid === userId && payload.browser === challenge(verifier);
  } catch {
    return false;
  }
}

type TokenResponse = { access_token?: string; refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_INBOX_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_INBOX_CLIENT_SECRET ?? "",
      ...body,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) throw new Error(json.error_description || json.error || `Google token error ${res.status}`);
  return json;
}

/** Code → { email, refreshToken }. Fails if the person didn't tick Gmail access. */
export async function exchangeCode(code: string, verifier: string): Promise<{ email: string; refreshToken: string }> {
  const tok = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri(), code_verifier: verifier });
  if (!tok.scope?.split(" ").includes("https://www.googleapis.com/auth/gmail.readonly")) throw new Error("Gmail read access wasn't granted. Tick the Gmail box on Google's screen.");
  if (!tok.refresh_token) throw new Error("Google didn't return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.");
  const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tok.access_token}` },
    signal: AbortSignal.timeout(15_000),
  });
  const info = (await res.json().catch(() => ({}))) as { email?: string; email_verified?: boolean };
  if (!res.ok || !info.email || info.email_verified !== true) throw new Error("Couldn't read the Google account's email address.");
  return { email: info.email.toLowerCase(), refreshToken: tok.refresh_token };
}

export async function accessToken(refreshToken: string): Promise<string> {
  const tok = await tokenRequest({ refresh_token: refreshToken, grant_type: "refresh_token" });
  if (!tok.access_token) throw new Error("Google returned no access token");
  return tok.access_token;
}

async function gmail<T>(token: string, path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(`${GMAIL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Gmail API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

export type ReceivedMessage = { labels: string[]; raw: string | null };

export async function recentFromSender(
  token: string, fromEmail: string, since: Date, markers: Set<string>, signal: AbortSignal,
): Promise<Map<string, ReceivedMessage>> {
  const q = encodeURIComponent(`from:${fromEmail} after:${Math.floor(since.getTime() / 1000) - 120}`);
  const list = await gmail<{ messages?: { id: string }[] }>(token, `/messages?q=${q}&includeSpamTrash=true&maxResults=50`, signal);
  const out = new Map<string, ReceivedMessage>();
  const messages = list.messages ?? [];
  for (let i = 0; i < messages.length && out.size < markers.size; i += 5) {
    await Promise.all(messages.slice(i, i + 5).map(async (m) => {
      const id = encodeURIComponent(m.id);
      const msg = await gmail<{ labelIds?: string[]; payload?: { headers?: { name: string; value: string }[] } }>(
        token, `/messages/${id}?format=metadata&metadataHeaders=X-Inbox-Check`, signal,
      );
      const marker = msg.payload?.headers?.find((h) => h.name.toLowerCase() === "x-inbox-check")?.value.trim();
      if (!marker || !markers.has(marker) || out.has(marker)) return;
      const source = await gmail<{ raw?: string; labelIds?: string[] }>(token, `/messages/${id}?format=raw`, signal)
        .catch(() => null);
      out.set(marker, { labels: source?.labelIds ?? msg.labelIds ?? [], raw: source?.raw ?? null });
    }));
  }
  return out;
}

export function placementFromLabels(labels: string[]): InboxPlacement {
  if (labels.includes("SPAM")) return "SPAM";
  if (!labels.includes("INBOX") || labels.includes("TRASH")) return "INCONCLUSIVE";
  if (labels.includes("CATEGORY_PROMOTIONS")) return "PROMOTIONS";
  if (labels.includes("CATEGORY_SOCIAL")) return "SOCIAL";
  if (labels.includes("CATEGORY_UPDATES")) return "UPDATES";
  if (labels.includes("CATEGORY_FORUMS")) return "FORUMS";
  return labels.includes("CATEGORY_PERSONAL") ? "PRIMARY" : "INCONCLUSIVE";
}

export async function revokeInboxToken(token: string): Promise<void> {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST", body: new URLSearchParams({ token }), signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error("Google could not confirm token revocation.");
}
