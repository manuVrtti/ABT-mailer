import Link from "next/link";
import { Inbox } from "lucide-react";
import { db } from "@/lib/db";
import { Badge, Button, Card, EmptyState, PageHeader, SectionHeader } from "@/components/ui";
import { currentPermissions } from "@/server/access/permissions";
import { intelligenceAccess } from "@/server/mail-intelligence/access";
import { allowedInboxAddresses } from "@/server/mail-intelligence/seeds";
import { googleConfigured } from "@/server/inbox-check/google";
import { aiConfigured } from "@/server/inbox-check/openai";
import { optimizationReady } from "@/server/mail-intelligence/optimize";
import { AutomaticPlacement } from "./_automatic";
import { StudioBrief } from "./_brief";
import { designs, templateLibrary } from "@/lib/mail-intelligence/design";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Mail Intelligence" };

export default async function MailIntelligencePage() {
  const { user, senders } = await intelligenceAccess("read");
  const canEdit = (await currentPermissions()).has("campaigns.manage");
  const allowlist = allowedInboxAddresses();
  const [projects, inboxes] = await Promise.all([
    db.mailIntelligenceProject.findMany({ orderBy: { updatedAt: "desc" }, take: 50,
      select: { id: true, name: true, updatedAt: true, _count: { select: { inboxChecks: true } } } }),
    db.inboxSeed.findMany({ where: { disconnectedAt: null, email: { in: allowlist } },
      select: { id: true, email: true, lastError: true }, orderBy: { email: "asc" } }),
  ]);
  return <div className="mx-auto max-w-6xl">
    <PageHeader icon={Inbox} title="Mail Intelligence"
      description="Design Klymb campaigns, validate the email and measure where it lands in your test Gmail accounts."
      actions={<Button as="a" href="/marketing/inbox-check" variant="secondary">Inbox Check history</Button>} />
    <div className="grid items-start gap-5 lg:grid-cols-[1.1fr_0.9fr]">
      <div className="min-w-0 space-y-5">
        {canEdit && <AutomaticPlacement senders={senders} connected={inboxes.filter((inbox) => !inbox.lastError).length} configured={optimizationReady()} />}
        {canEdit && <StudioBrief aiReady={aiConfigured()} />}
        <section>
          <SectionHeader title="Campaign projects" />
          {projects.length === 0
            ? <EmptyState title="No campaign projects" description="Start with a brief or open a blank template." />
            : <Card className="divide-y divide-border py-0">
              {projects.map((project) => <Link key={project.id} href={`/marketing/mail-intelligence/${project.id}`}
                className="flex items-center justify-between gap-3 py-3 text-sm hover:text-[#83050B] dark:hover:text-[#FF8177]">
                <span><span className="block font-medium">{project.name}</span>
                  <span className="text-xs text-muted-foreground">{project.updatedAt.toLocaleDateString("en-IN")}</span></span>
                <Badge>{project._count.inboxChecks} test runs</Badge>
              </Link>)}
            </Card>}
        </section>
      </div>
      <div className="min-w-0 space-y-5">
        <Card>
          <SectionHeader title="Template library" />
          <div className="space-y-3">
            {designs.map((style) => <div key={style} className="grid grid-cols-[76px_1fr] items-center gap-3">
              <div aria-hidden className="overflow-hidden rounded border border-[#e6d9d9] bg-white p-2">
                <div className={`mb-1 h-2 rounded-sm ${style === "premium" ? "bg-[#83050B]" : "bg-[#f3dada]"}`} />
                <div className="h-[2px] w-full bg-[#221c1c]" /><div className="my-1 h-[2px] w-3/4 bg-[#c5aeae]" />
                <div className={`h-1 w-1/3 ${style === "premium" ? "bg-[#FF8177]" : "bg-[#83050B]"}`} />
              </div>
              <div><h3 className="text-sm font-medium">{templateLibrary[style].name}</h3>
                <p className="text-xs text-muted-foreground">{templateLibrary[style].description}</p></div>
            </div>)}
          </div>
        </Card>
        <Card>
          <SectionHeader title="Approved test inboxes" actions={user.role === "ADMIN" && googleConfigured() &&
            process.env.MAIL_INTELLIGENCE_TOKEN_KEY && allowlist.length
            ? <a href="/api/inbox-check/google/start" className="text-sm underline underline-offset-4">Connect Gmail</a> : undefined} />
          {inboxes.length ? <ul className="space-y-2">
            {inboxes.map((inbox) => <li key={inbox.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="break-all">{inbox.email}</span>
              <Badge tone={inbox.lastError ? "warning" : "success"}>{inbox.lastError ? "Reconnect" : "Connected"}</Badge>
            </li>)}
          </ul> : <p className="text-sm text-muted-foreground">Connect at least one allowlisted Gmail account to run placement tests.</p>}
          {user.role === "ADMIN" && <Link href="/marketing/inbox-check" className="mt-3 inline-flex text-sm underline underline-offset-4">Manage connections</Link>}
        </Card>
      </div>
    </div>
  </div>;
}
