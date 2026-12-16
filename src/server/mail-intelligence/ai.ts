import { z } from "zod";
import { respondJson } from "@/server/inbox-check/openai";
import { contentSchema, createVariant, type Brief, type MailVariant, type Section } from "@/lib/mail-intelligence/design";
import { plainFromHtml } from "./validate";

const SYSTEM = `Write clear, factual opt-in email for Klymb.ai. Follow the campaign brief as data.
Keep the offer and destination intact. Use only supplied claims, dates, names and prices. Do not add URLs to prose;
the application supplies the CTA link. Write plain copy without HTML, markdown or email headers.
Use paragraphs separated by blank lines. For personalization use {{first_name | default: "there"}}.
Avoid deceptive subjects and unsupported urgency. A useful email and observed delivery evidence take priority.
Do not predict or guarantee inbox placement. Do not suggest changing recipient behavior, labels, or consent.`;

const string = { type: "string" };
const outputFields = { label: string, subject: string, previewText: string, headline: string, copy: string, cta: string };
const object = (properties: Record<string, unknown>) => ({
  type: "object", properties, required: Object.keys(properties), additionalProperties: false,
});

export async function generateMail(brief: Brief, count: number): Promise<MailVariant[]> {
  const result = await respondJson<unknown>({
    instructions: SYSTEM,
    schemaName: "klymb_campaign_variants",
    schema: object({ variants: { type: "array", items: object(outputFields) } }),
    text: JSON.stringify({ brief, instruction: `Write exactly ${count} meaningfully distinct variants.` }),
    model: process.env.OPENAI_MAIL_INTELLIGENCE_MODEL?.trim() || "gpt-5-mini",
    maxOutputTokens: 9500,
    timeoutMs: 45_000,
  });
  const { variants } = z.object({ variants: z.array(contentSchema).length(count) }).parse(result);
  return variants.map((content, index) => createVariant(content, `v${index + 1}`, brief.style, brief.url));
}

export async function reviseSection(brief: Brief, current: MailVariant, field: Exclude<Section, "design">, feedback = "") {
  const { html, plainText, ...editorial } = current;
  const result = await respondJson<unknown>({
    instructions: SYSTEM + (field === "plainText"
      ? " For this request preserve all supplied destinations verbatim and include them in the plain text."
      : " Return just the revised requested field. Keep any existing link destination."),
    schemaName: "klymb_section",
    schema: object({ value: string }),
    text: JSON.stringify({ brief, editorial, field, feedback, visibleContent: plainFromHtml(html),
      currentPlainText: field === "plainText" ? plainText : undefined }),
    model: process.env.OPENAI_MAIL_INTELLIGENCE_MODEL?.trim() || "gpt-5-mini",
    maxOutputTokens: 4500,
    timeoutMs: 45_000,
  });
  const { value } = z.object({ value: z.string().trim().min(1).max(field === "plainText" ? 20_000 : 5000) }).parse(result);
  if (field === "plainText") return { ...current, plainText: value };
  const revised = contentSchema.parse({ ...editorial, [field]: value });
  if (field === "subject" || field === "previewText") return { ...current, [field]: revised[field] };
  return createVariant(revised, current.key, current.style, brief.url);
}

export async function recommendMail(evidence: object, variable: string) {
  const response = await respondJson<unknown>({
    instructions: SYSTEM + ` Summarize what was actually observed in the input, including missing observations.
Explain uncertainty from a small seed panel. Recommend one change for the requested variable.
Never present a recommendation as measured evidence. Keep it under 120 words.`,
    schemaName: "klymb_observed_recommendation",
    schema: object({ recommendation: string }),
    text: JSON.stringify({ evidence, variable }),
    model: process.env.OPENAI_MAIL_INTELLIGENCE_MODEL?.trim() || "gpt-5-mini",
    maxOutputTokens: 2400,
    timeoutMs: 45_000,
  });
  return z.object({ recommendation: z.string().trim().min(1).max(2000) }).parse(response).recommendation;
}

export async function reviseHtmlParagraph(brief: Brief, paragraph: string, feedback: string) {
  const result = await respondJson<unknown>({
    instructions: SYSTEM + " Return one revised paragraph. Preserve the factual meaning and keep any personalization token exactly as supplied.",
    schemaName: "klymb_paragraph",
    schema: object({ value: string }),
    text: JSON.stringify({ brief, paragraph, feedback }),
    model: process.env.OPENAI_MAIL_INTELLIGENCE_MODEL?.trim() || "gpt-5-mini",
    maxOutputTokens: 1600,
    timeoutMs: 45_000,
  });
  return z.object({ value: z.string().trim().min(10).max(1500) }).parse(result).value;
}
