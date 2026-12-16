import { simpleParser } from "mailparser";
import { parseFragment } from "parse5";
import { attr, compareUrl, elements } from "./validate";

const resultKeys = ["spf", "dkim", "dmarc"] as const;
type Mechanism = (typeof resultKeys)[number];
type AuthResults = Record<Mechanism, string[]>;

export function readGmailAuthentication(headerLines: readonly { key: string; line: string }[]): AuthResults {
  const auth = headerLines.find(({ key, line }) => key === "authentication-results" &&
    /^authentication-results:\s*mx\.google\.com\s*;/i.test(line));
  const results: AuthResults = { spf: [], dkim: [], dmarc: [] };
  if (!auth) return results;
  const value = auth.line.replace(/\r?\n[ \t]+/g, " ").replace(/\([^()]*\)/g, "");
  for (const key of resultKeys) {
    results[key] = [...value.matchAll(new RegExp(`;\\s*${key}\\s*=\\s*([a-z-]+)`, "gi"))]
      .map((result) => result[1]!.toLowerCase());
  }
  return results;
}

function markupEvidence(html: string) {
  return elements(parseFragment(html)).map((node) => ({
    tag: node.tagName, href: attr(node, "href"), src: attr(node, "src"),
    width: attr(node, "width"), height: attr(node, "height"), style: attr(node, "style") ?? "",
  }));
}

const sesClick = /\/CL0\//i;
const sesOpen = /\/I0\//i;
function hostname(value: string) {
  try { return new URL(value).hostname; } catch { return ""; }
}

export async function inspectReceived(rawBase64: string, expectedHtml: string, tracking: string) {
  const raw = Buffer.from(rawBase64, "base64url");
  if (!raw.length || raw.length > 2_000_000) throw new Error("Unexpected received MIME size");
  const mail = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  const source = markupEvidence(expectedHtml);
  const received = markupEvidence(mail.html || "");
  const expectedLinks = new Set(source.flatMap((entry) => entry.href ? [compareUrl(entry.href)] : []));
  const expectedImages = new Set(source.flatMap((entry) => entry.src ? [compareUrl(entry.src)] : []));
  const pixelHosts = new Set<string>();
  const rewrittenHosts = new Set<string>();
  const unexpectedLinkHosts = new Set<string>();
  for (const element of received) {
    if (element.href && !expectedLinks.has(compareUrl(element.href))) {
      if (sesClick.test(element.href)) rewrittenHosts.add(hostname(element.href));
      else if (hostname(element.href)) unexpectedLinkHosts.add(hostname(element.href));
    }
    if (element.src && !expectedImages.has(compareUrl(element.src)) && (
      sesOpen.test(element.src) ||
      (element.width === "1" && element.height === "1") ||
      (/width\s*:\s*1px/i.test(element.style) && /height\s*:\s*1px/i.test(element.style))
    )) pixelHosts.add(hostname(element.src));
  }
  const auth = readGmailAuthentication(mail.headerLines);
  const expectedStandard = new Set((process.env.MAIL_INTELLIGENCE_STANDARD_TRACKING ?? "").split(/[,\s]+/));
  const mismatch = tracking === "no-tracking" ? pixelHosts.size > 0 || rewrittenHosts.size > 0
    : (expectedStandard.has("open") && !pixelHosts.size) ||
      (expectedStandard.has("click") && expectedLinks.size > 0 && !rewrittenHosts.size);
  return {
    auth,
    mime: { html: !!mail.html, text: !!mail.text, oneClick: mail.headerLines.some(({ key, line }) =>
      key === "list-unsubscribe-post" && /List-Unsubscribe=One-Click/i.test(line)),
      listUnsubscribe: mail.headerLines.some(({ key, line }) => key === "list-unsubscribe" && /<https?:\/\//i.test(line)) },
    tracking: { pixelHosts: [...pixelHosts].filter(Boolean), rewrittenHosts: [...rewrittenHosts].filter(Boolean),
      unexpectedLinkHosts: [...unexpectedLinkHosts],
      mismatch },
  };
}
