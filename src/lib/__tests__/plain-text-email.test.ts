import { describe, expect, it } from "vitest";
import { htmlToPlainText, plainTextSource, plainTextToEmailHtml, stripPlainTextMarker } from "@/lib/plain-text-email";
import { renderTemplate } from "@/server/email/render";

const TEXT = 'Hi {{ contact.FIRSTNAME | default : "there" }},\n\nSee <this> & https://klymb.ai/x.\nThanks --> Team';

describe("plain-text campaign bodies", () => {
  it("round-trips the original text through the HTML", () => {
    const html = plainTextToEmailHtml(TEXT);
    expect(plainTextSource(html)).toBe(TEXT);
    expect(plainTextSource("<p>normal html</p>")).toBeNull();
  });

  it("escapes HTML, keeps line breaks and makes links clickable", () => {
    const html = stripPlainTextMarker(plainTextToEmailHtml(TEXT));
    expect(html).not.toContain("abt:plain-text");
    expect(html).toContain("See &lt;this&gt; &amp; ");
    expect(html).toContain('<a href="https://klymb.ai/x">https://klymb.ai/x</a>.<br>Thanks --&gt; Team');
    expect(html.match(/<p /g)).toHaveLength(2);
  });

  it("still personalises, and turns back into readable text", () => {
    const html = renderTemplate(stripPlainTextMarker(plainTextToEmailHtml(TEXT)), { first_name: "Asha" });
    expect(html).toContain("Hi Asha,");
    expect(htmlToPlainText(html)).toBe("Hi Asha,\n\nSee <this> & https://klymb.ai/x.\nThanks --> Team");
  });

  it("uses the tracked href for bare links and keeps labels for others", () => {
    expect(htmlToPlainText('<a href="https://a.b/?utm=1">https://a.b/</a>')).toBe("https://a.b/?utm=1");
    expect(htmlToPlainText('<a href="https://a.b/u">Unsubscribe</a>')).toBe("Unsubscribe (https://a.b/u)");
  });
});
