import { afterEach, describe, expect, it, vi } from "vitest";
import { createVariant, designs, type Brief } from "@/lib/mail-intelligence/design";
import { respondJson } from "@/server/inbox-check/openai";
import { decryptToken, encryptToken } from "@/server/inbox-check/crypto";
import { inspectDraft, safeFixes, sandboxPreview } from "../validate";
import { approvalHash, hasIntelligenceApproval } from "../approval";
import { checkDestinations } from "../links";
import { inspectReceived } from "../evidence";
import { chooseControl, createCandidate, summarizePlacement } from "../experiment";
import { allowedInboxAddresses } from "../seeds";

const brief: Brief = {
  name: "System Design session", audience: "Klymb learners", style: "premium",
  brief: "Invite learners to explore system design with a live session.", url: "https://klymb.ai/system-design?source=studio",
};
const variant = createVariant({
  label: "Original", subject: "System Design at Klymb", previewText: "See what the live session covers",
  headline: "Design scalable systems", copy: 'Hi {{first_name | default: "there"}},\n\nExplore how teams think about reliability.',
  cta: "Explore the session",
}, "original", brief.style, brief.url);
afterEach(() => vi.unstubAllEnvs());

describe("generation and validation", () => {
  it.each(designs)("renders valid, responsive %s HTML and its matching plain text", (design) => {
    const version = createVariant(variant, "v1", design, brief.url);
    expect(version.html).toContain("max-width:600px");
    expect(version.html).toContain('<table role="presentation"');
    expect(version.plainText).toContain(brief.url);
    expect(inspectDraft(version).blocking).toBe(false);
  });

  it("detects unsafe HTML, malformed links, preheaders, unresolved variables and mismatched MIME alternatives", () => {
    const bad = { ...variant, html: '<span class="preheader">Hello</span><div><a href="#">Broken</a><a href="https://fake.test/unsubscribe">Unsubscribe</a><img src="java&#x73;cript:alert(1)" onload="alert(1)"><script>alert(1)</script>{{not_a_contact_field}}',
      plainText: "Completely different <b>format</b>" };
    const report = inspectDraft(bad);
    expect(report.blocking).toBe(true);
    expect(report.findings.map(({ code }) => code)).toEqual(expect.arrayContaining([
      "invalid-html", "unsafe-html", "unsafe-url", "link", "preheader", "unsubscribe", "personalization", "plain-text",
    ]));
    expect(sandboxPreview(bad.html)).not.toContain("<script>");
    expect(sandboxPreview(bad.html)).toContain("default-src 'none'");
  });

  it("keeps custom hidden text and safely removes the exact duplicate preheader", () => {
    const html = `<div style="display:none">${variant.previewText}</div>${variant.html}`;
    const fixed = safeFixes({ ...variant, html });
    expect(fixed.html).toBe(variant.html);
    expect(inspectDraft(fixed).blocking).toBe(false);
    const custom = safeFixes({ ...variant, html: '<div style="display:none">Other copy</div>' + variant.html });
    expect(custom.html).toContain("Other copy");
  });

  it("probes only approved HTTPS hosts and flags definite missing links", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }));
    const output = await checkDestinations([
      "https://klymb.ai/old", "https://another.test/", "https://klymb.ai/unsubscribe", "https://klymb.ai:8443/path",
    ], ["klymb.ai"], fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ method: "HEAD", redirect: "manual" }));
    expect(output.find((row) => row.code === "link-broken")?.severity).toBe("error");
  });

  it("uses the configured model and strict Responses API output with storage disabled", async () => {
    vi.stubEnv("OPENAI_API_KEY", "unit-test-key");
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: '{"value":"Sample"}' }] }] })));
    vi.stubGlobal("fetch", fetcher);
    try {
      expect(await respondJson({ instructions: "Write", text: "Sample", schemaName: "sample",
        schema: { type: "object" }, model: "test-model" })).toEqual({ value: "Sample" });
      const [, request] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(request.body as string)).toMatchObject({
        model: "test-model", store: false, text: { format: { type: "json_schema", strict: true } },
      });
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("received evidence and experiments", () => {
  it("reads multipart MIME and Gmail authentication with no-tracking mismatch evidence", async () => {
    const raw = [
      "Authentication-Results: mx.google.com;", " spf=pass smtp.mailfrom=example.com;",
      " dkim=pass header.i=@klymb.ai; dkim=fail header.i=@invalid.example;",
      " dmarc=pass header.from=klymb.ai", "Authentication-Results: somebody.example; spf=fail",
      "From: Klymb <hello@klymb.ai>", "To: seed@example.com", "Subject: Test",
      "List-Unsubscribe: <https://example.com/api/unsubscribe/one-click?t=fixture>",
      "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
      "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="test"', "",
      "--test", "Content-Type: text/plain; charset=utf-8", "", "Read the news.",
      "--test", "Content-Type: text/html; charset=utf-8", "",
      '<a href="https://ses.example.com/CL0/https:%2F%2Fklymb.ai">Read</a><img src="https://ses.example.com/I0/id" width="1" height="1">',
      "--test--", "",
    ].join("\r\n");
    const evidence = await inspectReceived(Buffer.from(raw).toString("base64url"), variant.html, "no-tracking");
    expect(evidence.auth).toEqual({ spf: ["pass"], dkim: ["pass", "fail"], dmarc: ["pass"] });
    expect(evidence.mime).toEqual({ html: true, text: true, listUnsubscribe: true, oneClick: true });
    expect(evidence.tracking).toMatchObject({ pixelHosts: ["ses.example.com"], rewrittenHosts: ["ses.example.com"], mismatch: true });
  });

  it("ranks observations only on the same inboxes and returns no ranking without evidence", () => {
    const rows = [
      { variantKey: "a", seedId: "1", placement: "PRIMARY" },
      { variantKey: "b", seedId: "1", placement: "UPDATES" },
      { variantKey: "a", seedId: "2", placement: "INCONCLUSIVE" },
      { variantKey: "b", seedId: "2", placement: "PRIMARY" },
    ];
    expect(summarizePlacement(["a", "b"], rows)).toMatchObject({ pairedCount: 1, panelSize: 2 });
    expect(chooseControl(["a", "b"], rows)).toBe("a");
    expect(chooseControl(["a", "b"], rows.slice(2))).toBeNull();
  });

  it("holds all content constant for a design-only change", async () => {
    const output = await createCandidate(brief, variant, "design", "Try a different layout.");
    const { html, key, label, style, ...copy } = output.candidate;
    expect(html).not.toBe(variant.html);
    expect(style).not.toBe(variant.style);
    expect(copy).toMatchObject({ subject: variant.subject, previewText: variant.previewText,
      copy: variant.copy, plainText: variant.plainText, cta: variant.cta });
    expect(key).toBe("candidate");
    expect(label).toBe("Candidate");
  });

  it("limits and normalizes approved mailbox addresses and encrypts Gmail tokens", () => {
    vi.stubEnv("MAIL_INTELLIGENCE_TOKEN_KEY", Buffer.alloc(32, 3).toString("base64url"));
    expect(allowedInboxAddresses(" SEED@example.com,other@example.com; seed@example.com invalid")).toEqual(["seed@example.com", "other@example.com"]);
    const token = encryptToken("fixture-refresh-token");
    expect(token.startsWith("v2.")).toBe(true);
    expect(token).not.toContain("fixture-refresh-token");
    expect(decryptToken(token)).toBe("fixture-refresh-token");
  });

  it("requires approval to match the current content, sender, and audience rules", () => {
    const draft = {
      id: "c", intelligenceProjectId: "p", intelligenceApprovedById: "admin", intelligenceApprovedAt: new Date(),
      intelligenceApprovalHash: null as string | null, intelligencePlainText: variant.plainText,
      subject: variant.subject, previewText: variant.previewText, slug: "c", fromEmail: "hello@klymb.ai",
      fromName: "Klymb", replyTo: null, listId: null, listIds: [], segmentId: "s", templateId: null, customHtml: variant.html,
    };
    const rules = { audience: "selected segment" };
    expect(hasIntelligenceApproval(draft, variant.html, rules)).toBe(false);
    draft.intelligenceApprovalHash = approvalHash(draft, variant.html, rules);
    expect(hasIntelligenceApproval(draft, variant.html, rules)).toBe(true);
    expect(hasIntelligenceApproval({ ...draft, subject: "A change" }, variant.html, rules)).toBe(false);
    expect(hasIntelligenceApproval(draft, variant.html, { audience: "changed" })).toBe(false);
  });
});
