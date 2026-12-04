import { z } from "zod";
import { normalizeEmail } from "@/lib/utils";

const emailSchema = z.string().email();

/**
 * Split pasted text (commas, spaces, semicolons, new lines) into unique,
 * lowercased emails. Anything that isn't a valid address goes to `invalid`.
 * Accepts "Name <a@b.com>" and strips the angle brackets.
 */
export function parseEmailList(raw: string): { valid: string[]; invalid: string[] } {
  const valid = new Set<string>();
  const invalid = new Set<string>();
  for (const token of raw.split(/[\s,;]+/)) {
    const cleaned = token.replace(/^[<("']+|[>)"']+$/g, "").trim();
    if (!cleaned) continue;
    const email = normalizeEmail(cleaned);
    if (emailSchema.safeParse(email).success) valid.add(email);
    else if (cleaned.includes("@")) invalid.add(cleaned);
  }
  return { valid: [...valid], invalid: [...invalid] };
}

/** Best guess at a first name from the mailbox part: "asha.verma@x" → "Asha". */
export function guessFirstName(email: string): string {
  const local = email.split("@")[0] ?? "";
  const first = local.split(/[._\-+0-9]+/).find(Boolean) ?? "";
  return first ? first[0]!.toUpperCase() + first.slice(1).toLowerCase() : "";
}
