# Progress

## Bookkeeping automation, phase 2: invoice search (2027-01-01) — not deployed

### Completed
- "Ieškoti sąskaitų" searches the owner's private mailbox and info@bloom.lt (inbox, filtered folder, sent) for PDF attachments, 45 days either side of the month, both opened read-only. Runs in the background.
- Only PDFs that match a bank transaction are kept, apart from the customer inbox, visible to owner and accounting only.
- Matches by amount, party name and date, including two invoices paid together. Each shows its reason; confirm, reject, or upload a file by hand. Nothing goes to Drive.

### Database changes
- Migration 020: `bank_documents`, `bank_matches`. New dependency: `unpdf` (PDF text).

### Test results
- `npm test`: 92 pass, 0 fail, with invented PDFs and a stand-in mail server. No real mailbox has been searched.

### Known blockers
- `ACCOUNTING_MAIL_USER` must be set in Railway. The password is taken from the warm-up recipient with that address (already saved), or from `ACCOUNTING_MAIL_PASSWORD`.
- Scanned PDFs and photos have no text and are not matched. Invoices behind download links are not fetched.

## Fix: pages could not scroll (2027-01-01) — deployed 2027-01-01

- Apskaita, Gamyba, Produktai, Kainodara, B2B, Parduotuvės and Buhalterija were cut off at the bottom of the window (found on the live Buhalterija page). All pages now scroll; checked in the preview at 1280×500 and 375×600.
- Unsent ticks, categories and notes in Buhalterija now survive a page reload.
- `npm test`: 86 pass, 0 fail. No database change.

## Bookkeeping automation: writing approved rows to the sheet (2027-01-01) — deployed 2027-01-01

### Completed
- Transactions missing from the spreadsheet are listed with a suggested category and note (from earlier approvals and sheet notes; none where unknown). The categories are the sheet's own dropdown values.
- After approval they are added below the last entry of PAJAMOS/IŠLAIDOS of that year: date, amount, category, note. The SF checkbox is never set. The sheet is re-read just before writing and every written transaction is registered, so nothing is added twice.

### Database changes
- Migration 019: `bank_sheet_writes`.

### Test results
- `npm test`: 86 pass, 0 fail. The approval screen was used in the preview against an invented spreadsheet; the real spreadsheet has not been written to.

### Deployment status
Deployed after a backup. The live server reads the dropdown values (11 income, 14 expense categories).

### Known blockers
- The service account needs Editor access to the spreadsheet.

## Bookkeeping automation, phase 1: statement import (2027-01-01) — deployed 2027-01-01

### What the existing bookkeeping looks like (read only)
- Drive `MB SYDZEI`: SUTARTYS, PARAMOS DOKUMENTAI, PAJAMOS, MAKECOMMERCE KOMISINIAI, IŠLAIDOS (year / YYYY-MM), and the yearly workbooks. No BUHALTERIJA 2027 yet.
- Invoices are named by date (`2026-11-24.pdf`, a second one `(2)`), recurring suppliers by name (`BITE.pdf`, `KURAS.pdf`, `GOOGLE-ADS.pdf`), with subfolders such as SIUNTIMO IŠLAIDOS and PREKĖS (LEMODUS.LT).
- Workbook: SUVESTINĖ, PAJAMOS, IŠLAIDOS; columns date, SUMA, TIPAS (dropdown), SF, PASTABA. SF appears to mean "invoice filed": to be confirmed.

### Completed
- Buhalterija page (owner and accounting only): import a CSV or XLSX statement, repeat imports add nothing, rows that cannot be used are listed, balances are checked where the statement has them.
- Each transaction is compared with the spreadsheet (same direction and amount, within 3 days, one to one), showing its category and SF; spreadsheet rows missing from the statement are listed. Nothing is written to Drive or Sheets. The original file is kept in `/data/bookkeeping`.

### Database changes
- Migration 018: `bank_imports`, `bank_transactions`.

### Test results
- `npm test`: 83 pass, 0 fail. Screen checked in the preview at 1440 and 375 px with an invented statement.

