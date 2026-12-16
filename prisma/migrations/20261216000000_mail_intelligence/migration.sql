-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "InboxPlacement" AS ENUM ('PENDING', 'PRIMARY', 'PROMOTIONS', 'UPDATES', 'SOCIAL', 'FORUMS', 'SPAM', 'NOT_FOUND', 'FAILED', 'INCONCLUSIVE', 'SUPPRESSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TYPE "InboxPlacement" ADD VALUE IF NOT EXISTS 'INCONCLUSIVE';
ALTER TYPE "InboxPlacement" ADD VALUE IF NOT EXISTS 'SUPPRESSED';

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "intelligence_approval_hash" TEXT,
ADD COLUMN     "intelligence_approved_at" TIMESTAMP(3),
ADD COLUMN     "intelligence_approved_by_id" TEXT,
ADD COLUMN     "intelligence_plain_text" TEXT,
ADD COLUMN     "intelligence_project_id" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "inbox_seeds" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "refresh_token" TEXT NOT NULL,
    "disconnected_at" TIMESTAMP(3),
    "connected_by_id" TEXT,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inbox_seeds_pkey" PRIMARY KEY ("id")
);

-- Also upgrade disposable databases that used the prototype through db push.
ALTER TABLE "inbox_seeds" ADD COLUMN IF NOT EXISTS "disconnected_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE IF NOT EXISTS "inbox_checks" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "campaign_id" TEXT,
    "from_email" TEXT NOT NULL,
    "from_name" TEXT NOT NULL,
    "reply_to" TEXT,
    "variants" JSONB NOT NULL,
    "ai_summary" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "project_id" TEXT,
    "optimization_id" TEXT,
    "round" INTEGER,
    "request_key" TEXT,
    "last_polled_at" TIMESTAMP(3),
    "tracking_mode" TEXT NOT NULL DEFAULT 'standard',

    CONSTRAINT "inbox_checks_pkey" PRIMARY KEY ("id")
);

-- Also upgrade disposable databases that used the prototype through db push.
ALTER TABLE "inbox_checks" ADD COLUMN IF NOT EXISTS "project_id" TEXT;
ALTER TABLE "inbox_checks" ADD COLUMN IF NOT EXISTS "optimization_id" TEXT;
ALTER TABLE "inbox_checks" ADD COLUMN IF NOT EXISTS "round" INTEGER;
ALTER TABLE "inbox_checks" ADD COLUMN IF NOT EXISTS "request_key" TEXT;
ALTER TABLE "inbox_checks" ADD COLUMN IF NOT EXISTS "last_polled_at" TIMESTAMP(3);
ALTER TABLE "inbox_checks" ADD COLUMN IF NOT EXISTS "tracking_mode" TEXT NOT NULL DEFAULT 'standard';

-- CreateTable
CREATE TABLE IF NOT EXISTS "inbox_check_results" (
    "id" TEXT NOT NULL,
    "check_id" TEXT NOT NULL,
    "seed_id" TEXT NOT NULL,
    "variant_key" TEXT NOT NULL,
    "marker" TEXT NOT NULL,
    "placement" "InboxPlacement" NOT NULL DEFAULT 'PENDING',
    "provider_message_id" TEXT,
    "error" TEXT,
    "sent_at" TIMESTAMP(3),
    "checked_at" TIMESTAMP(3),
    "email_job_id" TEXT,
    "received_evidence" JSONB,

    CONSTRAINT "inbox_check_results_pkey" PRIMARY KEY ("id")
);

-- Also upgrade disposable databases that used the prototype through db push.
ALTER TABLE "inbox_check_results" ADD COLUMN IF NOT EXISTS "email_job_id" TEXT;
ALTER TABLE "inbox_check_results" ADD COLUMN IF NOT EXISTS "received_evidence" JSONB;

-- CreateTable
CREATE TABLE "mail_intelligence_projects" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "brief" JSONB NOT NULL,
    "variants" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "intake_request_key" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_intelligence_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mail_intelligence_optimizations" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "baseline_check_id" TEXT NOT NULL,
    "request_key" TEXT NOT NULL,
    "variable" TEXT NOT NULL,
    "max_rounds" INTEGER NOT NULL DEFAULT 3,
    "next_round" INTEGER NOT NULL DEFAULT 1,
    "worker_lease_until" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "error" TEXT,
    "recommended_variant" JSONB,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_intelligence_optimizations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "inbox_seeds_email_key" ON "inbox_seeds"("email");

-- CreateIndex
CREATE UNIQUE INDEX "inbox_checks_request_key_key" ON "inbox_checks"("request_key");

-- CreateIndex
CREATE INDEX "inbox_checks_project_id_created_at_idx" ON "inbox_checks"("project_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "inbox_checks_created_at_idx" ON "inbox_checks"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inbox_checks_optimization_id_round_key" ON "inbox_checks"("optimization_id", "round");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "inbox_check_results_marker_key" ON "inbox_check_results"("marker");

-- CreateIndex
CREATE UNIQUE INDEX "inbox_check_results_email_job_id_key" ON "inbox_check_results"("email_job_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "inbox_check_results_check_id_seed_id_variant_key_key" ON "inbox_check_results"("check_id", "seed_id", "variant_key");

-- CreateIndex
CREATE UNIQUE INDEX "mail_intelligence_projects_intake_request_key_key" ON "mail_intelligence_projects"("intake_request_key");

-- CreateIndex
CREATE INDEX "mail_intelligence_projects_updated_at_idx" ON "mail_intelligence_projects"("updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "mail_intelligence_optimizations_request_key_key" ON "mail_intelligence_optimizations"("request_key");

-- CreateIndex
CREATE INDEX "mail_intelligence_optimizations_project_id_created_at_idx" ON "mail_intelligence_optimizations"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "campaigns_intelligence_project_id_idx" ON "campaigns"("intelligence_project_id");

-- AddForeignKey
ALTER TABLE "inbox_checks" ADD CONSTRAINT "inbox_checks_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "mail_intelligence_projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_checks" ADD CONSTRAINT "inbox_checks_optimization_id_fkey" FOREIGN KEY ("optimization_id") REFERENCES "mail_intelligence_optimizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_check_results" ADD CONSTRAINT "inbox_check_results_email_job_id_fkey" FOREIGN KEY ("email_job_id") REFERENCES "email_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "inbox_check_results" ADD CONSTRAINT "inbox_check_results_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "inbox_checks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "inbox_check_results" ADD CONSTRAINT "inbox_check_results_seed_id_fkey" FOREIGN KEY ("seed_id") REFERENCES "inbox_seeds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
ALTER TABLE "mail_intelligence_optimizations" ADD CONSTRAINT "mail_intelligence_optimizations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "mail_intelligence_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
