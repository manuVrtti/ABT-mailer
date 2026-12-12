import { describe, expect, it } from "vitest";
import { parseCampaignSeedInboxes } from "@/lib/campaign-seed-inboxes";

describe("parseCampaignSeedInboxes", () => {
  it("accepts five unique inboxes separated like a pasted spreadsheet column", () => {
    const result = parseCampaignSeedInboxes(
      "one@gmail.com\ntwo@outlook.com\nthree@yahoo.com\nfour@icloud.com\nfive@company.example",
    );
    expect(result).toEqual({
      ok: true,
      emails: [
        "one@gmail.com",
        "two@outlook.com",
        "three@yahoo.com",
        "four@icloud.com",
        "five@company.example",
      ],
    });
  });

  it("normalizes and deduplicates before enforcing the minimum", () => {
    const result = parseCampaignSeedInboxes(
      "A@EXAMPLE.COM, a@example.com; b@example.com c@example.com d@example.com",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("at least 5 different");
  });

  it("reports invalid addresses", () => {
    const result = parseCampaignSeedInboxes(
      "one@gmail.com two@outlook.com not-an-email four@icloud.com five@example.com",
    );
    expect(result).toEqual({ ok: false, error: "Invalid email address: not-an-email" });
  });
});