### Deployment status
Deployed after a backup; integrity ok, record counts unchanged. The live server reads the spreadsheet (November 2026: 16 income and 32 expense rows). The CRM reads one workbook (GOOGLE_SHEET_ID, now holding the 2026 tabs): a separate 2027 workbook needs the sync changed first, or 2027 entries will not be seen.

### Known blockers / not done
- No real Revolut CSV export seen yet: column names are written from knowledge of the format. PDF statements are not read.
- November 2026 validation waits for that export.
- Drive upload will need the owner's own Google consent (OAuth): a service account cannot store files in a personal Drive. Sheets write needs edit access.
- Personal mailbox search needs its credentials added to Railway by the owner.
- Next: phase 2, invoice discovery in mail.

## Operational upgrade, phase 5: staff roles and handover (2026-12-28) — deployed 2026-12-28

### Completed
- Five roles (Savininkas, Vadovas, Gamybos darbuotojas, Klientų aptarnavimas, Buhalterija), enforced on the server for every signed-in request; anything not granted is refused. Menus, search and the dashboard row show only what the role can open.
- "Darbuotojai ir teisės" (owner only): add a person, change role, set a temporary password, disable (signs them out at once). The existing login becomes the owner.
- Expense attachments are hidden from roles without accounting.
- Handover documents in Lithuanian: `docs/naudojimas.md`, `docs/priklausomybes.md`, `docs/atkurimas.md`, `docs/perdavimas.md`; `scripts/reset-password.js` for a locked-out owner.

### Database changes
- Migration 017: `users.role`, `users.name`, `users.active`.

### Test results
- `npm test`: 78 pass, 0 fail. Production, support and accounting logins clicked through every menu page in the preview with no refused requests.

### Deployment status
Deployed after a backup. Migration 017 applied; the one existing login is the active owner; integrity ok and record counts unchanged.

### Known blockers
- Restore and file-backup steps are written but not rehearsed. Uploaded files have no automatic backup, and all database copies sit on the same volume.
- The account-owner column in `docs/priklausomybes.md` is for the owner to fill in.

## Operational upgrade, phase 2: dashboard actions (2026-12-28) — deployed 2026-12-28

### Completed
- Apžvalga opens with a row of counts for what needs doing: replies, new business inquiries, outstanding quotations, reminders and tasks, orders waiting for production, deadlines, payments, unclassified expenses, integration failures. Empty groups are named in one line.
- Each count lists its records; a record opens directly and the group opens its filtered page. The period filter does not apply; the channel filter does.
- Replaces the "Šiandienos darbai" card, which covered part of the same ground. The rest of the dashboard is unchanged.

### Database changes
- None.

### Test results
- `npm test`: 76 pass, 0 fail. Every group and record link clicked through on invented data at 1440 px; layout checked at 375 px. Unclassified expenses and integration failures were empty there, so their links were not clicked.

### Deployment status
Deployed after a backup. Built against a copy of production data: 141 replies awaited, 87 business inquiries, 339 unclassified expenses; other groups empty.

## Operational upgrade, phase 2: Parduotuvės and monitoring (2026-12-28) — deployed 2026-12-28

### Completed
- Parduotuvės page: seven markets (mossbloom.se added, not connected). Website, WooCommerce API, order sync, email and mail sync each have their own state; GA4, Search Console, Google Ads and Merchant Center show as not connected. Missing environment variable names are listed, never values.
- Website checks every 5 minutes; a Telegram alert after 3 failures in a row. A domain that is not configured and has never answered raises no alert.
- Shop lists in the page come from public/js/stores.js, so a new shop is added there.

### Database changes
- 016_site_checks: site_checks. A backup is taken first.

### Test results
- `npm test`: 74 pass, 0 fail. Checked in the browser at 1440 and 375 px. From the local preview, lt, dk, de, nl, fr and lv websites answered; mossbloom.se did not.

### Still to do
- Recovery is not announced, only failure (once a day while it lasts).
- Mail signatures and Kainodara texts for Swedish are unchecked or absent.

