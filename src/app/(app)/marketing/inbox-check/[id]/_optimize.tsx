"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Label, SectionHeader, Select } from "@/components/ui";
import { optimizeStudioCheck } from "../../mail-intelligence/actions";

export function OptimizeCheck({ id }: { id: string }) {
  const router = useRouter();
  const request = useRef<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Card className="mb-6">
    <SectionHeader title="Run a controlled experiment" description="Each round compares one revision with its control in the same Gmail accounts." />
    <form className="flex flex-wrap items-end gap-3" onSubmit={async (event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      request.current ??= crypto.randomUUID();
      setBusy(true);
      setError("");
      try {
        const result = await optimizeStudioCheck({ checkId: id, variable: values.get("variable"),
          rounds: Number(values.get("rounds")), request: request.current });
        if (result.ok) router.push(`/marketing/mail-intelligence/${result.projectId}#history`);
        else setError(result.error);
      } catch { setError("The experiment could not start."); }
      finally { setBusy(false); }
    }} onChange={() => { request.current = undefined; }}>
      <div><Label htmlFor="experiment-variable">Variable</Label>
        <Select name="variable" id="experiment-variable" disabled={busy}>
          <option value="subject">Subject</option><option value="previewText">Preview text</option>
          <option value="copy">Email copy</option><option value="design">Design</option>
        </Select></div>
      <div><Label htmlFor="experiment-rounds">Rounds</Label>
        <Select name="rounds" id="experiment-rounds" defaultValue="3" disabled={busy}>
          <option value="1">1</option><option value="2">2</option><option value="3">3</option>
        </Select></div>
      <Button disabled={busy}>{busy ? "Starting…" : "Start test rounds"}</Button>
    </form>
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
  </Card>;
}
