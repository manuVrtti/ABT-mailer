# Data retention

Per-mail detail is kept for **7 days** (`MAIL_RETENTION_DAYS`), then deleted
by a nightly job. Campaign summaries are kept forever.

| Kept forever                                                                                                   | Deleted after 7 days                                         |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Campaigns and their counters (recipients, sent, delivered, bounced, complaints, opened, clicked, unsubscribed) | `email_jobs` (each mail)                                     |
| Contacts, lists, list members, segments                                                                        | `email_logs` (deleted with their job)                        |
| Templates, brands, users, permissions, audit logs                                                              | `email_events` (SES delivery / open / click / bounce events) |
| `suppressions`, `unsubscribe_tokens`                                                                           | `campaign_recipients` of finished campaigns                  |
| Personal-mail batches (`direct_sends`, `direct_send_rows`)                                                     | `import_row_errors` of finished imports                      |

Only finished mail is removed: a mail must be in a final status
(sent / delivered / bounced / complained / failed / skipped), and a campaign's
mail only once the campaign is completed, cancelled or failed. Queued mail and
running campaigns are never touched.

What older than 7 days no longer shows:

- the Logs page (per-mail history),
- Dashboard charts for those days (counted from per-mail rows; the campaign
  pages read the campaign counters and stay correct),
- conversions credited to those mails (rebuilt from per-mail rows).

Bounces and unsubscribes still protect people for good: they live in
`suppressions`.

## Nightly schedule

QStash dashboard → Schedules → Create:

- URL: `{NEXT_PUBLIC_APP_URL}/api/qstash/maintenance/prune`
- Method: `POST`
- Cron: `30 21 * * *` (03:00 IST)

The job deletes in batches of 5,000 and stops after 4 minutes; anything left
is picked up by the next run. The response lists how many rows went.

## One-off run

```bash
DATABASE_URL="<neon direct url>" npx tsx scripts/prune-old-mail.ts
```

Deletes make space reusable for new rows straight away (autovacuum). To also
shrink the storage figure Neon bills against, run in the Neon SQL Editor:

```sql
VACUUM FULL email_events;
VACUUM FULL email_jobs;
VACUUM FULL email_logs;
VACUUM FULL campaign_recipients;
```

`VACUUM FULL` locks each table while it runs (seconds to minutes): run it when
no campaign is sending.
