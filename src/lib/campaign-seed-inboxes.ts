import { normalizeEmail } from "@/lib/utils";

export const MIN_CAMPAIGN_SEED_INBOXES = 5;
export const MAX_CAMPAIGN_SEED_INBOXES = 20;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SeedInboxParseResult =
  | { ok: true; emails: string[] }
  | { ok: false; error: string };

/**
 * Parse the campaign seed-list field. Newlines, commas, semicolons and spaces
 * are accepted so a column copied from a spreadsheet works as-is.
 */
export function parseCampaignSeedInboxes(raw: string): SeedInboxParseResult {
  const values = raw
    .split(/[\s,;]+/)
    .map(normalizeEmail)
    .filter(Boolean);
  const emails = [...new Set(values)];

  const invalid = emails.filter((email) => !EMAIL_RE.test(email) || email.length > 254);
  if (invalid.length > 0) {
    return { ok: false, error: `Invalid email address${invalid.length === 1 ? "" : "es"}: ${invalid.join(", ")}` };
  }
  if (emails.length < MIN_CAMPAIGN_SEED_INBOXES) {
    return {
      ok: false,
      error: `Enter at least ${MIN_CAMPAIGN_SEED_INBOXES} different seed inboxes (duplicates count once).`,
    };
  }
  if (emails.length > MAX_CAMPAIGN_SEED_INBOXES) {
    return { ok: false, error: `Use no more than ${MAX_CAMPAIGN_SEED_INBOXES} seed inboxes at a time.` };
  }
  return { ok: true, emails };
}
