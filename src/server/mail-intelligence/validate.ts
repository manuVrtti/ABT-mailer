import { parse, parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
import { escapeEmailHtml, isWebUrl } from "@/lib/mail-intelligence/design";
import { htmlToPlainText } from "@/lib/plain-text-email";
import { renderTemplate } from "@/server/email/render";

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
type Content = { subject: string; previewText: string; html: string; plainText: string };
export type Finding = { code: string; severity: "error" | "warning" | "info"; message: string };
export type Tracking = "standard" | "no-tracking";

export const sampleVariables = {
  first_name: "Asha", last_name: "Sharma", college: "Sample University", branch: "CSE",
  year: "3", graduation_year: "2027", company: "Sample Company", user_type: "student",
  email: "seed@example.com",
};

const optionalVariables = { ...sampleVariables, first_name: "", last_name: "", college: "", branch: "",
  year: "", graduation_year: "", company: "", user_type: "" };
const allowedTags = new Set("html head title body meta style a abbr b blockquote br caption center col colgroup dd div dl dt em h1 h2 h3 h4 h5 h6 hr i img li ol p pre s small span strong sub sup table tbody td th thead tfoot tr u ul".split(" "));
const allowedAttribute = /^(?:aria-[a-z-]+|data-mi-preheader|align|alt|bgcolor|border|cellpadding|cellspacing|charset|class|colspan|content|dir|height|href|id|lang|name|rel|role|rowspan|src|scope|style|target|title|type|valign|width)$/;
const unsafeCss = /[\\]|\/\*|@import|(?:url|image-set|expression)\s*\(|behavior\s*:|-moz-binding/i;
const hiddenStyle = /(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|max-height\s*:\s*0)(?:\b|\s)/i;
const trackingPath = /\/(?:[CL]0|track(?:ing)?|open[-_]?pixel|pixel)(?:\/|[.?]|$)/i;
const absoluteLinks = /https?:\/\/[^\s<>"']+/gi;

export function elements(node: Node): Element[] {
  const result: Element[] = [];
  const pending = [node];
  while (pending.length) {
    const current = pending.pop()!;
    if ("tagName" in current) result.push(current);
    if ("childNodes" in current) {
      for (let i = current.childNodes.length - 1; i >= 0; i--) pending.push(current.childNodes[i]!);
    }
  }
  return result;
}

export const attr = (node: Element, name: string) => node.attrs.find((a) => a.name === name)?.value;
const fullDocument = (html: string) => /<(?:!doctype|html|head|body)\b/i.test(html);

export function parseSource(html: string, onError?: (message: string) => void) {
  const options = {
    sourceCodeLocationInfo: true,
    onParseError: (error: { code: string; startLine: number }) => {
      if (error.code !== "missing-doctype") onError?.(`Line ${error.startLine}: ${error.code}.`);
    },
  };
  return fullDocument(html) ? parse(html, options) : parseFragment(html, options);
}

function nodeText(node: Node): string {
  const pending = [node];
  const result: string[] = [];
  while (pending.length) {
    const item = pending.pop()!;
    if ("value" in item) result.push(item.value);
    if ("childNodes" in item) {
      for (let i = item.childNodes.length - 1; i >= 0; i--) pending.push(item.childNodes[i]!);
    }
  }
  return result.join("");
}

const isPreheader = (node: Element) => ["div", "p", "span", "td"].includes(node.tagName) &&
  /\S/.test(nodeText(node)) &&
  (attr(node, "data-mi-preheader") !== undefined || /preheader/i.test(attr(node, "class") ?? "") ||
   hiddenStyle.test(attr(node, "style") ?? ""));

export function plainFromHtml(html: string): string {
  const document = parseSource(html);
  for (const node of elements(document)) {
    if (isPreheader(node) || ["head", "style", "script"].includes(node.tagName)) {
      const siblings = node.parentNode?.childNodes;
      if (siblings && siblings.includes(node)) siblings.splice(siblings.indexOf(node), 1);
    }
  }
  return htmlToPlainText(serialize(document)).replace(/\n[ \t]+/g, "\n").trim();
}

function paddingLess(value: string) {
  return value.replace(/[\s\u034f\u200b-\u200f\u2060\ufeff]+/g, " ").trim().toLowerCase();
}

export function compareUrl(value: string): string {
  try {
    const url = new URL(value.replace(/&amp;/g, "&"));
    return url.href;
  } catch {
    return value;
  }
}

export function inspectDraft(content: Content, tracking: Tracking = "standard", requireText = true) {
  const findings: Finding[] = [];
  const add = (code: string, severity: Finding["severity"], message: string) => {
    if (findings.length < 80 && !findings.some((f) => f.code === code && f.message === message)) findings.push({ code, severity, message });
  };
  if (!content.subject.trim() || /[\r\n\u0000]/.test(content.subject)) add("subject", "error", "Enter a subject on a single line.");
  const tree = parseSource(content.html, (error) => add("invalid-html", "error", error));
  const links = new Set<string>();
  const anchors = new Set<string>();
  const fragments: string[] = [];
  let preheaders = 0;
  // Outlook evaluates conditional comments that browser parsers treat as inert.
  if (/<!--\s*\[if\b/i.test(content.html) || /<\?/.test(content.html)) {
    add("unsafe-html", "error", "Remove conditional markup and processing instructions.");
  }
  for (const node of elements(tree)) {
    if (!allowedTags.has(node.tagName) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") {
      add("unsafe-html", "error", `Remove the <${node.tagName}> element.`);
    }
    if (attr(node, "id")) anchors.add(attr(node, "id")!);
    if (node.attrs.some((attribute) => attribute.namespace || !allowedAttribute.test(attribute.name)) ||
        unsafeCss.test(attr(node, "style") ?? "") ||
        (node.tagName === "style" && unsafeCss.test(nodeText(node))) ||
        (node.tagName === "meta" && !attr(node, "charset") && attr(node, "name") !== "viewport")) {
      add("unsafe-html", "error", `Remove unsafe or unsupported attributes or CSS on <${node.tagName}>.`);
    }
    if (node.sourceCodeLocation?.startTag && !node.sourceCodeLocation.endTag &&
        /^(?:a|b|bdi|blockquote|center|div|em|h[1-6]|i|ol|small|span|strong|table|ul)$/.test(node.tagName)) {
      add("invalid-html", "error", `Close <${node.tagName}> near line ${node.sourceCodeLocation.startLine}.`);
    }
    if (isPreheader(node)) preheaders++;
    const href = attr(node, "href");
    const src = attr(node, "src");
    if (node.tagName === "a") {
      const unsubscribe = /unsubscribe|opt[ -]?out/i.test(nodeText(node)) || /\/unsubscribe(?:\/|\?|$)/i.test(href ?? "");
      if (unsubscribe) add("unsubscribe", "error", "Remove the manual unsubscribe link. Mailer adds a signed link for each recipient.");
      if (href?.startsWith("#") && href.length > 1) fragments.push(href.slice(1));
      else if (!href || !isWebUrl(href) && !/^(mailto:[^\s@]+@[^\s@]+|tel:\+?[\d(). -]+)$/i.test(href)) {
        add("link", "error", `Replace the empty, relative, or unsupported link ${(href || "(empty)").slice(0, 110)}.`);
      }
      if (href && isWebUrl(href)) links.add(compareUrl(href));
    }
    if ((href !== undefined && node.tagName !== "a") || (src !== undefined && (node.tagName !== "img" || !isWebUrl(src)))) {
      add("unsafe-url", "error", "Use absolute HTTP or HTTPS URLs for images and link destinations.");
    }
    if (node.tagName === "img" && ((Number(attr(node, "width")) === 1 && Number(attr(node, "height")) === 1) ||
        trackingPath.test(src ?? "") || /width\s*:\s*1px.*height\s*:\s*1px/i.test(attr(node, "style") ?? ""))) {
      add("tracking", tracking === "no-tracking" ? "error" : "warning", "The source contains a possible open-tracking image. Check who controls it.");
    }
    if (href && trackingPath.test(href)) add("tracking", tracking === "no-tracking" ? "error" : "warning", "A destination resembles a pre-rewritten tracking link.");
  }
  for (const fragment of fragments) {
    if (!anchors.has(fragment)) add("link", "error", `Add a target for #${fragment.slice(0, 80)} or change the link.`);
  }
  if (preheaders > 1 || (preheaders > 0 && content.previewText.trim())) {
    add("preheader", "error", "Keep preview text in its own field and remove hidden preheaders from the HTML.");
  }
  for (const [field, value] of Object.entries(content)) {
    const rendered = renderTemplate(value, sampleVariables);
    if (/\{\{|\}\}|\*\|[^|]+\|\*|\{%|%\}/.test(rendered) || /\{\{\s*!/.test(value)) {
      add("personalization", "error", `${field} has an unsupported or unresolved variable. Use supported contact fields and a fallback.`);
    } else if (/\{\{/.test(renderTemplate(value, optionalVariables))) {
      add("personalization-fallback", "error", `Add a fallback in ${field} for contacts with missing profile data.`);
    }
  }
  const visible = plainFromHtml(content.html);
  if (!paddingLess(visible)) add("empty-body", "error", "Add readable content to the HTML body.");
  if (requireText || content.plainText.trim()) {
    if (!content.plainText.trim() || /<\/?[a-z][^>]*>/i.test(content.plainText)) {
      add("plain-text", "error", "Generate a readable plain-text alternative without HTML tags.");
    } else {
      const textLinks = new Set((content.plainText.match(absoluteLinks) ?? []).map((link) => compareUrl(link.replace(/[).,;!?]+$/, ""))));
      if ([...links].some((link) => !textLinks.has(link)) || [...textLinks].some((link) => !links.has(link))) {
        add("plain-text-links", "error", "Use the same destinations in the HTML and plain-text versions.");
      }
      const words = (text: string) => new Set(paddingLess(text.replace(absoluteLinks, "")).match(/[\p{L}\p{N}]{2,}/gu) ?? []);
      const htmlWords = [...words(visible)];
      const textWords = words(content.plainText);
      if (htmlWords.length && (htmlWords.filter((word) => textWords.has(word)).length / htmlWords.length) < 0.55) {
        add("plain-text-content", "error", "Bring the plain-text alternative in line with the visible HTML copy.");
      }
    }
  }
  if (!findings.some((f) => f.code === "unsubscribe")) add("unsubscribe-managed", "info", "Mailer adds the unsubscribe footer and one-click header when it sends.");
  return { findings, links: [...links], blocking: findings.some((finding) => finding.severity === "error") };
}

export function safeFixes(content: Content): Content {
  let html = content.html;
  const exactPreview = paddingLess(content.previewText);
  const duplicates = elements(parseSource(html)).filter((node) => isPreheader(node) && (
    attr(node, "data-mi-preheader") === "true" ||
      (!!exactPreview && paddingLess(nodeText(node)) === exactPreview)
  )).flatMap((node) => node.sourceCodeLocation?.endTag ? [node.sourceCodeLocation] : [])
      .sort((a, b) => b.startOffset - a.startOffset);
  let lastStart = html.length;
  for (const duplicate of duplicates) {
    if (duplicate.endOffset > lastStart) continue;
    html = html.slice(0, duplicate.startOffset) + html.slice(duplicate.endOffset);
    lastStart = duplicate.startOffset;
  }
  return { ...content, html, plainText: plainFromHtml(html) };
}

export function sandboxPreview(html: string): string {
  // Preview can render editor input before validation. A sandboxed iframe and an early
  // CSP deny active content, remote requests, form submissions, and permissions.
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">';
  if (inspectDraft({ subject: "Preview", previewText: "", html, plainText: "" }, "standard", false).findings
      .some((item) => item.code === "unsafe-html" || item.code === "unsafe-url")) {
    return `${csp}<p>${escapeEmailHtml("Resolve unsafe markup to preview this email.")}</p>`;
  }
  return `<!doctype html>${csp}<div style="pointer-events:none">${html}</div>`;
}
