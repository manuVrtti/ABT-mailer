"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input, Label, SectionHeader, Select, Textarea } from "@/components/ui";
import { createVariant, designs, renderDesign, templateLibrary, type Brief, type MailVariant, type Section } from "@/lib/mail-intelligence/design";
import type { Finding, Tracking } from "@/server/mail-intelligence/validate";
import { exportStudioCampaign, regenerateStudioSection, saveAutomaticRecommendation, saveStudioProject, startStudioPlacement, stopStudioOptimization, validateStudioVariant } from "../actions";

type Preview = { key: string; html: string; report: Finding[] };
type Sender = { email: string; label: string };
type Props = {
  projectId: string; revision: number; brief: Brief; initialVariants: MailVariant[];
  initialPreview: Preview[]; canEdit: boolean; aiReady: boolean; senders: Sender[];
  connected: number; noTrackingReady: boolean;
};

const accent = "bg-[#83050B] hover:bg-[#6b080d]";
const labels = { subject: "Subject", previewText: "Preview text", headline: "Headline", copy: "Email copy", cta: "Call to action" };

export function StudioEditor(props: Props) {
  const router = useRouter();
  const [variants, setVariants] = useState(props.initialVariants);
  const [active, setActive] = useState(props.initialVariants[0]!.key);
  const [revision, setRevision] = useState(props.revision);
  const [previews, setPreviews] = useState(props.initialPreview);
  const [editor, setEditor] = useState<"copy" | "html" | "plainText">("copy");
  const [mobile, setMobile] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [stale, setStale] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [sender, setSender] = useState(props.senders[0]?.email ?? "");
  const [tracking, setTracking] = useState<Tracking>("standard");
  const [selected, setSelected] = useState(() => props.initialVariants.map((variant) => variant.key));
  const requestId = useRef<string>();
  const variant = variants.find((item) => item.key === active)!;
  const preview = previews.find((item) => item.key === active);
  const template = variant.html === renderDesign(variant, variant.style, props.brief.url);
  const viewOnly = !props.canEdit || Boolean(busy);

  function patch(next: MailVariant) {
    setVariants((items) => items.map((item) => item.key === next.key ? next : item));
    setDirty(true);
    setStale((items) => [...new Set([...items, next.key])]);
  }

  async function run(title: string, task: () => Promise<void>) {
    setBusy(title);
    setMessage("");
    setError("");
    try { await task(); } catch { setError("The operation could not be completed. Try again."); }
    finally { setBusy(""); }
  }

  async function validate(fix: boolean, live: boolean) {
    await run("Checking", async () => {
      const result = await validateStudioVariant({ variant, tracking, fix, live });
      if (!result.ok) { setError(result.error); return; }
      if (fix) patch(result.variant);
      setPreviews((items) => [...items.filter((item) => item.key !== active),
        { key: active, html: result.preview, report: result.findings }]);
      setStale((items) => items.filter((key) => key !== active));
      setMessage(result.blocking ? "Validation found issues to fix." : "Preview and validation updated.");
    });
  }

  async function regenerate(section: Section, style?: MailVariant["style"]) {
    await run("Updating", async () => {
      const result = await regenerateStudioSection({ projectId: props.projectId, revision, variant, section, style });
      if (!result.ok) { setError(result.error); return; }
      patch(result.variant);
      setMessage("Section updated. Run validation to refresh the preview.");
    });
  }

  const regenerateButton = (field: Section, disabled = false) => props.canEdit && <Button type="button" size="sm"
    variant="ghost" onClick={() => regenerate(field)} disabled={viewOnly || !props.aiReady || disabled}>Regenerate</Button>;

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Campaign variants">
      {variants.map((item) => <Button key={item.key} size="sm" aria-pressed={item.key === active}
        variant={item.key === active ? "primary" : "secondary"} className={item.key === active ? accent : ""}
        disabled={!!busy} onClick={() => setActive(item.key)}>{item.label}</Button>)}
      {props.canEdit && variants.length < 5 && <Button size="sm" variant="ghost" disabled={viewOnly} onClick={() => {
        const key = crypto.randomUUID();
        const copy = { ...variant, key, label: `Variant ${variants.length + 1}` };
        setVariants([...variants, copy]);
        setSelected([...selected, key]);
        setPreviews([...previews, { key, html: preview?.html ?? "", report: preview?.report ?? [] }]);
        setActive(key);
        setDirty(true);
      }}>Duplicate variant</Button>}
      {props.canEdit && <Button className="ml-auto" variant="secondary" disabled={!dirty || viewOnly}
        onClick={() => run("Saving", async () => {
          const result = await saveStudioProject({ projectId: props.projectId, revision, variants });
          if (!result.ok) { setError(result.error); return; }
          setRevision(result.revision);
          setDirty(false);
          requestId.current = undefined;
          setMessage("Variants saved.");
          router.refresh();
        })}>Save variants</Button>}
    </div>
    <div role="status" aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{busy ? `${busy}…` : message}</div>
    {error && <p role="alert" className="rounded border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
    <div className="grid items-start gap-4 xl:grid-cols-[0.88fr_1.12fr]">
      <Card className="min-w-0">
        <SectionHeader title="Email editor" />
        <div className="mb-3 grid gap-1">
          <Label htmlFor="variant-label">Variant name</Label>
          <Input id="variant-label" value={variant.label} maxLength={60} readOnly={viewOnly}
            onChange={(event) => patch({ ...variant, label: event.target.value })} />
        </div>
        <div className="space-y-3">
          {(["subject", "previewText"] as const).map((field) => <div key={field}>
            <div className="flex items-center justify-between"><Label htmlFor={field}>{labels[field]}</Label>{regenerateButton(field)}</div>
            <Input id={field} maxLength={field === "subject" ? 200 : 300} value={variant[field]} readOnly={viewOnly}
              onChange={(event) => patch({ ...variant, [field]: event.target.value })} />
          </div>)}
        </div>
        <div className="my-4 flex flex-wrap gap-1 border-y border-border py-2" role="group" aria-label="Editor mode">
          {(["copy", "html", "plainText"] as const).map((mode) => <Button key={mode} size="sm"
            aria-pressed={editor === mode} variant={editor === mode ? "secondary" : "ghost"}
            onClick={() => setEditor(mode)}>{mode === "html" ? "HTML" : mode === "copy" ? "Copy" : "Plain text"}</Button>)}
        </div>
        {editor === "copy" ? <div className="space-y-3">
          {!template && <p className="text-sm text-muted-foreground">This variant has custom HTML. Use the HTML editor or apply a template to edit copy here.</p>}
          {(["headline", "copy", "cta"] as const).map((field) => {
            const shared = { id: field, value: variant[field], readOnly: viewOnly || !template };
            const change = (value: string) => patch(createVariant({ ...variant, [field]: value }, variant.key, variant.style, props.brief.url));
            return <div key={field}>
              <div className="flex items-center justify-between"><Label htmlFor={field}>{labels[field]}</Label>{regenerateButton(field, !template)}</div>
              {field === "copy" ? <Textarea {...shared} rows={7} maxLength={5000} onChange={(event) => change(event.target.value)} />
                : <Input {...shared} maxLength={field === "headline" ? 180 : 80} onChange={(event) => change(event.target.value)} />}
            </div>;
          })}
          <div className="flex items-end gap-2">
            <div className="flex-1"><Label htmlFor="variant-design">Template</Label>
              <Select id="variant-design" value={variant.style} disabled={viewOnly}
                onChange={(event) => regenerate("design", event.target.value as MailVariant["style"])}>
                {designs.map((style) => <option key={style} value={style}>{templateLibrary[style].name}</option>)}
              </Select>
            </div>
            {!template && props.canEdit && <Button type="button" variant="secondary" disabled={viewOnly}
              onClick={() => regenerate("design", variant.style)}>Restore template</Button>}
          </div>
        </div> : <div>
          <div className="flex items-center justify-between"><Label htmlFor="source">{editor === "html" ? "HTML source" : "Plain-text alternative"}</Label>
            {editor === "plainText" && regenerateButton("plainText")}</div>
          <Textarea id="source" mono rows={15} maxLength={editor === "html" ? 100000 : 20000}
            value={variant[editor]} readOnly={viewOnly} onChange={(event) => patch({ ...variant, [editor]: event.target.value })} />
        </div>}
      </Card>
      <div className="min-w-0 space-y-4">
        <Card className="overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">Email preview</h2>
            <div role="group" aria-label="Preview width" className="flex gap-1">
              <Button size="sm" aria-pressed={!mobile} variant={mobile ? "ghost" : "secondary"} onClick={() => setMobile(false)}>Desktop</Button>
              <Button size="sm" aria-pressed={mobile} variant={mobile ? "secondary" : "ghost"} onClick={() => setMobile(true)}>Mobile</Button>
            </div>
          </div>
          <div className="border-b border-border px-4 py-3">
            <p className="break-words text-sm font-semibold">{variant.subject}</p>
            {variant.previewText && <p className="mt-1 break-words text-xs text-muted-foreground">{variant.previewText}</p>}
            {stale.includes(active) && <p className="mt-1 text-xs text-muted-foreground">Run validation to preview your edits.</p>}
          </div>
          <div className="flex justify-center overflow-hidden bg-[#f6f3f3] p-2">
            <iframe title="Email body preview" sandbox="" referrerPolicy="no-referrer" tabIndex={-1}
              className="pointer-events-none h-[420px] max-w-full bg-white" style={{ width: mobile ? 375 : 640 }}
              srcDoc={preview?.html ?? ""} />
          </div>
        </Card>
        <Card>
          <SectionHeader title="Technical validation" actions={props.canEdit && <Button size="sm" variant="secondary"
            disabled={viewOnly} onClick={() => validate(false, true)}>Run validation</Button>} />
          <ul className="space-y-2" aria-label="Validation findings">
            {preview?.report.map((finding, index) => <li key={`${finding.code}-${index}`} className="flex items-start gap-2 text-sm">
              <Badge tone={finding.severity === "error" ? "destructive" : finding.severity === "warning" ? "warning" : "info"}>
                {finding.severity}
              </Badge>{finding.message}</li>)}
          </ul>
          {props.canEdit && <Button className="mt-3" size="sm" variant="ghost" disabled={viewOnly}
            onClick={() => validate(true, false)}>Rebuild plain text and remove generated preheaders</Button>}
        </Card>
      </div>
    </div>
    {props.canEdit && <Card>
      <SectionHeader title="Test and prepare for approval" description={dirty ? "Save your edits before testing or creating a campaign draft." : `${props.connected} approved Gmail accounts connected.`} />
      <div className="grid gap-4 lg:grid-cols-3">
        <div><Label htmlFor="sender">Verified Klymb sender</Label><Select id="sender" value={sender} disabled={viewOnly}
          onChange={(event) => { requestId.current = undefined; setSender(event.target.value); }}>
          {!props.senders.length && <option value="">No verified Klymb sender</option>}
          {props.senders.map((item) => <option key={item.email} value={item.email}>{item.label}</option>)}
        </Select></div>
        <div><Label htmlFor="tracking">Placement tracking</Label><Select id="tracking" value={tracking} disabled={viewOnly}
          onChange={(event) => { requestId.current = undefined; setTracking(event.target.value as Tracking); }}>
          <option value="standard">Standard SES configuration</option>
          <option value="no-tracking" disabled={!props.noTrackingReady}>klymb-no-tracking</option>
        </Select></div>
        <fieldset><legend className="mb-1 text-xs font-medium">Variants to test</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {variants.map((item) => <label key={item.key} className="flex items-center gap-1 text-sm">
              <input type="checkbox" disabled={viewOnly} checked={selected.includes(item.key)} onChange={(event) => {
                requestId.current = undefined;
                setSelected(event.target.checked ? [...selected, item.key] : selected.filter((key) => key !== item.key));
              }} />{item.label}</label>)}
          </div>
        </fieldset>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button className={accent} disabled={viewOnly || dirty || !sender || !props.connected || !selected.length}
          onClick={() => run("Starting placement test", async () => {
            requestId.current ??= crypto.randomUUID();
            const result = await startStudioPlacement({ projectId: props.projectId, revision, keys: selected, sender, tracking, request: requestId.current });
            if (!result.ok) { setError(result.error); return; }
            router.push(`/marketing/inbox-check/${result.id}`);
          })}>Send to approved test inboxes</Button>
        <Button variant="secondary" disabled={viewOnly || dirty || !sender}
          onClick={() => run("Creating campaign draft", async () => {
            const result = await exportStudioCampaign({ projectId: props.projectId, revision, key: active, sender });
            if (!result.ok) { setError(result.error); return; }
            router.push(`/marketing/campaigns/${result.id}/edit`);
          })}>Create campaign draft</Button>
      </div>
    </Card>}
  </div>;
}

export function UseRecommendation({ id }: { id: string }) {
  return <ExperimentAction id={id} label="Open recommended draft" action={saveAutomaticRecommendation}
    errorMessage="Could not open the recommended draft." />;
}

export function StopExperiment({ id }: { id: string }) {
  return <ExperimentAction id={id} label="Stop rounds" action={stopStudioOptimization}
    errorMessage="Could not stop the experiment." />;
}

function ExperimentAction({ id, label, action, errorMessage }: {
  id: string; label: string; action: typeof stopStudioOptimization | typeof saveAutomaticRecommendation; errorMessage: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div>
    <Button size="sm" variant="secondary" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        const result = await action(id);
        if (result.ok) router.refresh();
        else setError(result.error);
      } catch { setError(errorMessage); }
      finally { setBusy(false); }
    }}>{label}</Button>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}

export function WatchExperiments() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 20_000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
