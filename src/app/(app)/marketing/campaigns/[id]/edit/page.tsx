import Link from "next/link";
import { plainTextSource } from "@/lib/plain-text-email";
import { notFound, redirect } from "next/navigation";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Circle,
  Mail,
  Users,
  Type,
  Palette,
  Pencil,
  X,
} from "lucide-react";
import { CampaignStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { getServerEnv } from "@/lib/env";
import { Card, Badge, Button, Input } from "@/components/ui";
import {
  updateCampaignName,
  updateCampaignSender,
  updateCampaignAudience,
  updateCampaignSubject,
  updateCampaignDesign,
} from "../../actions";
import { IntelligenceApproval } from "./_intelligence-approval";
import { hasIntelligenceApproval } from "@/server/mail-intelligence/approval";
import { ActionsPanel } from "../_actions-panel";
import { RecipientsPicker } from "./_recipients-picker";
import { DesignStudio } from "./_design-studio";
import { campaignAudienceSummary, campaignListIds, countListsAudience } from "@/server/campaigns/audience";
import { contactListWhere, currentScope, requireVisible, templateWhere } from "@/server/access/scope";
import { requirePermission } from "@/server/access/permissions";

export const dynamic = "force-dynamic";
// Launch server action runs here; the launcher self-limits to ~40s.
// Launching refreshes live Klymb lists before the fan-out starts.
export const maxDuration = 120;
export const metadata = { title: "Edit campaign" };

type OpenSection = "sender" | "recipients" | "subject" | "design" | null;

export default async function CampaignEditPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { open?: string; senderError?: string };
}) {
  const user = await requirePermission("campaigns.manage");
  const campaign = await db.campaign.findUnique({
    where: { id: params.id },
    include: {
      template: { select: { id: true, name: true, category: true, html: true } },
      segment: { select: { id: true, name: true, audienceSize: true, rules: true } },
      list: { select: { id: true, name: true, _count: { select: { members: true } } } },
    },
  });
  if (!campaign) notFound();
  requireVisible(await currentScope(), campaign.fromEmail);
  if (campaign.status !== CampaignStatus.DRAFT) {
    redirect(`/marketing/campaigns/${campaign.id}`);
  }

  const studioApproved = hasIntelligenceApproval(campaign, campaign.customHtml ?? campaign.template?.html, campaign.segment?.rules);
  const open = normalizeOpen(searchParams.open);

  const listIds = campaignListIds(campaign);
  const [selectedLists, listsAudience, summary] = await Promise.all([
    listIds.length > 0
      ? db.contactList.findMany({ where: { id: { in: listIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    countListsAudience(listIds),
    campaignAudienceSummary(campaign.id),
  ]);
  // Preserve the order the user picked them in.
  selectedLists.sort((a, b) => listIds.indexOf(a.id) - listIds.indexOf(b.id));

  const senderReady = Boolean(campaign.fromName && campaign.fromEmail);
  const recipientsReady = Boolean(campaign.segmentId || selectedLists.length > 0);
  const subjectReady = Boolean(campaign.subject.trim().length > 0);
  const designReady = Boolean(campaign.templateId || campaign.customHtml);
  const allReady = senderReady && recipientsReady && subjectReady && designReady;

  const audienceSize = selectedLists.length > 0 ? listsAudience : campaign.segment?.audienceSize ?? null;

  return (
    <div className="space-y-6">
      {/* Sticky page header — back arrow, editable campaign name, status, send controls. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/marketing/campaigns"
            className="grid h-9 w-9 place-items-center rounded-full border border-border/60 bg-white text-muted-foreground hover:text-foreground dark:bg-slate-900"
            aria-label="Back to campaigns"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <NameEditor id={campaign.id} name={campaign.name} editing={open === null && searchParams.open === "name"} />
          <Badge tone="muted">Draft</Badge>
        </div>
      </div>

      {/* Four editable sections. */}
      <div className="space-y-3">
        <SenderSection
          open={open === "sender"}
          campaign={campaign}
          ready={senderReady}
          error={searchParams.senderError?.slice(0, 300)}
        />
        <RecipientsSection
          open={open === "recipients"}
          campaign={campaign}
          selectedLists={selectedLists}
          listsAudience={listsAudience}
          ready={recipientsReady}
        />
        <SubjectSection open={open === "subject"} campaign={campaign} ready={subjectReady} />
        <DesignSection open={open === "design"} campaign={campaign} ready={designReady} />
      </div>

      {/* Send / schedule footer — always visible; controls disabled until all sections are ready. */}
      <div className="mt-4 space-y-4">
        {campaign.intelligenceProjectId && <IntelligenceApproval campaignId={campaign.id}
          projectId={campaign.intelligenceProjectId} approved={studioApproved} canApprove={allReady && user.role === "ADMIN"} />}
        {allReady ? (
          <ActionsPanel
            id={campaign.id}
            status={campaign.status}
            audienceSize={audienceSize}
            audienceTypes={summary.types}
            klymbLists={summary.klymbLists}
            studio={!!campaign.intelligenceProjectId}
            productionApproved={studioApproved}
          />
        ) : (
          <Card className="border-dashed">
            <div className="text-sm font-semibold">Almost there</div>
            <div className="mt-1 text-xs text-muted-foreground">
              Fill in every section above to unlock <b>Send test</b> and <b>Schedule / Send now</b>.
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

function normalizeOpen(v: string | undefined): OpenSection {
  if (v === "sender" || v === "recipients" || v === "subject" || v === "design") return v;
  return null;
}

// ---------------------------------------------------------------------------
// Campaign name — inline pencil that flips to an inline form.
// ---------------------------------------------------------------------------

function NameEditor({ id, name, editing }: { id: string; name: string; editing: boolean }) {
  if (!editing) {
    return (
      <div className="flex items-center gap-2">
        <h1 className="text-xl font-semibold md:text-2xl">{name}</h1>
        <Link
          href={`/marketing/campaigns/${id}/edit?open=name`}
          className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800"
          aria-label="Rename campaign"
        >
          <Pencil className="h-3.5 w-3.5" />
        </Link>
      </div>
    );
  }
  return (
    <form action={updateCampaignName} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <Input
        name="name"
        defaultValue={name}
        required
        maxLength={200}
        autoFocus
        className="min-w-[280px]"
      />
      <Button type="submit" variant="primary">
        Save
      </Button>
      <Button as="a" href={`/marketing/campaigns/${id}/edit`} variant="secondary">
        Cancel
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Section shell — status circle, title, description/summary, action button.
// ---------------------------------------------------------------------------

function SectionShell({
  ready,
  icon,
  title,
  description,
  cta,
  ctaHref,
  children,
  open,
  campaignId,
}: {
  ready: boolean;
  icon: React.ReactNode;
  title: string;
  description: React.ReactNode;
  cta: string;
  ctaHref: string;
  children?: React.ReactNode;
  open: boolean;
  campaignId: string;
}) {
  if (open) {
    return (
      <Card>
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <StatusDot ready={ready} />
            <div>
              <div className="flex items-center gap-2">
                <div className="text-emerald-600">{icon}</div>
                <div className="text-base font-semibold">{title}</div>
              </div>
              <div className="text-xs text-muted-foreground">{description}</div>
            </div>
          </div>
          <Link
            href={`/marketing/campaigns/${campaignId}/edit`}
            className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-slate-100 hover:text-foreground dark:hover:bg-slate-800"
            aria-label="Close section"
          >
            <X className="h-4 w-4" />
          </Link>
        </div>
        <div className="mt-2">{children}</div>
      </Card>
    );
  }
  return (
    <Link
      href={ctaHref}
      className="group block rounded-lg border border-border bg-card p-5 shadow-sm transition hover:border-emerald-300 hover:shadow-md"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <StatusDot ready={ready} />
          <div>
            <div className="flex items-center gap-2">
              <div className="text-slate-500 group-hover:text-emerald-600 dark:text-slate-400">{icon}</div>
              <div className="text-base font-semibold">{title}</div>
            </div>
            <div className="text-xs text-muted-foreground">{description}</div>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-white px-3 py-1.5 text-xs font-medium text-foreground shadow-sm group-hover:border-emerald-300 group-hover:text-emerald-700 dark:bg-slate-900">
          {cta}
          <ChevronRight className="h-3.5 w-3.5" />
        </span>
      </div>
    </Link>
  );
}

function StatusDot({ ready }: { ready: boolean }) {
  return ready ? (
    <span className="grid h-6 w-6 place-items-center rounded-full bg-emerald-500 text-white">
      <Check className="h-3.5 w-3.5" />
    </span>
  ) : (
    <span className="grid h-6 w-6 place-items-center rounded-full border-2 border-slate-300 text-transparent dark:border-slate-600">
      <Circle className="h-3 w-3" />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Sender section.
// ---------------------------------------------------------------------------

async function SenderSection({
  open,
  campaign,
  ready,
  error,
}: {
  open: boolean;
  campaign: { id: string; fromName: string; fromEmail: string; replyTo: string | null };
  ready: boolean;
  error?: string;
}) {
  // Every From address of every brand (Settings → Senders). Unverified ones are
  // labelled, not disabled: a disabled <option> is left out of the form post,
  // so a campaign already on one would submit no From address at all. Saving
  // an unverified sender is refused by the action with a message instead. The
  // campaign's current address is kept in the list even if it isn't
  // configured, so saving never changes it by surprise.
  // Only the brands this person may send as (all, for admins).
  const brands = (await currentScope()).brands;
  const options = brands.flatMap((b) =>
    b.fromAddresses.map((a) => ({ value: a, label: `${b.name} — ${a}`, verified: b.sesVerified })),
  );
  if (!options.some((o) => o.value === campaign.fromEmail.toLowerCase())) {
    options.unshift({ value: campaign.fromEmail, label: `${campaign.fromEmail} (not a configured sender)`, verified: false });
  }

  const summary = ready ? (
    <span>
      {campaign.fromName} &lt;{campaign.fromEmail}&gt;
      {campaign.replyTo ? ` · replies to ${campaign.replyTo}` : ""}
    </span>
  ) : (
    "Who is sending this email campaign?"
  );

  return (
    <SectionShell
      open={open}
      ready={ready}
      icon={<Mail className="h-4 w-4" />}
      title="Sender"
      description={summary}
      cta={ready ? "Change sender" : "Select sender"}
      ctaHref={`/marketing/campaigns/${campaign.id}/edit?open=sender`}
      campaignId={campaign.id}
    >
      <form action={updateCampaignSender} className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <input type="hidden" name="id" value={campaign.id} />
        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300 md:col-span-2">
            {error}
          </p>
        )}
        <div>
          <label htmlFor="fromName" className="text-xs font-medium">From name</label>
          <Input id="fromName" name="fromName" defaultValue={campaign.fromName} required maxLength={120} />
        </div>
        <div>
          <label htmlFor="fromEmail" className="text-xs font-medium">From email</label>
          <select
            id="fromEmail"
            name="fromEmail"
            defaultValue={options.find((o) => o.value === campaign.fromEmail.toLowerCase())?.value ?? campaign.fromEmail}
            required
            className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none transition-colors focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20"
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.verified ? o.label : `${o.label} — not verified in SES, can't send`}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Add brands and addresses in{" "}
            <Link href="/settings/senders" className="underline">
              Settings → Senders
            </Link>
            .
          </p>
        </div>
        <div className="md:col-span-2">
          <label htmlFor="replyTo" className="text-xs font-medium">Reply-to (optional)</label>
          <Input id="replyTo" name="replyTo" type="email" defaultValue={campaign.replyTo ?? ""} />
        </div>
        <div className="md:col-span-2 flex justify-end gap-2 pt-1">
          <Button as="a" href={`/marketing/campaigns/${campaign.id}/edit`} variant="secondary">
            Cancel
          </Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </SectionShell>
  );
}

// ---------------------------------------------------------------------------
// Recipients section.
// ---------------------------------------------------------------------------

async function RecipientsSection({
  open,
  campaign,
  selectedLists,
  listsAudience,
  ready,
}: {
  open: boolean;
  campaign: {
    id: string;
    segmentId: string | null;
    segment: { id: string; name: string; audienceSize: number | null } | null;
  };
  selectedLists: { id: string; name: string }[];
  listsAudience: number;
  ready: boolean;
}) {
  const [lists, segments] = open
    ? await Promise.all([
        db.contactList.findMany({
          where: contactListWhere(await currentScope()),
          orderBy: { createdAt: "desc" },
          select: { id: true, name: true, _count: { select: { members: true } } },
        }),
        db.segment.findMany({
          orderBy: { updatedAt: "desc" },
          select: { id: true, name: true, audienceSize: true, description: true },
        }),
      ])
    : [[], []];

  const summary = selectedLists.length > 0 ? (
    <span>
      {selectedLists.length === 1 ? "List" : "Lists"} ·{" "}
      <b className="font-semibold">{selectedLists.map((l) => l.name).join(", ")}</b> —{" "}
      {listsAudience.toLocaleString()} contact{listsAudience === 1 ? "" : "s"}
      {selectedLists.length > 1 ? " (duplicates removed)" : ""}
    </span>
  ) : campaign.segment ? (
    <span>
      Segment · <b className="font-semibold">{campaign.segment.name}</b>
      {campaign.segment.audienceSize != null
        ? ` — ~${campaign.segment.audienceSize.toLocaleString()} contacts`
        : ""}
    </span>
  ) : (
    "The people who receive your campaign"
  );

  return (
    <SectionShell
      open={open}
      ready={ready}
      icon={<Users className="h-4 w-4" />}
      title="Recipients"
      description={summary}
      cta={ready ? "Change recipients" : "Add recipients"}
      ctaHref={`/marketing/campaigns/${campaign.id}/edit?open=recipients`}
      campaignId={campaign.id}
    >
      {lists.length + segments.length === 0 ? (
        <div className="text-sm text-muted-foreground">
          No lists or segments yet.{" "}
          <Link href="/marketing/contacts/lists/new" className="text-emerald-600 underline underline-offset-4">
            Create a list
          </Link>{" "}
          or{" "}
          <Link href="/marketing/segments/new" className="text-emerald-600 underline underline-offset-4">
            create a segment
          </Link>
          .
        </div>
      ) : (
        <form action={updateCampaignAudience}>
          <RecipientsPicker
            campaignId={campaign.id}
            lists={lists.map((l) => ({ id: l.id, name: l.name, members: l._count.members }))}
            segments={segments}
            initialListIds={selectedLists.map((l) => l.id)}
            initialSegmentId={campaign.segmentId}
          />
        </form>
      )}
    </SectionShell>
  );
}

// ---------------------------------------------------------------------------
// Subject section.
// ---------------------------------------------------------------------------

function SubjectSection({
  open,
  campaign,
  ready,
}: {
  open: boolean;
  campaign: { id: string; subject: string; previewText: string | null };
  ready: boolean;
}) {
  const summary = ready ? (
    <span className="italic">&ldquo;{campaign.subject}&rdquo;</span>
  ) : (
    "Add a subject line for this campaign."
  );

  return (
    <SectionShell
      open={open}
      ready={ready}
      icon={<Type className="h-4 w-4" />}
      title="Subject"
      description={summary}
      cta={ready ? "Edit subject" : "Add subject"}
      ctaHref={`/marketing/campaigns/${campaign.id}/edit?open=subject`}
      campaignId={campaign.id}
    >
      <form action={updateCampaignSubject} className="space-y-3">
        <input type="hidden" name="id" value={campaign.id} />
        <div>
          <label htmlFor="subject" className="text-xs font-medium">Subject line</label>
          <Input
            id="subject"
            name="subject"
            required
            maxLength={300}
            defaultValue={campaign.subject}
            autoFocus
            placeholder="Registrations open for {{event_name}}"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Personalisation like <code>{"{{first_name}}"}</code> is replaced per recipient.
          </p>
        </div>
        <div>
          <label htmlFor="previewText" className="text-xs font-medium">Preview text (optional)</label>
          <Input
            id="previewText"
            name="previewText"
            maxLength={300}
            defaultValue={campaign.previewText ?? ""}
            placeholder="Shown next to the subject in Gmail, Outlook, etc."
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button as="a" href={`/marketing/campaigns/${campaign.id}/edit`} variant="secondary">
            Cancel
          </Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </SectionShell>
  );
}

// ---------------------------------------------------------------------------
// Design section.
// ---------------------------------------------------------------------------

async function DesignSection({
  open,
  campaign,
  ready,
}: {
  open: boolean;
  campaign: {
    id: string;
    templateId: string | null;
    customHtml: string | null;
    template: { id: string; name: string; category: string } | null;
  };
  ready: boolean;
}) {
  const templates = open
    ? await db.emailTemplate.findMany({
        where: templateWhere(await currentScope()),
        orderBy: { updatedAt: "desc" },
        select: { id: true, name: true, category: true, previewText: true, updatedAt: true, html: true },
      })
    : [];

  const summary = campaign.template ? (
    <span>
      Template · <b className="font-semibold">{campaign.template.name}</b> ({campaign.template.category})
    </span>
  ) : plainTextSource(campaign.customHtml) !== null ? (
    <span>
      <b className="font-semibold">Plain text</b> email for this campaign
    </span>
  ) : campaign.customHtml ? (
    <span>
      <b className="font-semibold">Custom HTML</b> design for this campaign
    </span>
  ) : (
    "Create your email content."
  );

  return (
    <SectionShell
      open={open}
      ready={ready}
      icon={<Palette className="h-4 w-4" />}
      title="Design"
      description={summary}
      cta={ready ? "Edit design" : "Start designing"}
      ctaHref={`/marketing/campaigns/${campaign.id}/edit?open=design`}
      campaignId={campaign.id}
    >
      <form action={updateCampaignDesign}>
        <DesignStudio
          campaignId={campaign.id}
          selectedTemplateId={campaign.templateId}
          initialHtml={campaign.customHtml}
          templates={templates.map((t) => ({
            id: t.id,
            name: t.name,
            category: t.category,
            previewText: t.previewText,
            updated: t.updatedAt.toISOString().slice(0, 10),
            html: t.html,
          }))}
        />
      </form>
    </SectionShell>
  );
}
