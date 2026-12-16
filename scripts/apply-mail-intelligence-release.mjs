import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import pg from "pg";

const migrationName = "20261216000000_mail_intelligence";
const productionEndpointHash = "618d494aa45be7b2521ddef935c3bfb7b0ab187946e97367fca785004848e9a8";
const schemaCheck = `
  WITH expected(table_name, column_name) AS (VALUES
    ('campaigns', 'intelligence_approval_hash'),
    ('campaigns', 'intelligence_approved_at'),
    ('campaigns', 'intelligence_approved_by_id'),
    ('campaigns', 'intelligence_plain_text'),
    ('campaigns', 'intelligence_project_id'),
    ('inbox_seeds', 'disconnected_at'),
    ('inbox_checks', 'project_id'),
    ('inbox_checks', 'tracking_mode'),
    ('inbox_checks', 'last_polled_at'),
    ('inbox_check_results', 'received_evidence'),
    ('inbox_check_results', 'email_job_id'),
    ('mail_intelligence_projects', 'intake_request_key'),
    ('mail_intelligence_optimizations', 'recommended_variant'),
    ('mail_intelligence_optimizations', 'worker_lease_until')
  )
  SELECT NOT EXISTS (
    SELECT 1 FROM expected
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns AS column_info
      WHERE column_info.table_schema = 'public'
        AND column_info.table_name = expected.table_name
        AND column_info.column_name = expected.column_name
    )
  ) AS ready`;

function productionConnection(env) {
  if (env.VERCEL_ENV !== "production") throw new Error("Mail Intelligence release requires the production Vercel target.");
  if (!env.DIRECT_URL || !env.DATABASE_URL) throw new Error("Production DIRECT_URL and DATABASE_URL are required.");

  const direct = new URL(env.DIRECT_URL);
  const runtime = new URL(env.DATABASE_URL);
  const [endpoint] = direct.hostname.split(".");
  const [runtimeEndpoint] = runtime.hostname.split(".");
  const endpointHash = createHash("sha256").update(endpoint).digest("hex");
  if (!direct.hostname.endsWith(".neon.tech") || endpointHash !== productionEndpointHash
    || runtime.hostname.replace(/-pooler(?=\.)/, "") !== direct.hostname
    || runtimeEndpoint.replace(/-pooler$/, "") !== endpoint
    || direct.pathname !== runtime.pathname || direct.pathname === "/") {
    throw new Error("The configured database endpoints do not match the confirmed Mailer production database.");
  }
  return direct.toString();
}

async function release() {
  const client = new pg.Client({
    connectionString: productionConnection(process.env),
    connectionTimeoutMillis: 15_000,
  });
  let needsRecording = false;
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '45s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [migrationName]);
    const status = await client.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS tracked");
    if (status.rows[0].tracked) {
      const migration = await client.query(
        "SELECT 1 FROM public._prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
        [migrationName],
      );
      needsRecording = migration.rowCount === 0;
    }
    const before = await client.query(schemaCheck);
    if (!before.rows[0].ready) {
      const sql = await readFile(new URL(`../prisma/migrations/${migrationName}/migration.sql`, import.meta.url), "utf8");
      await client.query(sql);
      const after = await client.query(schemaCheck);
      if (!after.rows[0].ready) throw new Error("Mail Intelligence schema verification failed after migration.");
      console.log("Applied and verified the additive Mail Intelligence migration.");
    } else {
      console.log("Verified the existing Mail Intelligence schema.");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end().catch(() => {});
  }

  if (needsRecording) {
    const result = spawnSync(process.execPath, [
      "node_modules/prisma/build/index.js", "migrate", "resolve", "--applied", migrationName,
    ], { encoding: "utf8", timeout: 45_000 });
    if (result.status !== 0) throw new Error("The schema is ready, but Prisma could not record the applied production migration.");
    console.log("Recorded the Mail Intelligence migration in Prisma history.");
  }
}

if (process.env.MAIL_INTELLIGENCE_RELEASE_MIGRATE === "1") {
  try {
    await release();
    console.log("Mail Intelligence production schema ready.");
    const gmail = process.env.GOOGLE_INBOX_CLIENT_ID && process.env.GOOGLE_INBOX_CLIENT_SECRET
      && process.env.MAIL_INTELLIGENCE_TOKEN_KEY && process.env.MAIL_INTELLIGENCE_TEST_RECIPIENTS;
    const queue = process.env.QSTASH_TOKEN && process.env.QSTASH_CURRENT_SIGNING_KEY && process.env.QSTASH_NEXT_SIGNING_KEY;
    const openai = process.env.OPENAI_API_KEY;
    console.log(`Mail Intelligence setup: OpenAI ${openai ? "configured" : "required"}, Gmail ${gmail ? "configured" : "required"}, QStash ${queue ? "configured" : "required"}.`);
  } catch (error) {
    console.error("Mail Intelligence release halted:", String(error.message).replace(/postgres(?:ql)?:\/\/\S+/g, "[database URL]"));
    process.exitCode = 1;
  }
}
