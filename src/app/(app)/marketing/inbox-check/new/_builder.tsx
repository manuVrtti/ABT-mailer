"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Send, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, Card, Input, Label, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/overlay";
import { plainTextSource } from "@/lib/plain-text-email";
import { draftVersions, startCheck } from "../actions";

type Campaign = { id: string; name: string; subject: string; status: string; fromName: string; fromEmail: string };

type Draft = {
  key: string;
  label: string;
  subject: string;
  previewText: string;
  /** null: the campaign's own design, sent unchanged. */
  body: string | null;
  why: string;
};

export function CheckBuilder({
  campaigns,
  initialCampaignId,
  seedCount,
  aiReady,
  maxVariants,
}: {
  campaigns: Campaign[];
  initialCampaignId?: string;
  seedCount: number;
  aiReady: boolean;
  maxVariants: number;
}) {
  const router = useRouter();
  const [campaignId, setCampaignId] = useState(
    campaigns.some((c) => c.id === initialCampaignId) ? initialCampaignId! : campaigns[0]?.id ?? "",
  );
  const [count, setCount] = useState(aiReady ? 3 : 0);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [writing, startWriting] = useTransition();
  const [sending, startSending] = useTransition();
  const campaign = campaigns.find((c) => c.id === campaignId);

  if (campaigns.length === 0) {
    return <Card>No campaigns with a subject and a design yet. Make one in Campaigns first.</Card>;
  }

  const update = (i: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));

  const write = () =>
    startWriting(async () => {
      const out = await draftVersions(campaignId, count);
      if (!out.ok) {
        toast.error("Couldn't write versions", out.error);
        return;
      }
      setDrafts(
        out.variants.map((v) => ({
          key: v.key,
          label: v.label,
          subject: v.subject,
          previewText: v.previewText,
          body: v.key === "v1" ? null : plainTextSource(v.html) ?? "",
          why: v.why,
        })),
      );
    });

  const send = () =>
    startSending(async () => {
      const out = await startCheck({
        campaignId,
        variants: drafts.map((d) => ({
          key: d.key,
          label: d.label,
          subject: d.subject,
          previewText: d.previewText,
          why: d.why,
          ...(d.body === null ? {} : { body: d.body }),
        })),
      });
      if (!out.ok) {
        toast.error("Couldn't send the check", out.error);
        return;
      }
      if (out.failed > 0) toast.warning(`${out.failed} of ${out.sent + out.failed} test mails failed to send`);
      router.push(`/marketing/inbox-check/${out.id}`);
    });

  const total = drafts.length * seedCount;

  return (
    <div className="space-y-4">
      <Card>
        <div className="grid gap-4 sm:grid-cols-[1fr_180px_auto] sm:items-end">
          <div>
            <Label htmlFor="campaign">Campaign</Label>
            <Select
              id="campaign"
              value={campaignId}
              onChange={(e) => {
                setCampaignId(e.target.value);
                setDrafts([]);
              }}
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.status.toLowerCase()}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="count">AI versions</Label>
            <Select id="count" value={count} onChange={(e) => setCount(Number(e.target.value))} disabled={!aiReady}>
              {Array.from({ length: maxVariants }, (_, n) => (
                <option key={n} value={n}>
                  {n === 0 ? "None, original only" : `${n} version${n === 1 ? "" : "s"}`}
                </option>
              ))}
            </Select>
          </div>
          <Button onClick={write} disabled={writing || !campaignId}>
            <Sparkles className="h-4 w-4" /> {writing ? "Writing…" : drafts.length ? "Write again" : count ? "Write versions" : "Load campaign"}
          </Button>
        </div>
        {campaign && (
          <p className="mt-3 text-xs text-muted-foreground">
            Sends as {campaign.fromName} &lt;{campaign.fromEmail}&gt;. {!aiReady && "AI versions are off until OPENAI_API_KEY is set; you can still add your own."}
          </p>
        )}
      </Card>

      {drafts.map((d, i) => (
        <Card key={d.key}>
          <div className="mb-3 flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Badge tone={d.body === null ? "info" : "success"}>{d.body === null ? "Campaign design" : "Plain text"}</Badge>
              <Input value={d.label} onChange={(e) => update(i, { label: e.target.value })} className="h-8 w-56" aria-label="Version name" />
            </div>
            {drafts.length > 1 && (
              <Button variant="ghost" size="sm" onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))} aria-label="Remove version">
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
          {d.why && <p className="mb-3 text-xs text-muted-foreground">{d.why}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>Subject</Label>
              <Input value={d.subject} onChange={(e) => update(i, { subject: e.target.value })} />
            </div>
            <div>
              <Label>Preview text</Label>
              <Input value={d.previewText} onChange={(e) => update(i, { previewText: e.target.value })} placeholder="The grey line after the subject in Gmail" />
            </div>
          </div>
          <div className="mt-3">
            <Label>Body</Label>
            {d.body === null ? (
              <p className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                The campaign&apos;s own design, sent unchanged.
              </p>
            ) : (
              <Textarea rows={8} value={d.body} onChange={(e) => update(i, { body: e.target.value })} />
            )}
          </div>
        </Card>
      ))}

      {drafts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button
            variant="secondary"
            disabled={drafts.length >= maxVariants}
            onClick={() =>
              setDrafts((ds) => [
                ...ds,
                { key: `own-${Date.now()}`, label: "My version", subject: ds[0]?.subject ?? "", previewText: "", body: "Hi {{first_name}},\n\n", why: "" },
              ])
            }
          >
            <Plus className="h-4 w-4" /> Add my own version
          </Button>
          <Button onClick={send} disabled={sending}>
            <Send className="h-4 w-4" /> {sending ? "Sending…" : `Send ${total} test mail${total === 1 ? "" : "s"}`}
          </Button>
        </div>
      )}
    </div>
  );
}
