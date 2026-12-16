/**
 * One structured answer from OpenAI's Responses API, held to a JSON schema.
 * Same approach as Klymb's src/lib/ai/openai-json.ts. OPENAI_API_KEY stays on
 * the server; `store: false` asks OpenAI not to keep the exchange.
 */

const URL = "https://api.openai.com/v1/responses";

export function aiConfigured(): boolean {
  return !!process.env.OPENAI_API_KEY?.trim();
}

export async function respondJson<T>(p: {
  instructions: string;
  text: string;
  schemaName: string;
  schema: Record<string, unknown>;
  timeoutMs?: number;
  model?: string;
  maxOutputTokens?: number;
}): Promise<T> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("OPENAI_API_KEY is not set");
  const res = await fetch(URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: p.model ?? (process.env.OPENAI_INBOX_MODEL?.trim() || "gpt-5-mini"),
      max_output_tokens: p.maxOutputTokens,
      instructions: p.instructions,
      input: [{ role: "user", content: [{ type: "input_text", text: p.text }] }],
      text: { format: { type: "json_schema", name: p.schemaName, schema: p.schema, strict: true } },
      store: false,
    }),
    signal: AbortSignal.timeout(p.timeoutMs ?? 90_000),
  });
  const body = (await res.json().catch(() => null)) as {
    status?: string;
    output?: { type: string; content?: { type: string; text?: string; refusal?: string }[] }[];
    error?: { message?: string };
  } | null;
  if (!res.ok || !body) throw new Error(`OpenAI request failed (HTTP ${res.status}).`);
  if (body.status && body.status !== "completed") throw new Error("OpenAI did not complete the response.");
  const part = body.output?.flatMap((o) => o.content ?? []).find((c) => c.type === "output_text" || c.type === "refusal");
  if (!part?.text) throw new Error(part?.refusal ? "OpenAI declined to answer" : "OpenAI returned no text");
  return JSON.parse(part.text) as T;
}
