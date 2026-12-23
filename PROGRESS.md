# Progress

## Done (2026-12-23)
1. **B2B orders** — mirrored from the `PAJAMOS <year>` tab (`TIPAS = B2B ORDER`) every 15 min. Root causes of disappearing orders: revenue came from a list hardcoded in the source (ended 17 June) that was re-applied on every dashboard load, and before the Railway volume existed every deploy wiped manual entries.
2. **Stores** — bloom.lt, mossbloom.dk/.de/.nl/.fr defined once in `public/js/stores.js`.
3. **Dashboard** — all figures come from `server/services/ledger.js`. Expense sync fixed (amounts ≥ €1,000 were read 1000× too small; identical rows were merged).
4. **Customer inbox** ("Laiškai") — IMAP/SMTP, separate from outreach.
5. **Telegram** — new-email notifications (per mailbox switch, hide automated mail).
6. **Užduotys** — the page was blank because its HTML sat outside `<main>`. Links to store/customer/order/email/deal, reminders.

Tests: `npm test` (mail server and Telegram are faked).

## Database migrations (`server/migrations.js`, backup `backups/pre-migration-*.db` first)
001 job_runs · 002 b2b_orders canonical (old entries adopted, kept) · 003 sheet-mirror columns · 004 inbox tables · 005 todo links

## Rules in the figures
- Received = WooCommerce completed/processing minus refunds, B2B rows in the sheet, won deals not already in the sheet, manual income. On-hold/pending and unpaid CRM B2B orders are shown as outstanding, not revenue.
- VAT: WooCommerce order tax when recorded, otherwise 21% included; B2B 21% included (editable per order with `vat_rate`).
- Net profit = revenue without VAT − expenses (PVM payments to the state are not counted as an expense).

## Waiting on the owner
- Railway variables: `MOSSBLOOM_NL_URL/KEY/SECRET`, `MOSSBLOOM_FR_URL/KEY/SECRET`, five `*_MAIL_PASSWORD`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
- Confirm: B2B/export VAT (e.g. Danish B2B may be 0%); whether expenses for PROMILESS / LEMODUS / other brands belong in Mossbloom profit (their sales are not counted); whether `KITA` transfers are real expenses; Facebook ads → bloom.lt and Google ads → mossbloom.dk allocation.

## Not done / limits
- Inbox has not yet connected to the real mailboxes (no passwords).
- Product sales statistics on the Products page match only LT and DK product names.
- Spam and trash folders are not shown in the CRM.

## Next
Verify NL/FR sync and the five mailboxes once credentials are set, then the visual redesign.
