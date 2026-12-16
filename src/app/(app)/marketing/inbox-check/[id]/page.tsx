import Link from "next/link";
import { notFound } from "next/navigation";
import { Inbox } from "lucide-react";
import { db } from "@/lib/db";
import { Badge, Card, PageHeader, SectionHeader, Table, TD, TH, THead, TR } from "@/components/ui";
import { currentPermissions, requireAccess } from "@/server/access/permissions";
import { currentScope, requireVisible } from "@/server/access/scope";
import { aiConfigured } from "@/server/inbox-check/openai";
import { readVariants } from "@/server/inbox-check/service";
import { plainTextSource } from "@/lib/plain-text-email";
import { PlacementBadge } from "../_placement";
import { summarizePlacement, observed } from "@/server/mail-intelligence/experiment";
import { optimizationReady } from "@/server/mail-intelligence/optimize";
import type { inspectReceived } from "@/server/mail-intelligence/evidence";
import { OptimizeCheck } from "./_optimize";
import { LiveRefresh, VerdictButton } from "./_live";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Inbox check" };

const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default async function InboxCheckResultPage({ params }: { params: { id: string } }) {
  await requireAccess("campaigns.manage");
  const check = await db.inboxCheck.findUnique({
    where: { id: params.id },
    include: { results: { include: { seed: { select: { email: true } },
      emailJob: { select: { status: true, errorCode: true } } } } },
  });
  if (!check) notFound();
  requireVisible(await currentScope(), check.fromEmail);
  const canEdit = (await currentPermissions()).has("campaigns.manage");

  const variants = readVariants(check);
  const seeds = [...new Map(check.results.map((r) => [r.seedId, r.seed.email])).entries()];
  const cell = (v: string, s: string) => check.results.find((r) => r.variantKey === v && r.seedId === s);
  const pending = check.results.filter((r) => r.placement === "PENDING").length;
  const summary = summarizePlacement(variants.map((variant) => variant.key), check.results);
  const evidenceAvailable = check.results.some((result) => observed(result.placement));

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        icon={Inbox}
        title={check.name}
        description={
          <>
            Started {IST.format(check.createdAt)} with {check.trackingMode} tracking as {check.fromName} &lt;{check.fromEmail}&gt;.{" "}
            {check.projectId && <Link href={`/marketing/mail-intelligence/${check.projectId}#history`} className="underline">Open Studio project</Link>}
            {check.campaignId && (
              <Link href={`/marketing/campaigns/${check.campaignId}`} className="underline">
                Open campaign
              </Link>
            )}
          </>
        }
        actions={canEdit ? <LiveRefresh id={check.id} pending={pending} /> : null}
      />

      <Card className="mb-6 overflow-x-auto p-0">
        <Table>
          <THead>
            <TR>
              <TH>Version</TH>
              <TH>Primary on paired inboxes</TH>
              {seeds.map(([id, email]) => (
                <TH key={id} className="whitespace-nowrap">
                  {email.split("@")[0]}
                </TH>
              ))}
            </TR>
          </THead>
          <tbody>
            {variants.map((v) => {
              const primary = summary.variants.find((item) => item.key === v.key)?.primary ?? 0;
              return (
                <TR key={v.key}>
                  <TD>
                    <div className="flex items-center gap-2 font-medium">
                      {v.label}
                    </div>
                    <div className="max-w-xs truncate text-xs text-muted-foreground" title={v.subject}>
                      {v.subject}
                    </div>
                  </TD>
                  <TD className="font-semibold tabular-nums">{summary.pairedCount ? `${primary}/${summary.pairedCount}` : "Pending or inconclusive"}</TD>
                  {seeds.map(([id]) => {
                    const r = cell(v.key, id);
                    return <TD key={id}>{r ? <>
                      <PlacementBadge placement={r.placement} />
                      {r.emailJob && <p className="mt-1 text-xs text-muted-foreground">{r.emailJob.status.toLowerCase().replaceAll("_", " ")}</p>}
                      <MimeEvidence evidence={r.receivedEvidence as Awaited<ReturnType<typeof inspectReceived>> | null} />
                    </> : "No result"}</TD>;
                  })}
                </TR>
              );
            })}
          </tbody>
        </Table>
      </Card>

      {pending === 0 && evidenceAvailable && (
        <Card className="mb-6">
          <SectionHeader
            title="AI recommendations"
            description="Review the measured outcomes and the next change to test."
            actions={canEdit && aiConfigured() ? <VerdictButton id={check.id} again={!!check.aiSummary} /> : null}
          />
          {check.aiSummary ? (
            <p className="whitespace-pre-line text-sm leading-relaxed">{check.aiSummary}</p>
          ) : (
            <p className="text-sm text-muted-foreground">No recommendation yet.</p>
          )}
        </Card>
      )}

      {pending === 0 && summary.pairedCount > 0 && check.projectId && canEdit && optimizationReady() && <OptimizeCheck id={check.id} />}
      <SectionHeader title="Tested versions" />
      <div className="grid gap-4 md:grid-cols-2">
        {variants.map((v) => {
          const text = v.plainText ?? plainTextSource(v.html);
          return (
            <Card key={v.key}>
              <div className="mb-2 flex items-center gap-2">
                <span className="text-sm font-semibold">{v.label}</span>
                <Badge tone={text === null ? "info" : "success"}>{v.plainText ? "HTML and plain text" : text === null ? "Campaign design" : "Plain text"}</Badge>
              </div>
              {v.why && <p className="mb-2 text-xs text-muted-foreground">{v.why}</p>}
              <dl className="space-y-1 text-sm">
                <div>
                  <dt className="inline text-muted-foreground">Subject: </dt>
                  <dd className="inline">{v.subject}</dd>
                </div>
                <div>
                  <dt className="inline text-muted-foreground">Preview: </dt>
                  <dd className="inline">{v.previewText || "None"}</dd>
                </div>
              </dl>
              {text !== null && <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-sans text-xs">{text}</pre>}
            </Card>
          );
        })}
      </div>

      <p className="mt-6 text-xs text-muted-foreground">
        Placement reflects the labels observed for these test accounts. Comparisons use inboxes with observations for every tested version.
      </p>
    </div>
  );
}

