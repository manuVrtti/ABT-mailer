import { createVariant, designs, escapeEmailHtml, renderDesign, type Brief, type ExperimentVariable, type MailVariant } from "@/lib/mail-intelligence/design";
import { reviseHtmlParagraph, reviseSection } from "./ai";
import { attr, elements, inspectDraft, parseSource, plainFromHtml } from "./validate";

const placements = ["PRIMARY", "PROMOTIONS", "UPDATES", "SOCIAL", "FORUMS", "SPAM"] as const;
type Observation = { variantKey: string; seedId: string; placement: string };
export const observed = (placement: string) => (placements as readonly string[]).includes(placement);

export function summarizePlacement(keys: string[], rows: Observation[]) {
  const shared = [...new Set(rows.map((row) => row.seedId))].filter((seedId) =>
    keys.every((key) => rows.some((row) => row.variantKey === key && row.seedId === seedId && observed(row.placement))));
  return {
    panelSize: new Set(rows.map((row) => row.seedId)).size,
    pairedCount: shared.length,
    variants: keys.map((key) => {
      const outcomes = rows.filter((row) => row.variantKey === key);
      const counts: Record<string, number> = {};
      for (const row of outcomes) counts[row.placement] = (counts[row.placement] ?? 0) + 1;
      const comparable = outcomes.filter((row) => shared.includes(row.seedId));
      return { key, counts, primary: comparable.filter((row) => row.placement === "PRIMARY").length,
        spam: comparable.filter((row) => row.placement === "SPAM").length };
    }),
  };
}

export function chooseControl(keys: string[], rows: Observation[]) {
  const evidence = summarizePlacement(keys, rows);
  if (!evidence.pairedCount) return null;
  return [...evidence.variants].sort((a, b) => a.spam - b.spam || b.primary - a.primary)[0]!.key;
}

async function reviseImportedCopy(brief: Brief, control: MailVariant, feedback: string) {
  const candidate = elements(parseSource(control.html))
    .filter((node) => ["p", "div", "td", "span"].includes(node.tagName))
    .filter((node) => !/display\s*:\s*none|visibility\s*:\s*hidden|preheader/i.test(
      [attr(node, "style"), attr(node, "class")].join(" ")))
    .flatMap((node) => node.childNodes.length === 1 && "value" in node.childNodes[0]!
      ? [node.childNodes[0]!] : [])
    .filter((part) => part.sourceCodeLocation && part.value.trim().length >= 25 &&
      part.value.trim().length <= 1500 && !/https?:|\{\{|unsubscribe/i.test(part.value))
    .sort((a, b) => b.value.length - a.value.length)[0];
  if (!candidate?.sourceCodeLocation) throw new Error("No safe paragraph was available for a copy-only revision.");
  const replacement = await reviseHtmlParagraph(brief, candidate.value, feedback);
  if (/https?:|www\.|\{\{|<[^>]*>/i.test(replacement)) throw new Error("The revised copy included an unexpected link or token.");
  const { startOffset, endOffset } = candidate.sourceCodeLocation;
  const html = control.html.slice(0, startOffset) + escapeEmailHtml(replacement) + control.html.slice(endOffset);
  const plainText = plainFromHtml(html);
  return { ...control, html, plainText, copy: plainText.slice(0, 5000) };
}

export async function createCandidate(brief: Brief, control: MailVariant, variable: ExperimentVariable, feedback: string) {
  const imported = control.html !== renderDesign(control, control.style, brief.url);
  if (variable === "design" && imported) {
    throw new Error("Copy and design experiments require a variant using a Studio template.");
  }
  const next = variable === "copy" && imported ? await reviseImportedCopy(brief, control, feedback)
    : variable === "design"
    ? createVariant(control, control.key, designs[(designs.indexOf(control.style) + 1) % designs.length]!, brief.url)
    : await reviseSection(brief, control, variable, feedback);
  if (variable === "design") next.plainText = control.plainText;
  if (next[variable === "design" ? "html" : variable] === control[variable === "design" ? "html" : variable]) {
    throw new Error("The candidate did not change the selected variable.");
  }
  if (inspectDraft(next).blocking) throw new Error("The experimental candidate failed validation.");
  return {
    baseline: { ...control, key: "baseline", label: "Control" },
    candidate: { ...next, key: "candidate", label: "Candidate" },
  };
}
