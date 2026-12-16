import Link from "next/link";
import { Inbox, Plus } from "lucide-react";
import { db } from "@/lib/db";
import { Badge, Button, Card, EmptyState, PageHeader, SectionHeader, Table, TD, TH, THead, TR } from "@/components/ui";
import { currentPermissions, requireAccess } from "@/server/access/permissions";
import { currentScope, fromEmailWhere } from "@/server/access/scope";
import { googleConfigured } from "@/server/inbox-check/google";
import { aiConfigured } from "@/server/inbox-check/openai";
import { MAX_SEEDS } from "@/server/inbox-check/service";
import { RemoveSeedButton } from "./_remove-seed";

export const dynamic = "force-dynamic";
export const metadata = { title: "Inbox check" };

const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default async function InboxCheckPage({ searchParams }: { searchParams: { connected?: string; error?: string } }) {
  const user = await requireAccess("campaigns.manage");
  const canEdit = (await currentPermissions()).has("campaigns.manage");
  const [seeds, checks] = await Promise.all([
    db.inboxSeed.findMany({ where: { disconnectedAt: null }, select: { email: true, id: true, lastError: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    db.inboxCheck.findMany({
      where: fromEmailWhere(await currentScope()),
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { results: { select: { variantKey: true, placement: true } } },
    }),
  ]);
  const google = googleConfigured();
  const ai = aiConfigured();

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        icon={Inbox}
        title="Inbox check"
        description="Send a few versions of a campaign to your test Gmail accounts and see which ones land in Primary and which in Promotions, before you send to everyone."
        actions={
          canEdit && seeds.length > 0 ? (
            <Button as="a" href="/marketing/inbox-check/new">
              <Plus className="h-4 w-4" /> New check
            </Button>
          ) : null
        }
      />

      {searchParams.connected && (
        <div className="mb-4 rounded-md border border-brand-200 bg-brand-50 px-4 py-2 text-sm text-brand-800 dark:border-brand-900 dark:bg-brand-950/50 dark:text-brand-200">
          Connected {searchParams.connected}.
        </div>
      )}
      {searchParams.error && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
          {searchParams.error}
        </div>
      )}
      {(!google || !ai) && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          Setup needed: {!google && <>Google sign-in (GOOGLE_INBOX_CLIENT_ID / GOOGLE_INBOX_CLIENT_SECRET)</>}
          {!google && !ai && " and "}
          {!ai && <>AI versions (OPENAI_API_KEY)</>}. See docs/ops/inbox-check.md.
        </div>
      )}

      <Card className="mb-6">
        <SectionHeader
          title={`Test inboxes (${seeds.length}/${MAX_SEEDS})`}
          description="Fresh Gmail accounts used only for this. Don't open, star or move the test mails in them: Gmail learns from that and the results drift."
          actions={
            user.role === "ADMIN" && google ? (
              // A plain link: the route redirects to Google.
              <a href="/api/inbox-check/google/start" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium shadow-xs hover:bg-muted">
                <Plus className="h-3.5 w-3.5" /> Connect a Gmail
              </a>
            ) : null
          }
        />
        {seeds.length === 0 ? (
          <p className="text-sm text-muted-foreground">No test inboxes yet. Connect 4–5 Gmail accounts to start.</p>
        ) : (
          <ul className="divide-y divide-border">
            {seeds.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{s.email}</div>
                  {s.lastError ? (
                    <div className="truncate text-xs text-red-600">Can&apos;t read this inbox: {s.lastError}. Connect it again.</div>
                  ) : (
                    <div className="text-xs text-muted-foreground">Connected {IST.format(s.createdAt)}</div>
                  )}
                </div>
                {user.role === "ADMIN" && <RemoveSeedButton id={s.id} email={s.email} />}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <SectionHeader title="Past checks" />
      {checks.length === 0 ? (
        <EmptyState icon={Inbox} title="No checks yet" description="Pick a campaign, let the AI write a few versions, and send them to your test inboxes." />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH>Campaign</TH>
              <TH>Versions</TH>
              <TH>Best version in Primary</TH>
              <TH>Run</TH>
            </TR>
          </THead>
          <tbody>
            {checks.map((c) => {
              const keys = [...new Set(c.results.map((r) => r.variantKey))];
              const best = Math.max(
                0,
                ...keys.map((k) => {
                  const rs = c.results.filter((r) => r.variantKey === k);
                  return rs.length ? rs.filter((r) => r.placement === "PRIMARY").length / rs.length : 0;
                }),
              );
              const pending = c.results.some((r) => r.placement === "PENDING");
              return (
                <TR key={c.id}>
                  <TD>
                    <Link href={`/marketing/inbox-check/${c.id}`} className="font-medium hover:underline">
                      {c.name}
                    </Link>
                  </TD>
                  <TD>{keys.length}</TD>
                  <TD>{pending ? <Badge tone="muted">Checking…</Badge> : <Badge tone={best >= 0.75 ? "success" : best >= 0.4 ? "warning" : "destructive"}>{Math.round(best * 100)}%</Badge>}</TD>
                  <TD className="text-muted-foreground">{IST.format(c.createdAt)}</TD>
                </TR>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}
