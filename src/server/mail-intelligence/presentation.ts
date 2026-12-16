import { htmlToPlainText } from "@/lib/plain-text-email";
import { addUtmToHtml } from "@/server/utm/rewrite";
import { renderTemplate } from "@/server/email/render";

export function renderCampaignText(template: string | null | undefined, html: string, vars: Record<string, string>, slug: string, footerUrl: string) {
  if (!template) return htmlToPlainText(html);
  const source = renderTemplate(template, vars, { escape: false });
  // Pass URLs through the same production UTM logic used by the HTML renderer.
  const body = source.replace(/https?:\/\/[^\s<>"')]+/gi, (url) => {
    const encoded = url.replace(/&/g, "&amp;");
    const link = addUtmToHtml(`<a href="${encoded}"></a>`, { source: "email", medium: "campaign", campaign: slug });
    return (link.match(/href="([^"]*)"/i)?.[1] ?? encoded).replace(/&amp;/g, "&");
  });
  return `${body}\n\nUnsubscribe: ${footerUrl}`;
}