### Deployment status
Deployed after a backup; migration 016 applied; integrity ok, existing row counts unchanged. First live check: six websites answered; mossbloom.se does not resolve (no alert).

## Operational upgrade, phase 2: Užsakymai, Užduotys, Klientai (2026-12-28) — deployed 2026-12-28

### Completed
- Užsakymai: real pages of 50, date, payment, production and delivery filters, payment and Gamyba columns; phone layout.
- Užduotys: assignee (free text) and filter, daily/weekly/monthly repeats, reminder lead time, B2B link, clickable links to opportunity, email and client.
- Klientai: segments, country filter, one profile (orders, B2B payments and projects, quotations, emails, tasks, notes, outstanding), also opened from Užsakymai and Laiškai.
- Duplicate review: suggestions only; merging is confirmed by a person, keeps the removed record in client_merges and keeps its address linked.

### Database changes
- 015_tasks_and_clients: todos.assignee/repeat/remind_days/next_id, clients.alt_emails, client_merges, client_not_duplicates. A backup is taken first.

### Test results
- `npm test`: 72 pass, 0 fail. Checked in the browser on invented data at 1440 and 375 px.

### Still to do
- Assignees are names, not user accounts; accounts and roles come with exit readiness.
- Undoing a merge is manual (the removed record is stored).
- Delivery status is known only for orders that have a Gamyba card.

### Deployment status
Deployed after a backup; migration 015 applied; integrity ok, existing row counts unchanged.

## Operational upgrade, phase 2: B2B (2026-12-28) — deployed 2026-12-28

### Completed
- 13 stages from new enquiry to finished or lost, shown as groups; payment and Gamyba status are kept separately and shown on each card.
- Opportunity panel: contact, company, project, dimensions, requirements, original enquiry, amounts, expected cost and contribution, deposit, money received, follow-up date, linked quotations, emails, files, tasks and history.
- A follow-up date is one task, so task reminders apply. Lost needs a reason.
- Quotation from an opportunity stays linked; sending or accepting it moves the stage forward.
- "Perduoti į gamybą" makes one Gamyba card after acceptance, and no order or money record.
- An email turned into an opportunity keeps its thread and text.

### Revenue rule
- Only "Užbaigta" with the full amount received counts as won. Existing won deals were set to finished and paid, so past figures do not change.
- Deposits are not counted as income here; the Google Sheet remains the record of money received.

### Database changes
- 014_b2b_workspace: new columns on custom_deals, deal_events. A backup is taken first.

### Test results
- `npm test`: 68 pass, 0 fail. Checked in the browser on invented data at 1440 and 375 px.

### Still to do
- Orders coming from the sheet stay in Užsakymai and are not turned into opportunities. Follow-up reminders reach Telegram only if task reminders are switched on.

### Deployment status
Deployed after a backup; migration 014 applied; integrity ok, existing row counts unchanged. All 41 existing deals were leads with no amount and are now "Nauja užklausa".

## Operational upgrade, phase 2: Apskaita (2026-12-28) — deployed 2026-12-28

### Completed
- Seven tabs: financial summary, cash flow, income, expenses, unclassified expenses, VAT and taxes, monthly reports. Period and store choice shared; CSV per period and per month.
- Panels that repeated the dashboard (today, forecast, pipeline, latest orders, sources) are gone, with the code that fed them.
- Classification: bulk assign, preview of a rule before saving, manual choice always wins, history of the last 30 actions with undo. Undo never overwrites a newer choice.
- VAT: stated by the shop, a real 0 %, and assumed 21 % (no data) are shown apart, per store, with the lists behind them. VAT and profit tax payments listed.

### Database changes
- 013_classification_history. A backup is taken first. The Google Sheet is only read.

### Test results
- `npm test`: 64 pass, 0 fail. Checked in the browser on invented data at 1440 and 375 px.

### For the accountant
- Purchase (deductible) VAT is not recorded anywhere, so this is not a VAT return.
- The old page said VAT is due by the 15th; that line was removed. Confirm the real date (usually the 25th).
- B2B payments carry 21 % by default, so they count as assumed unless another rate was set.

### Still to do
- Dates in lists still use the shared English month names (Lithuanian pass).

