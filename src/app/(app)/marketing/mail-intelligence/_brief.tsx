"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Input, Label, SectionHeader, Select, Textarea } from "@/components/ui";
import { designs, templateLibrary } from "@/lib/mail-intelligence/design";
import { createStudioProject } from "./actions";

export function StudioBrief({ aiReady }: { aiReady: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Card className="border-t-4 border-t-[#83050B]">
    <SectionHeader title="AI Campaign Studio" />
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
      setBusy(true);
      setError("");
      try {
        const result = await createStudioProject({
          brief: Object.fromEntries(fields),
          count: button?.value === "manual" ? 0 : Number(fields.get("count")),
        });
        if (result.ok) router.push(`/marketing/mail-intelligence/${result.id}`);
        else setError(result.error);
      } catch {
        setError("The project could not be created.");
      } finally { setBusy(false); }
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="mi-name">Campaign name</Label><Input id="mi-name" name="name" required maxLength={160} /></div>
        <div><Label htmlFor="mi-audience">Audience</Label><Input id="mi-audience" name="audience" required maxLength={500} /></div>
      </div>
      <div><Label htmlFor="mi-brief">Campaign brief</Label>
        <Textarea id="mi-brief" rows={4} name="brief" required maxLength={4000}
          placeholder="What are you offering, what should readers know, and what action should they take?" /></div>
      <div><Label htmlFor="mi-url">Call-to-action URL</Label><Input id="mi-url" name="url" type="url" required maxLength={1000} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="mi-style">Design</Label><Select id="mi-style" name="style">
          {designs.map((style) => <option key={style} value={style}>{templateLibrary[style].name}</option>)}
        </Select></div>
        <div><Label htmlFor="mi-count">AI variants</Label><Select id="mi-count" name="count" defaultValue="3">
          {[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}
        </Select></div>
      </div>
      <div className="flex flex-wrap gap-2 pt-1">
        <Button type="submit" value="ai" disabled={!aiReady || busy} className="bg-[#83050B] hover:bg-[#6b080d]">
          {busy ? "Creating…" : "Generate variants"}
        </Button>
        <Button variant="secondary" type="submit" value="manual" disabled={busy}>Open a template</Button>
      </div>
      {!aiReady && <p className="text-xs text-muted-foreground">Configure the OpenAI API key to generate copy.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  </Card>;
}
