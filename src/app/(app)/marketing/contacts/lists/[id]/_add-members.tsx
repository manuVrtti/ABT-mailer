"use client";

import { useState, useTransition } from "react";
import { UserPlus, X } from "lucide-react";
import { Card, Label, Textarea, Button, Input } from "@/components/ui";
import { guessFirstName } from "@/lib/email-list";
import { addMembersByEmail, createAndAddMembers } from "../actions";

type Draft = { email: string; firstName: string; lastName: string };

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function AddMembersPanel({ listId }: { listId: string }) {
  const [emails, setEmails] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lookUp = () =>
    start(async () => {
      setError(null);
      const res = await addMembersByEmail(listId, emails);
      const parts: string[] = [];
      if (res.added > 0) parts.push(`Added ${plural(res.added, "contact")}`);
      if (res.alreadyInList > 0) parts.push(`${res.alreadyInList} already in the list`);
      if (res.invalid.length > 0) parts.push(`skipped ${res.invalid.length} invalid: ${res.invalid.join(", ")}`);
      if (res.missing.length > 0) parts.push(`${res.missing.length} new ${res.missing.length === 1 ? "person" : "people"} to fill in below`);
      setResult(parts.length ? parts.join(" · ") + "." : "No valid emails found.");
      setDrafts(res.missing.map((email) => ({ email, firstName: guessFirstName(email), lastName: "" })));
      setEmails(res.invalid.join("\n"));
    });

  const update = (i: number, patch: Partial<Draft>) =>
    setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));

  const createAll = () =>
    start(async () => {
      setError(null);
      const res = await createAndAddMembers(listId, drafts);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setResult(`Created ${plural(res.created, "new contact")} and added ${res.added} to the list.`);
      setDrafts([]);
    });

  const missingName = drafts.some((d) => !d.firstName.trim());

  return (
    <Card className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/30 dark:text-emerald-300">
          <UserPlus className="h-5 w-5" />
        </div>
        <div>
          <div className="text-sm font-medium">Add contacts to this list</div>
          <div className="text-[11px] text-muted-foreground">
            Paste one or more emails, separated by commas, spaces, or new lines. For anyone who isn&apos;t a contact
            yet, you&apos;ll be asked for their name.
          </div>
        </div>
      </div>

      {drafts.length === 0 ? (
        <>
          <div>
            <Label htmlFor="emails">Emails</Label>
            <Textarea
              id="emails"
              rows={4}
              value={emails}
              onChange={(e) => setEmails(e.target.value)}
              placeholder={"alice@example.com\nbob@example.com, carol@example.com"}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            {result ? <div className="text-xs text-muted-foreground">{result}</div> : <div />}
            <Button type="button" disabled={pending || !emails.trim()} onClick={lookUp}>
              {pending ? "Adding…" : "Add to list"}
            </Button>
          </div>
        </>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            createAll();
          }}
        >
          {result && <div className="text-xs text-muted-foreground">{result}</div>}
          <div className="text-xs font-medium">
            {drafts.length === 1 ? "This person isn't" : "These people aren't"} in your contacts yet. Add a name so
            emails can greet them.
          </div>
          <div className="space-y-2">
            {drafts.map((d, i) => (
              <div
                key={d.email}
                className="grid grid-cols-1 gap-2 rounded-md border border-border p-2 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-center sm:border-0 sm:p-0"
              >
                <div className="truncate text-sm" title={d.email}>
                  {d.email}
                </div>
                <Input
                  aria-label={`First name for ${d.email}`}
                  placeholder="First name *"
                  required
                  maxLength={120}
                  value={d.firstName}
                  onChange={(e) => update(i, { firstName: e.target.value })}
                />
                <Input
                  aria-label={`Last name for ${d.email}`}
                  placeholder="Last name"
                  maxLength={120}
                  value={d.lastName}
                  onChange={(e) => update(i, { lastName: e.target.value })}
                />
                <button
                  type="button"
                  aria-label={`Skip ${d.email}`}
                  title="Skip"
                  className="justify-self-end rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          {error && <div className="text-xs text-red-600 dark:text-red-400">{error}</div>}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" disabled={pending} onClick={() => setDrafts([])}>
              Skip all
            </Button>
            <Button type="submit" disabled={pending || missingName}>
              {pending ? "Adding…" : `Create and add ${drafts.length}`}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
