import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Seed refresh tokens are stored encrypted (AES-256-GCM). The key is derived
 * from NEXTAUTH_SECRET, so no extra secret has to be set; rotating that secret
 * means reconnecting the test inboxes.
 */
function key(version: string): Buffer {
  if (version === "v2") {
    const configured = Buffer.from(process.env.MAIL_INTELLIGENCE_TOKEN_KEY ?? "", "base64url");
    if (configured.length !== 32) throw new Error("Configure the Gmail token encryption key.");
    return configured;
  }
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET is not set");
  return createHash("sha256").update(`inbox-check:v1:${secret}`).digest();
}

export function encryptToken(plain: string): string {
  const version = process.env.MAIL_INTELLIGENCE_TOKEN_KEY ? "v2" : "v1";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(version), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [version, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptToken(stored: string): string {
  const [v, iv, tag, data] = stored.split(".");
  if ((v !== "v1" && v !== "v2") || !iv || !tag || !data) throw new Error("unreadable token");
  const decipher = createDecipheriv("aes-256-gcm", key(v), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