### Deployment status
Deployed after a backup; migration 013 applied; integrity ok, existing row counts unchanged.

## Operational upgrade, phase 2: Kainodara (2026-12-28) — deployed 2026-12-28

### Completed
- Standard prices: every standard product with each shop's current price (with and without VAT), cost and margin.
- Custom work calculator: circle (diameter or radius), rectangle or free area; several moss types by coverage %; frame, labour and other costs; price by margin, markup or by hand; 40/50/60/70 % scenarios; VAT shown separately. One formula in public/js/pricing-math.js.
- Material and work prices are set in one place and marked verified or not. A missing price gives no suggested price. The only starting values are the two moss prices from the old calculator, unverified.
- Quotations with several lines, drafts, kept versions of anything already sent, and a printable page (print to PDF) in LT, EN, DE, FR, NL, DA, LV or SV without costs. Typed descriptions and notes are not translated.
- A quotation creates no revenue or order. A button puts it into B2B sandoriai as "Pateikta kaina", once, unpaid.

### Database changes
- 012_quotes: quotes, quote_versions. Cost settings are one row in settings. A backup is taken first.

### Test results
- `npm test`: 59 pass, 0 fail. Checked in the browser on invented data at 1440 and 375 px.

### Still to do
- Real supplier prices for moss, frame, backing and work. Translations of the printed quotation have not been checked by native speakers.

### Deployment status
Deployed after a backup; migration 012 applied; integrity ok, existing row counts unchanged.

## Operational upgrade, phase 2: Produktai (2026-12-28) — deployed 2026-12-28

### Completed
- Catalogue read from each connected shop (never written back): products, sizes, frame variants, prices, stock, pictures, tax setting and currency. Daily job plus a button.
- The same design is grouped across shops by size and moss type; unique pieces, raw moss and flowers are kept apart. A listing can be moved to another product by hand and stays there.
- Margins use the price without VAT for every shop, whether the shop stores prices with or without it. Costs are entered without VAT and kept as dated versions.
- The page shows which shops have no tax rate or one that differs from the country's standard rate.

