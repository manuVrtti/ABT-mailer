import { describe, expect, it, beforeAll } from "vitest";
import { placementFromLabels } from "../google";
import { decryptToken, encryptToken } from "../crypto";
import { withPreheader } from "../service";

beforeAll(() => {
  process.env.NEXTAUTH_SECRET ??= "test-secret-test-secret-test-secret-123";
});

describe("placementFromLabels", () => {
  it("reads Gmail's tab labels", () => {
    expect(placementFromLabels(["INBOX", "CATEGORY_PERSONAL", "UNREAD"])).toBe("PRIMARY");
    expect(placementFromLabels(["INBOX", "UNREAD"])).toBe("INCONCLUSIVE");
    expect(placementFromLabels(["CATEGORY_PROMOTIONS"])).toBe("INCONCLUSIVE");
    expect(placementFromLabels(["TRASH", "INBOX", "CATEGORY_PERSONAL"])).toBe("INCONCLUSIVE");
    expect(placementFromLabels(["INBOX", "CATEGORY_PROMOTIONS"])).toBe("PROMOTIONS");
    expect(placementFromLabels(["INBOX", "CATEGORY_UPDATES"])).toBe("UPDATES");
    expect(placementFromLabels(["INBOX", "CATEGORY_SOCIAL"])).toBe("SOCIAL");
  });
  it("puts spam first, whatever else it carries", () => {
    expect(placementFromLabels(["SPAM", "CATEGORY_PROMOTIONS"])).toBe("SPAM");
  });
});

describe("token encryption", () => {
  it("round-trips and doesn't store the token in the clear", () => {
    const stored = encryptToken("1//refresh-token");
    expect(stored).not.toContain("refresh-token");
    expect(decryptToken(stored)).toBe("1//refresh-token");
  });
  it("refuses a tampered token", () => {
    const stored = encryptToken("abc");
    const parts = stored.split(".");
    parts[3] = Buffer.from("xyz").toString("base64url");
    expect(() => decryptToken(parts.join("."))).toThrow();
  });
});

describe("withPreheader", () => {
  it("puts a hidden preview line right after <body>", () => {
    const html = withPreheader("<html><body><p>Hi</p></body></html>", "Quick question");
    expect(html).toMatch(/<body><div style="display:none[^"]*">Quick question/);
  });
  it("prepends when there is no <body>, and escapes", () => {
    expect(withPreheader("<p>Hi</p>", "a < b")).toMatch(/^<div[^>]*>a &lt; b/);
  });
  it("leaves the html alone without preview text", () => {
    expect(withPreheader("<p>Hi</p>", "  ")).toBe("<p>Hi</p>");
  });
});
