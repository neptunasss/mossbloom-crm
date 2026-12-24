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

## Redesign, phase 1: shell and main dashboard (2026-12-24) — deployed 2026-12-24

Done:
- Design system `public/css/theme.css` (dark forest/lime, Geist, tabular numerals). Shell in `public/js/shell.js`:
  grouped collapsible sidebar, Ctrl+K palette, notifications, period and store filters. Preferences are
  stored in `settings.ui_prefs` (no migration).
- Dashboard `public/js/home.js` + `GET /api/dashboard` (`server/services/dashboard.js`), all from the ledger.
  ECharts, topojson and world-atlas load from jsDelivr.
- The old "Dashboard" page is now "Apskaita". Its yearly target comes from the same setting.

Findings:
- "Zero revenue / zero orders" is real data: the last paid Mossbloom sale is 2026-11-30. December sheet
  income is other businesses only. The dashboard now says so and defaults to "this year".
- bloom.lt orders without a country and all B2B sales count as Lithuania (owner's rule).
- No B2B records for 2025, so there is no seasonal forecast and year-on-year comparisons are incomplete.
- Most inbound mail without a reply is not from customers; the dashboard counts only known contacts.

## Redesign, pass 2 (2026-12-24) — deployed

Done:
- Dashboard split into Apžvalga, Rinkos ir klientai, Tendencijos, Pelningumas. New analytics in
  `server/services/dashboard-analytics.js` (history, rolling 30/90, heatmap, customers, data quality).
- Profit and cash flow are flagged incomplete while expenses are unclassified; bulk assignment by sheet
  TIPAS or by selected rows from the dashboard. A rule never overrides a manual choice.
- Charts use straight lines; unfinished periods are marked.
- Dark design on every page and the sign-in screen. Orders, deals and products labels translated.

Checks: cash flow counts received money only (paid orders, sheet B2B payments, manual income).
December 2026 has no B2B payment row in PAJAMOS 2026; the December work was paid in November.

Left: Outreach pages and the sign-in text are still in English; phone layout not checked. Later:
store pages, inbox, orders/production, B2B pipeline, tasks/calendar, light theme.

## Redesign, pass 3 — restraint (2026-12-24) — deployed
Feedback: pass 2 (gradients, glows, green tint, many cards and icons) looked generic.
- Neutral charcoal surfaces, one muted lime accent, weights 300–500, no gradients or glows.
- Overview: one summary block with a dominant revenue figure; sections divided by rules, not cards; markets as a table with one line for markets without sales; no sparklines or heading icons.
- Same neutrals on the other pages and login. Front-end only; calculations and integrations unchanged.
- Checked locally at 1920×1080 and 1366×768; phone layout not checked. Tests 27/27.

## Redesign, pass 4 — structured cards (2026-12-24) — not deployed
Feedback: pass 3 was too flat and looked unfinished. Direction: the Cravo reference.
- Specified surfaces (#0C1011 / #101516 / #141A1C / #1A2224 / #293335), accent #B5E784, 14px radius, soft shadows, no card gradients.
- Four KPI cards, a secondary metrics strip, revenue panel with fill and light glow, target bar gauge, market cards, work and insight panels; larger sidebar items with a lime active edge.
- Front-end only. Checked locally at 1440px and 1920px; phone layout not checked. Tests 27/27.
