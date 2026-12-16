import { htmlToPlainText } from "@/lib/plain-text-email";
import { z } from "zod";

export const designs = ["premium", "minimal", "editorial"] as const;
export const sections = ["subject", "previewText", "headline", "copy", "cta", "design", "plainText"] as const;
export const experimentVariables = ["subject", "previewText", "copy", "design"] as const;

export const templateLibrary = {
  premium: { name: "Premium", description: "Deep red masthead and a coral call to action." },
  minimal: { name: "Minimal", description: "A white canvas with compact type and a text link." },
  editorial: { name: "Editorial", description: "A serif headline with a ruled signature." },
} satisfies Record<(typeof designs)[number], { name: string; description: string }>;

export const briefSchema = z.object({
  name: z.string().trim().min(1).max(160),
  audience: z.string().trim().min(1).max(500),
  brief: z.string().trim().min(1).max(4000),
  url: z.string().trim().url().max(1000).refine(isWebUrl, "Use a public HTTPS or HTTP link"),
  style: z.enum(designs),
});

const singleLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\u0000]+$/);
export const contentSchema = z.object({
  label: singleLine(60),
  subject: singleLine(200),
  previewText: z.string().trim().max(300).regex(/^[^\r\n\u0000]*$/),
  headline: singleLine(180),
  copy: z.string().trim().min(1).max(5000),
  cta: singleLine(80),
});

export const variantSchema = contentSchema.extend({
  key: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
  style: z.enum(designs),
  html: z.string().trim().min(1).max(100_000),
  plainText: z.string().trim().max(20_000),
});

export const variantsSchema = z.array(variantSchema).min(1).max(5)
  .refine((variants) => new Set(variants.map((variant) => variant.key)).size === variants.length);

export type Brief = z.infer<typeof briefSchema>;
export type Content = z.infer<typeof contentSchema>;
export type MailVariant = z.infer<typeof variantSchema>;
export type Design = MailVariant["style"];
export type Section = (typeof sections)[number];
export type ExperimentVariable = (typeof experimentVariables)[number];

export function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function escapeEmailHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function renderDesign(content: Content, style: Design, url: string): string {
  const premium = style === "premium";
  const editorial = style === "editorial";
  const serif = editorial ? "Georgia,serif" : "Arial,Helvetica,sans-serif";
  const body = escapeEmailHtml(content.copy).split(/\n{2,}/)
    .map((paragraph) => `<p style="margin:0 0 18px;">${paragraph.replace(/\r?\n/g, "<br>")}</p>`).join("");
  const cta = `<a href="${escapeEmailHtml(url)}" style="${premium
    ? "display:inline-block;padding:13px 19px;background-color:#FF8177;color:#201011;border-radius:5px;text-decoration:none;"
    : "color:#83050B;text-decoration:underline;"}font-weight:bold;">${escapeEmailHtml(content.cta)}</a>`;
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;background-color:#f6f3f3;">
  <tbody><tr><td align="center" style="padding:20px 12px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background-color:#ffffff;color:#171414;font-family:Arial,Helvetica,sans-serif;">
      <tbody>
        <tr><td style="padding:20px 24px;${premium ? "background-color:#83050B;color:#ffffff;" : "color:#83050B;border-bottom:1px solid #e9dcdc;"}font-weight:bold;font-size:18px;">Klymb.ai</td></tr>
        <tr><td style="padding:28px 24px 32px;font-size:16px;line-height:1.55;">
          <h1 style="font-family:${serif};font-size:${editorial ? 36 : premium ? 32 : 26}px;line-height:1.16;margin:0 0 24px;overflow-wrap:break-word;">${escapeEmailHtml(content.headline)}</h1>
          ${body}
          <p style="margin:24px 0 0;${editorial ? "border-top:2px solid #83050B;padding-top:18px;" : ""}">${cta}</p>
        </td></tr>
      </tbody>
    </table>
  </td></tr></tbody>
</table>`;
}

export function createVariant(content: Content, key: string, style: Design, url: string): MailVariant {
  const html = renderDesign(content, style, url);
  return { ...content, key, style, html, plainText: htmlToPlainText(html) };
}
