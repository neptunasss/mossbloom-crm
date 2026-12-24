# Progress

## Done (2026-12-23)
1. **B2B orders** — mirrored from the `PAJAMOS <year>` tab (`TIPAS = B2B ORDER`) every 15 min. Root causes of disappearing orders: revenue came from a list hardcoded in the source (ended 17 June) that was re-applied on every dashboard load, and before the Railway volume existed every deploy wiped manual entries.
2. **Stores** — bloom.lt, mossbloom.dk/.de/.nl/.fr defined once in `public/js/stores.js`.
3. **Dashboard** — all figures come from `server/services/ledger.js`. Expense sync fixed (amounts ≥ €1,000 were read 1000× too small; identical rows were merged).
4. **Customer inbox** ("Laiškai") — IMAP/SMTP, separate from outreach.
5. **Telegram** — new-email notifications (per mailbox switch, hide automated mail).
6. **Užduotys** — the page was blank because its HTML sat outside `<main>`. Links to store/customer/order/email/deal, reminders.

Tests: `npm test` (mail server and Telegram are faked).

## Financial reporting (2026-12-24)
The sheet is the whole company (MB Sydzei). Only attributed expenses count.
- `server/services/classification.js`: manual choice > rule > default. Defaults: SAMANOS, RĖMAI, KLIJAI = materials; ALGA (not "ALGA SAU") and SODRA = operating; LEMODUS = other business; everything else unclassified.
- Sheet column D is `SF` = invoice received (not payment or VAT status).
- Estimated profit = revenue without VAT × margin (65%, per product/order override) − attributed operating expenses. Cash flow = received − attributed payments.
- Manual expenses duplicating a sheet row (same date and amount) are not counted.
- Operating expenses are taken as paid; input VAT is not deducted (not recorded).

## Database migrations (`server/migrations.js`, backup `backups/pre-migration-*.db` first)
001 job_runs · 002 b2b_orders canonical (old entries adopted, kept) · 003 sheet-mirror columns · 004 inbox tables · 005 todo links · 006 expense classification, rules, margin overrides

## Rules in the figures
- Received = WooCommerce completed/processing minus refunds, B2B rows in the sheet, won deals not already in the sheet, manual income. On-hold/pending and unpaid CRM B2B orders are shown as outstanding, not revenue.
- VAT: WooCommerce order tax when recorded, otherwise 21% included; B2B 21% included (editable per order with `vat_rate`).

## Waiting on the owner
- Stop the Hostinger filter moving bloom.lt mail to `INBOX.Notifications` if unwanted (the CRM reads that folder meanwhile).
- Confirm B2B/export VAT (e.g. Danish B2B may be 0%).
- Classify the unclassified expenses (Apskaita → Išlaidų priskyrimas): ads, shipping, fuel, services, VMI, PVM, KITA.

## Not done / limits
- All five stores, mailboxes and Telegram are configured (2026-12-23).
- Product sales statistics on the Products page match only LT and DK product names.
- Spam and trash folders are not shown in the CRM.

## Next
Confirm the assumptions above, then the visual redesign.
