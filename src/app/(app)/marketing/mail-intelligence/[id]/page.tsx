import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { Badge, Card, PageHeader, SectionHeader } from "@/components/ui";
import { currentPermissions } from "@/server/access/permissions";
import { intelligenceAccess } from "@/server/mail-intelligence/access";
import { aiConfigured } from "@/server/inbox-check/openai";
import { briefSchema, variantsSchema } from "@/lib/mail-intelligence/design";
import { allowedInboxAddresses } from "@/server/mail-intelligence/seeds";
import { inspectDraft, sandboxPreview } from "@/server/mail-intelligence/validate";
import { observed, summarizePlacement } from "@/server/mail-intelligence/experiment";
import { StudioEditor, StopExperiment, UseRecommendation, WatchExperiments } from "./_editor";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "AI Campaign Studio" };

export default async function StudioProjectPage({ params }: { params: { id: string } }) {
  const { user, senders } = await intelligenceAccess("read");
  const canEdit = (await currentPermissions()).has("campaigns.manage");
  const [project, connected, campaigns] = await Promise.all([
    db.mailIntelligenceProject.findUnique({ where: { id: params.id }, include: {
      inboxChecks: { orderBy: { createdAt: "desc" }, take: 30,
        select: { id: true, name: true, createdAt: true, trackingMode: true, round: true, optimizationId: true,
          results: { select: { seedId: true, variantKey: true, placement: true } } } },
      optimizations: { orderBy: { createdAt: "desc" }, take: 10 },
    } }),
    db.inboxSeed.count({ where: { disconnectedAt: null, email: { in: allowedInboxAddresses() } } }),
    db.campaign.findMany({ where: { intelligenceProjectId: params.id }, orderBy: { createdAt: "desc" }, take: 15,
      select: { id: true, name: true, status: true, sentCount: true, deliveredCount: true, bouncedCount: true, complainedCount: true } }),
  ]);
  if (!project) notFound();
  const brief = briefSchema.parse(project.brief);
  const variants = variantsSchema.parse(project.variants);

  return <div className="mx-auto max-w-7xl">
    <Link href="/marketing/mail-intelligence" className="mb-3 inline-flex text-xs text-muted-foreground underline underline-offset-4">
      Mail Intelligence
    </Link>
    <PageHeader title={project.name} description={brief.audience} />
    <StudioEditor key={project.revision} projectId={project.id} revision={project.revision} brief={brief} initialVariants={variants}
      initialPreview={variants.map((variant) => ({ key: variant.key, html: sandboxPreview(variant.html), report: inspectDraft(variant).findings }))}
      canEdit={canEdit} aiReady={aiConfigured()} senders={senders} connected={connected}
      noTrackingReady={process.env.MAIL_INTELLIGENCE_NO_TRACKING_ENABLED === "true"} />

    {project.optimizations.some((run) => run.status === "RUNNING") && <WatchExperiments />}
    <section className="mt-6" id="history">
      <SectionHeader title="Placement history" />
      {project.inboxChecks.length ? <Card className="divide-y divide-border py-0">
        {project.inboxChecks.map((check) => {
          const keys = [...new Set(check.results.map((row) => row.variantKey))];
          const evidence = summarizePlacement(keys, check.results);
          const detected = check.results.filter((row) => observed(row.placement)).length;
          return <Link href={`/marketing/inbox-check/${check.id}`} key={check.id}
            className="flex flex-wrap items-center justify-between gap-2 py-3 hover:underline">
            <span className="text-sm font-medium">{check.name}</span>
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge tone="info">{detected}/{check.results.length} observed</Badge>
              {evidence.pairedCount}/{evidence.panelSize} paired inboxes · {check.trackingMode} · {check.createdAt.toLocaleDateString("en-IN")}
            </span>
          </Link>;
        })}
      </Card> : <Card className="text-sm text-muted-foreground">Saved placement runs will appear here.</Card>}
    </section>
    {project.optimizations.length > 0 && <section className="mt-6">
      <SectionHeader title="Controlled experiments" />
      <Card className="divide-y divide-border py-0">
        {project.optimizations.map((run) => <div key={run.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="text-sm">
            <strong>{run.variable === "auto" ? "Automatic placement test" : run.variable === "previewText" ? "Preview text" : run.variable[0]?.toUpperCase() + run.variable.slice(1)}</strong>
            <p className="text-xs text-muted-foreground">{run.error ?? `${project.inboxChecks.filter((check) => check.optimizationId === run.id).length} of ${run.maxRounds} rounds started`}</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge>{run.status.toLowerCase()}</Badge>
            {canEdit && run.status !== "RUNNING" && run.recommendedVariant !== null && <UseRecommendation id={run.id} />}
            {run.status === "RUNNING" && canEdit && (user.role === "ADMIN" || user.id === run.createdById)
              && <StopExperiment id={run.id} />}
          </div>
        </div>)}
      </Card>
    </section>}
    {campaigns.length > 0 && <section className="mt-6">
      <SectionHeader title="Campaigns and delivery history" />
      <Card className="divide-y divide-border py-0">
        {campaigns.map((campaign) => <Link key={campaign.id} href={`/marketing/campaigns/${campaign.id}`}
          className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm hover:underline">
          <span>{campaign.name}</span>
          <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge>{campaign.status.toLowerCase()}</Badge>
            {campaign.sentCount} sent · {campaign.deliveredCount} delivered · {campaign.bouncedCount} bounced · {campaign.complainedCount} complaints
          </span>
        </Link>)}
      </Card>
    </section>}
  </div>;
}
