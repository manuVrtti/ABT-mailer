import { describe, expect, it } from "vitest";
import { addCampaignPresentation } from "@/server/campaigns/launcher";

describe("addCampaignPresentation", () => {
  it("puts preview text and the footer inside an HTML body", () => {
    const out = addCampaignPresentation(
      "<!doctype html><html><body><main>Update</main></body></html>",
      "Hackathon registrations are open",
      "<footer>Unsubscribe</footer>",
    );
    expect(out).toContain("<body><div aria-hidden=\"true\"");
    expect(out).toContain("Hackathon registrations are open");
    expect(out).toContain("</main><footer>Unsubscribe</footer></body>");
  });

  it("escapes preview text and supports an HTML fragment", () => {
    const out = addCampaignPresentation("<p>Hello</p>", "A & B < C", "<footer>Bye</footer>");
    expect(out).toContain("A &amp; B &lt; C");
    expect(out).toMatch(/<p>Hello<\/p><footer>Bye<\/footer>$/);
  });
});
