# Campaign inbox-placement check

Campaigns in this app are opt-in marketing messages. Gmail, Outlook and other
receivers decide whether they appear in Primary, Promotions, Junk or another
folder; no sender-side code can guarantee a Primary placement. The goal of
this check is to verify authentication, avoid preventable spam signals and
measure placement before a full launch.

## Before the first live campaign

1. Complete `docs/infra/ses-setup.md` and publish the DKIM, custom MAIL FROM,
   SPF and DMARC records in `docs/infra/dns-records.md`.
2. Run `npx tsx scripts/verify-ses.ts` with the production AWS environment.
3. Use only people who explicitly subscribed to the relevant ABTalks/Klymb
   updates. Never use purchased or scraped B2B lists.
4. Keep the From name/domain stable, use a monitored Reply-To address, and
   warm up a new domain with engaged recipients before increasing volume.

## Minimum five-inbox seed test

On a draft campaign, use **Five-inbox placement test**. Enter five or more
test addresses that the team can inspect. A useful baseline is:

| Inbox | Provider/account type | Delivered | Folder/tab | Authentication shows SPF/DKIM/DMARC pass | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 | Gmail consumer | | | | |
| 2 | Google Workspace | | | | |
| 3 | Outlook/Hotmail | | | | |
| 4 | Yahoo | | | | |
| 5 | iCloud or a target-company mailbox | | | | |

The placement test deliberately sends one independent, production-shaped
message per inbox: the real subject (no `[TEST]` prefix), preview text,
recipient-specific unsubscribe footer, RFC 8058 one-click unsubscribe headers,
UTM links, and both HTML and plain-text alternatives.

The visible footer opens the preference page. The `List-Unsubscribe` header
uses `/api/unsubscribe/one-click`, which accepts the receiver's signed-token
POST without requiring a login or a second confirmation.

Open each received message and record the folder/tab and authentication
results. Do not mark a message as spam to test the button; complaints damage
sender reputation. If a test lands in Junk, stop the launch and inspect the
headers, DNS alignment, SES reputation metrics, content and list quality.

## Content for ABTalks updates

- Send separate, accurately named campaigns for B2B signup updates,
  hackathons, webinars and meetups; choose only the relevant consented list.
- Use a specific, non-misleading subject and a short preview line. Avoid
  excessive punctuation, all-caps claims, link shorteners and image-only mail.
- Prefer useful editorial copy over a wall of buttons. Link to the ABTalks
  domain, and keep the visible link host aligned with the destination.
- Keep the automatic unsubscribe link. Removing it does not improve Primary
  placement and increases complaint risk.
- Judge changes by delivery, complaint, bounce and engagement trends over
  several sends—not by one seed account alone.
