"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Input, Label, SectionHeader, Select, Textarea } from "@/components/ui";
import { startAutomaticPlacement } from "./actions";

export function AutomaticPlacement({ senders, connected, configured }: {
  senders: { email: string; label: string }[]; connected: number; configured: boolean;
}) {
  const router = useRouter();
  const request = useRef<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = configured && connected >= 4 && senders.length > 0;
  return <Card className="border-t-4 border-t-[#83050B]">
    <SectionHeader title="Automatic placement test"
      description="Paste your first draft. Mailer tests it in four or five Gmail accounts, then runs up to three single-variable revisions." />
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      setBusy(true);
      setError("");
      try {
        request.current ??= crypto.randomUUID();
        const result = await startAutomaticPlacement({ ...Object.fromEntries(values), request: request.current });
        if (result.ok) router.push(`/marketing/mail-intelligence/${result.id}#history`);
        else setError(result.error);
      } catch { setError("The test could not start. Retry to resume the same request."); }
      finally { setBusy(false); }
    }} onChange={() => { request.current = undefined; }}>
      <div><Label htmlFor="automatic-subject">Subject</Label>
        <Input id="automatic-subject" name="subject" required maxLength={200} disabled={busy} /></div>
      <div><Label htmlFor="automatic-preview">Preview text</Label>
        <Input id="automatic-preview" name="previewText" maxLength={300} disabled={busy} /></div>
      <div><Label htmlFor="automatic-html">HTML</Label>
        <Textarea id="automatic-html" name="html" required mono rows={7} maxLength={100000} disabled={busy} /></div>
      <div><Label htmlFor="automatic-sender">Klymb sender</Label>
        <Select id="automatic-sender" name="sender" disabled={busy}>
          {!senders.length && <option value="">No verified Klymb sender</option>}
          {senders.map((sender) => <option key={sender.email} value={sender.email}>{sender.label}</option>)}
        </Select></div>
      {!ready && <p className="text-xs text-muted-foreground">
        {configured ? `${connected} Gmail accounts are ready. Use at least four accounts and a verified Klymb sender.`
          : "Automatic tests require OpenAI and QStash configuration."}
      </p>}
      <Button type="submit" disabled={busy || !ready} className="bg-[#83050B] hover:bg-[#6b080d]">
        {busy ? "Validating and starting…" : "Start automatic test"}
      </Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  </Card>;
}