### Found in the live shops
- The old table worked out LT margins from prices that include VAT and DK margins from prices without it.
- mossbloom.dk charges 21 % (Denmark's standard rate is 25 %), mossbloom.de has no tax rate, mossbloom.fr applies 21 % (France 20 %). For the accountant.

### Database changes
- 011_catalog: catalog_products, catalog_listings, cost_versions. Starting costs are copied from the old products table and marked unverified. A backup is taken first. The old table is unchanged.

### Test results
- `npm test`: 52 pass, 0 fail. Checked in the browser on invented data at 1440 and 375 px. The shop reading is tested against recorded-style answers; the first real sync happens after deploy.

### Still to do
- Kainodara still uses the old price table. Localised names are shown per shop listing, not edited here. mossbloom.se and .lv are not connected.

### Deployment status
Deployed after a backup; migration 011 applied; integrity ok, existing row counts unchanged. First sync read bloom.lt, dk, de, nl and fr: 20 standard products, all with a starting cost.

## Operational upgrade, phase 2: Gamyba (2026-12-28) — deployed 2026-12-28

### Completed
- New Gamyba page: headline counts (waiting, being made, ready, late, orders to send, delivered per 7/30/90/365 days), six stages, search and filters, board and list views, move buttons and drag-and-drop, phone layout with stage tabs, card drawer, printable worksheet.
- The board uses 6 columns when there is room, 3 on narrower screens, 1 on phones; it never scrolls sideways.
- Cards show photo, customer, store, order number, size, frame colour, moss type, quantity, deadline, assignee, payment, checklist and attachments. Size, frame colour, customer and payment are read from the shop order; moss type only when the product name says it. Typed values win.
- Delivered cards move to the archive after 14 days (changeable on the page). Nothing is deleted. A card with no recorded delivery date is archived by the date it was moved, and is not counted as delivered in any period.
- Manual cards for custom and business work. Only manual cards can be deleted; a cancelled B2B order now sets its card aside instead of deleting it.
- Dashboard no longer counts cancelled cards as active work.

### Database changes
- 010_production_workspace: workshop fields on production_queue, order_files.production_id, delivery dates filled from the shop's recorded completion time where known. A backup is taken before it runs.

### Test results
- `npm test`: 47 pass, 0 fail. Checked in the browser on invented data at 1440 and 375 px.

### Deployment status
Deployed to Railway on 2026-12-28 after a backup; migration 010 applied; integrity ok and row counts unchanged; all five connected stores synced.
The follow-up fix for older cards was deployed the same day.

### Not verified
- The printed page itself (only its content and the print call were checked).

### Next step
- Produktai, then Kainodara.

## Operational upgrade, phase 1 (2026-12-27) — deployed 2026-12-28

### Completed
- **Data integrity:** production cards are keyed by store + order + line, all lines with quantity; cancelled/refunded/failed orders are set aside (`atsaukta`), not deleted or marked delivered. Currencies without a rate are left out and counted, never read as euros; past sales use ECB daily rates. A zero tax rate applied by the shop stays zero; orders with no tax lines are still estimated at 21%. Order list pages past 300. Store status distinguishes not connected / never synced / failing / stale.
- **Security:** no fallback session secret or built-in password; login rate limit, session regeneration, password change (signs out other sessions), weak-password banner; same-origin check; upload content checked.
- **Backups and mail sync:** database copy daily while running; a message that fails to import is retried, then recorded.
- **Inbox:** sections, sorting rules in 8 languages with a visible reason, block/allow rules, bulk actions, resolve, snooze, priority, notes, reply templates, create client / B2B opportunity / task, link order. Nothing is deleted or moved on the mail server by sorting.
- **Telegram:** one outbox with de-duplication, retries, history, per-event and per-store choices, quiet hours, daily and weekly summaries, overdue-production and failure alerts. The 24-hour "order not started" reminder is replaced by the summary line.

### Database changes
007_integrity (production line id/quantity/delivered_at, fx_rates, inbox_skipped, users.session_version) · 008_inbox_workspace (inbox_threads, inbox_rules, inbox_notes, inbox_templates) · 009_notification_outbox (notifications). Each is backed up to `backups/pre-migration-*.db` first; rollback = redeploy the previous commit (new columns and tables are ignored by it).

### Test results
`npm test`: 42 pass. Sorting rules dry-run (read-only) on the real history: 445 warmup, about 57 solicitations/scams, no genuine inquiry seen among them. Inbox and notification pages checked in a local preview with invented data (1280/1440 px, inbox also 375 px).

### Deployment status
Deployed to Railway on 2026-12-28. Backup taken first; migrations 007-009 applied; orders and mail synced for bloom.lt, dk, de, nl and fr; 1271 conversations sorted; no Telegram messages queued at the check. mossbloom.lv is not connected (its variables are missing in Railway).

### Known blockers / decisions
- The production admin password is still the old built-in one: change it (account menu) right after deploy.
- Off-site backup: backups sit on the same Railway volume, and uploaded attachments are not copied. Needs a destination chosen by the owner.
- VAT on orders with no tax lines (most of them) needs the accountant's confirmation.
- One card (mossbloom_dk 9564) is marked delivered while the order is still processing; move it back by hand if it is not delivered.

### Next step
Phase 2: Gamyba, Produktai, Kainodara. Then Apskaita, B2B, orders/tasks/clients, dashboard, store monitoring, marketing, roles, full Lithuanian pass, handover documents.

---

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

## Redesign, pass 4 — structured cards (2026-12-24) — deployed
Feedback: pass 3 was too flat and looked unfinished. Direction: the Cravo reference.
- Specified surfaces (#0C1011 / #101516 / #141A1C / #1A2224 / #293335), accent #B5E784, 14px radius, soft shadows, no card gradients.
- Four KPI cards, a secondary metrics strip, revenue panel with fill and light glow, target bar gauge, market cards, work and insight panels; larger sidebar items with a lime active edge.
- Front-end only. Checked locally at 1440px and 1920px; phone layout not checked. Tests 27/27.
