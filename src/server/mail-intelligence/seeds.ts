import { z } from "zod";

export const INBOX_CHECK_EVENT = "mail_intelligence.seed";

const email = z.string().email();
export function allowedInboxAddresses(raw = process.env.MAIL_INTELLIGENCE_TEST_RECIPIENTS ?? ""): string[] {
  return [...new Set(raw.split(/[\s,;]+/).map((value) => value.toLowerCase().trim())
    .filter((value) => email.safeParse(value).success))].slice(0, 8);
}

export function inboxAllowed(address: string): boolean {
  return allowedInboxAddresses().includes(address.toLowerCase());
}
