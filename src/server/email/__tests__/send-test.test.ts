import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EmailService } from "@/server/email/service";
import {
  __resetEmailProviderForTests,
  mockProvider,
} from "@/server/email/provider-factory";

beforeAll(() => {
  process.env.EMAIL_PROVIDER = "mock";
  process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost:3000";
  process.env.NEXTAUTH_URL ??= "http://localhost:3000";
  process.env.NEXTAUTH_SECRET ??= "0123456789abcdef0123456789abcdef";
  process.env.DATABASE_URL ??= "postgresql://user:pass@localhost:5432/abt_mailer";
  process.env.SES_FROM_EMAIL ??= "team@klymb.ai";
  process.env.SES_FROM_NAME ??= "Klymb";
  process.env.SNS_WEBHOOK_SECRET ??= "sns-secret-1234";
  process.env.TRANSACTIONAL_API_HMAC_SECRET ??= "hmac-secret-1234";
  process.env.UNSUBSCRIBE_TOKEN_SECRET ??= "unsub-secret-1234";
});

beforeEach(() => __resetEmailProviderForTests());

describe("EmailService.sendTest", () => {
  it("sends a production-shaped placement test through the local mock provider", async () => {
    const oneClickUrl = "https://mailer.example/api/unsubscribe/one-click?t=signed";
    const result = await EmailService.sendTest({
      to: "seed@example.com",
      subject: "An update from Team Klymb",
      subjectPrefix: "",
      html: "<p>Hackathon registrations are open.</p>",
      text: "Hackathon registrations are open.",
      fromEmail: "team@klymb.ai",
      fromName: "Klymb",
      replyTo: "team@klymb.ai",
      headers: {
        "List-Unsubscribe": `<${oneClickUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      tags: { kind: "seed", campaignId: "campaign-1" },
    });

    expect(result.providerMessageId).toMatch(/^mock-/);
    expect(mockProvider.sent).toHaveLength(1);
    expect(mockProvider.sent[0]).toMatchObject({
      to: "seed@example.com",
      subject: "An update from Team Klymb",
      html: "<p>Hackathon registrations are open.</p>",
      text: "Hackathon registrations are open.",
      from: { email: "team@klymb.ai", name: "Klymb" },
      replyTo: "team@klymb.ai",
      headers: {
        "List-Unsubscribe": `<${oneClickUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      tags: { kind: "seed", campaignId: "campaign-1" },
    });
  });
});