function MimeEvidence({ evidence }: { evidence: Awaited<ReturnType<typeof inspectReceived>> | null }) {
  if (!evidence) return null;
  return <details className="mt-2 text-xs">
    <summary className="cursor-pointer underline underline-offset-2">MIME evidence</summary>
    <dl className="mt-2 space-y-1">
      {(["spf", "dkim", "dmarc"] as const).map((key) => <div key={key}>
        <dt className="inline font-medium">{key.toUpperCase()} </dt>
        <dd className="inline">{evidence.auth[key].join(", ") || "Unavailable"}</dd>
      </div>)}
      <div><dt className="inline font-medium">MIME parts </dt><dd className="inline">
        {[evidence.mime.html && "HTML", evidence.mime.text && "plain text"].filter(Boolean).join(", ") || "Unavailable"}
      </dd></div>
      <div>One-click unsubscribe {evidence.mime.oneClick && evidence.mime.listUnsubscribe ? "present" : "incomplete"}</div>
      <div>Open pixels {evidence.tracking.pixelHosts.join(", ") || "undetected"}</div>
      <div>SES link rewriting {evidence.tracking.rewrittenHosts.join(", ") || "undetected"}</div>
      {!!evidence.tracking.unexpectedLinkHosts.length && <div>Changed link hosts {evidence.tracking.unexpectedLinkHosts.join(", ")}</div>}
      {evidence.tracking.mismatch && <div className="font-medium text-destructive">Tracking differs from selected mode</div>}
    </dl>
  </details>;
}
