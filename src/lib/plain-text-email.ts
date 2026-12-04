/**
 * Plain-text campaign bodies. The text is stored as a small, unstyled HTML
 * email in `campaign.customHtml` (so tracking, UTM tags and the unsubscribe
 * footer keep working), with the original text kept in a leading comment so
 * the editor can reopen it as text and delivery can add a text/plain part.
 * No server-only imports: used by the editor in the browser too.
 */

const MARKER_RE = /^\s*<!--\s*abt:plain-text\s+([^\s>]*)\s*-->\s*/;

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Text → minimal HTML: a paragraph per blank line, <br> per line break, links clickable. */
export function plainTextToEmailHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  // encodeURIComponent escapes ">" and we escape "-", so the source can't close the comment early.
  const source = encodeURIComponent(normalized).replace(/-/g, "%2D");
  const body = normalized
    .split(/\n{2,}/)
    .map((para) => {
      const html = escapeHtml(para)
        .replace(URL_RE, (u) => `<a href="${u}">${u}</a>`)
        .replace(/\n/g, "<br>");
      return `<p style="margin:0 0 14px">${html}</p>`;
    })
    .join("\n");
  return `<!-- abt:plain-text ${source} -->\n<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#222">\n${body}\n</div>`;
}

/** The original text of a plain-text body, or null when the HTML wasn't made from text. */
export function plainTextSource(html: string | null | undefined): string | null {
  const m = html ? MARKER_RE.exec(html) : null;
  if (!m) return null;
  try {
    return decodeURIComponent(m[1] ?? "");
  } catch {
    return null;
  }
}

/** The HTML without the source comment — what actually goes out. */
export function stripPlainTextMarker(html: string): string {
  return html.replace(MARKER_RE, "");
}

/** Readable text for the text/plain part, from a rendered HTML body. */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
    // A bare link (its text is a URL) becomes just the href, which carries any UTM tags.
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) =>
      /^https?:\/\//i.test(label.replace(/<[^>]+>/g, "").trim()) ? href : `${label} (${href})`,
    )
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
