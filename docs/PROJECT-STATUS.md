# NexGen project status

Read at the start of every session; update when code, the station or the plan
changes. What is left to build: `ROADMAP.md`. How to build:
`ENGINEERING-STANDARDS.md`. How each area works: the manuals below.

Last updated: 2026-12-08 (#32 pending).

## Station PC

- **Update #32 pending** (owner asked 2026-12-08; committed and pushed on
  branch `claude/project-thread-b1ftyk` 2026-12-08, owner asked; not yet on
  the station; no migration, no backup needed): an optional **Description** box on the shift's Add debt for
  money customers, desktop and phone; the words follow the fuel line on the
  debt and the customer's statement. Small backend change (the server kept
  only the fuel line for fuel debts), no migration, no new packages; backend,
  desktop and phone rebuild. Suite `test:shift-debts-codes`; 53 suites pass.
  Also in #32 (owner, 2026-12-08): the **Shortages tab** gets three lists,
  Shortages (Paid / Part paid / Not paid, what paid each), Payments (what each
  paid) and Statement (the #25 list); a correction to a closed shift counts
  from the day it was made, so earlier payments stay where they were
  (`ROADMAP.md` item 9). Suite `test:employee-variances`.
- **Runs update #31** (`c24cdc1`, installed 2026-12-08: the owner's
  `dev:status` showed one node program on 3001 and loopback 5173, ngrok and
  health OK; merged into `main` with #30 on 2026-12-08; next update number
  #32), on top of #30 `a3437f4` and #29 `332f0d9` (merged as `2c027da`), #28
  `69b0532` (backup taken), #27 `9453542`, #26 `1a428d9`, #25 `16b9642`, #24 `dab2acb`, #23 `123eb2a`, #22 `cdca8fa` and #21 `c97a87f` (one page per employee: owed, earned, pay due; tabs Pay,
  Shortages, Pay plan & details). Before it #20 `90e3022` (phone shift page
  in tabs, cash count first in Money) and #19 `c35dc4e` (desktop shift page
  in tabs, one-press close, "Record my shift"). Latest migration
  `20261020_056_issued_invoice_money_notes` (#18).
- **Update #18**, installed 2026-10-26 (owner's report): `main` at
  `cea43f3`, latest migration `20261020_056_issued_invoice_money_notes`.
  It brought: the facelift (new colours, grouped menu, navy phone header,
  helper paragraphs and optional notes boxes removed from about 16 forms;
  places and clicks unchanged), opening cash/M-Pesa starting at 0, a date on
  the open-shift form (`ceca62d`, suite `test:shift-date`), and B2
  (`4f9b3b4`, money-only invoice credit/debit notes). Under it: #17 (daily
  drawer wage, `74ef1f7`) and #16 (A1–A4, B1).
- The station is now on branch `main` and fast-forwards to pinned commits;
  it never `git pull`s.
- **Update #22 installed 2026-10-28** (owner's report; station now at
  `cdca8fa`, no migration; next update number #23): one desktop **Customers** list (credit and invoice customers,
  owes, flags) opening each customer's own records; on-screen messages
  (`shared/ui/Notify.tsx`: short "done" after saves that matter, errors for
  lost connection/server failures and three silent phone saves); about 20
  more explanation lines cut; description boxes back on credit sales and
  shift expenses; My Pay redone (figures, short tables, colour); phone home
  shows tank levels for everyone; attendants' Credits sorted by who owes
  most, like the admin's (backend sort, `test:attendant-access`) (owner,
  2026-10-28). No migration, no new packages. Phone Credits
  and Invoice Customers stay separate for now.
- **Update #23 installed 2026-10-29** (owner's report; station now at
  `123eb2a`, no migration; next update number #24): screen
  phase 4. Desktop **Stock** (tank list, tank page with
  Stock ledger / Dips / Deliveries / Adjustments), supplier page with Bills
  (delivery, still owed, days late) / Payments / Details, menu Stock ·
  Suppliers · Prices with Pumps under Settings; phone tank and supplier pages
  the same way, phone Add supplier fixed, last-dip figure now against the
  book at that dip. Frontend only; no migration, no new packages.
- **Update #24 installed by 2026-11-04** (owner's `git log` on the station
  shows `dab2acb`; no migration; phone build not confirmed; next update
  number #25): screen phase 5. **Today** (was Dashboard: open shift with its
  date, rows Today / This month / Money owed incl. what we owe suppliers,
  every box opens its page), Expenses with Expenses / Wages chips and month
  arrows, Reports tabs Day / Month / Stock / Who owes us / Cash flow loading
  at once with plain cash-flow words, one Corrections list (corrections,
  balance moves, older shift corrections; Mistakes Fixed left Reports),
  Settings tabs Station profile / Pumps / System; phone home, Expenses and
  Reports the same way. Frontend only; no migration, no new packages.
- **Update #25 installed 2026-11-11** (`16b9642`, owner's report in project
  memory; was pending since the owner asked for the commands that day): edit history on open shifts. Migration
  `20261104_057_shift_history` (table `shift_history`, never changed or
  deleted; `shift_expenses` gains `created_at` and
  `created_by_employee_id`). Readings, opening readings and cash/M-Pesa
  saves that change a figure, and expenses, credit sales, invoice fuel and
  debt payments removed, keep who/when/old → new; the shift's History shows
  them grouped (one line per sitting) with each expense and who did it.
  Suite `test:shift-history`. Needs a backup at install. History is latest
  first. The owner wants this and the next item on the station together, as
  one update (2026-11-05).
- **Update #26 installed by 2026-11-17** (owner's report; station now at
  `1a428d9`; no migration, no new packages, no phone rebuild): undo and delete recounts (`ROADMAP.md` item 4).
  Archiving a customer keeps their debts and payments (old shifts and reports
  no longer change); a supplier bill with any payment cannot be deleted;
  reversing a customer or supplier payment, or a shift's FIFO use, counts the
  debt, bill or fuel batch again (`services/cacheRecounts.ts`); the Today
  drift check runs in one pass and also checks debts, bills and batches, and
  the System check includes it; a late delivery or stock adjustment recounts
  closed shifts' tank litres; an open-shift credit with a payment cannot be
  removed. Suite `test:reversal-recounts`. Station data copy (to shift #157)
  had no archived customers and no drift: no repair needed. Next update
  number #27.
- **Update #27 installed 2026-11-20** (owner's report; station now at `9453542`; no pending station update; next update
  number #28): an invoice customer with fuel not yet invoiced or a draft invoice
  cannot be removed or switched to money billing (one check in
  `routes/creditAccounts.ts`, `invoiceWorkLeft`; suite
  `test:reversal-recounts`). No screen offered Remove for invoice customers,
  so it was reachable only through the server. Then the invoice review
  (`ROADMAP.md` item 5, owner's go-ahead 2026-11-18): drafts take all
  unbilled fuel up to a date, billed at the pump amounts with one line per fuel
  and price (no From date, no typed prices); invoice PDFs list **Fuel by
  shift**; Overdue / Over limit / Not invoiced flags and Today reminders for
  invoice customers, desktop and phone; a Statement PDF; fuel corrections check
  the credit limit. New suite `test:invoice-followup`; 50 suites. No database
  change, no new packages; **the phone app needs a rebuild** (`npm run
  build:mobile`).
- **Update #28 installed 2026-11-21** (owner's report; station now at
  `69b0532`; backup taken; `ROADMAP.md` item 6): payment codes required
  for M-Pesa/bank/cheque on every payment, never reused, Add code on older
  payments; debts in litres or amount at the pump price for every customer, no
  pump choice, litres checked per fuel; light customer picker; phone step bar
  Readings · Count · Close; notes back on Close. Migration
  `20261121_058_payment_codes_and_debt_fuel` (needs a backup at install);
  phone rebuild. Suite `test:shift-debts-codes`; 51 suites.
- **Station keys, 2026-11-21:** the station had no `backend\.env`, so it ran
  on the test session secret and desktop key that are in the public code while
  the ngrok link was public. The owner created its own keys that evening
  (`backend\.env` and the matching `desktop\.env`; everyone signed in again).
  NexGen's logs don't record who made each change, so earlier misuse can't be
  ruled out; the owner was asked to look over Corrections and recent shifts.
- **Update #31 installed 2026-12-08** (`ROADMAP.md` item 8; `c24cdc1`,
  PR #4, merged into `main` 2026-12-08): NexGen on a
  slow PC. One save protection for every form: the screens send each new
  record once (a second press, double-click or double Enter while the first
  is on its way is ignored, and a dark **Saving…** sign shows after 0.3 s),
  and the server records each keyed add once and gives the same answer to a
  repeat (`idempotentAdds`; before, expenses, cash customer and supplier
  payments, deliveries without an invoice number, dips, suppliers and
  employees could be saved twice). Pages that reload for a month, tank,
  customer or shift ignore late answers for an earlier choice and keep their
  figures while refreshing after a save. The logo has a fixed box on the
  desktop menu and phone sign-in, and Chrome keeps it (it asks only whether it
  changed). Lighter answers: compression (new package `compression`, so the
  station needs `npm install`), My Account/Pay statement 14 database
  questions instead of one batch per shift (581 on a 567-shift test station),
  customer balance checks grouped, table checks remembered, the monthly
  report's readings read in one go. **One program** (owner's choice,
  2026-12-07): the station starts the built backend (`backend/dist`, `npm run
  build:backend`) as one node program that also serves the desktop screens on
  `localhost:5173` (this PC only), instead of concurrently, `tsx watch`,
  `vite preview` and their npm wrappers (on the test station 14 programs and
  607 MB became 1 program and 113 MB; ngrok runs beside it, log
  `logs\nexgen-ngrok.log`). Migrations stay TypeScript and are read through
  `tsx` (now a runtime package) only when one is pending. The start script
  builds the backend itself if the build is missing or older than the code,
  and falls back to the old way if that fails; `npm run station:classic:bg`
  is the way back. Start scripts not yet run on Windows: the station pass
  checks them. No migration; desktop and phone rebuild. Suites
  `test:double-submit`, `test:light-answers`; 53 suites. Not done yet: the
  integrity check's per-customer loops, paging of long lists, log rotation
  and indexes (item 8, phase 3).
- **Update #30 installed 2026-12-08** with #31 (`ROADMAP.md` item 7;
  `a3437f4`, PR #3, merged into `main` 2026-12-08): the desktop window keeps its screens on the PC
  (the phone's worker, now shared as `shared/pwa/sw.js`) and shows
  "Starting NexGen…" until the backend answers, then Today; after 2 minutes
  "NexGen didn't start" with Start NexGen. After 10 seconds without an
  answer the window starts NexGen itself through the `nexgen-start:` link
  (owner's choice, 2026-12-05; one-time `npm run startlink:install`; Chrome
  asks once), and the start script skips a second start within 2 minutes
  (`dev:stop` clears it). Chrome install steps in `STATION-PC.md`. No backend
  change, no migration, no new packages; desktop and phone rebuild.
- **Update #29 installed by 2026-11-28** (owner's report: desktop and phone
  apps installed; `ROADMAP.md` item 7, phases 1-3): the phone app installs from its link (own icon, full screen),
  keeps only its own files on the phone (never figures), opens with "Can't
  reach the station" when the station is out of reach, and offers **Install
  NexGen** under More. Also phase 2: the desktop screens are built
  (`npm run build:desktop`) and served on `localhost:5173` instead of the
  development server, installable from Edge as a NexGen window. And the
  NexGen side of phase 3 (Cloudflare, owner's choice 2026-11-23): once
  Cloudflare's connector runs as a Windows service the station stops starting
  ngrok, and an expired Cloudflare sign-in shows its sign-in page on the
  phone; the switch itself waits for the company domain. No backend
  change, no migration, no new packages; phone and desktop builds. Owner,
  2026-11-22: build every phase first, then one station pass to test and
  install. Committed 2026-11-23 as `332f0d9` on a branch; merged into `main`
  (`2c027da`) after the owner confirmed the install, so the station
  fast-forwards onto `main` from #30.
- **Also in #25:** one dated shortages list (latest first, red
  adds, green takes off, owed after each line; server `ledger` on the
  statement, no database change), **My Pay renamed My Account** with tabs Pay
  (paid this month, in payroll not paid, not in any payroll yet, full plan,
  lists, `paid_history`) and Shortages; the admin's Pay tab uses the same
  layout. Suite `test:employee-account`.
- **Offered, not chosen (2026-10-26):** closing reading boxes starting empty
  so every pump must be typed; the owner shipped #20 without it.

## Development PC

- `main` holds B2, the #17 merge, the docs cut and updates #18 to #31.
  Pushed 2026-11-11 (owner asked). No worktrees; work in
  `D:\NexGen` on a branch.
- Local-only archive branches (never push): `archive/old-phase-2b` (the
  abandoned office-corrections design; its migration 055 clashes with the
  real 055), `archive/shift-pay-calculation` (alternative wage fix with
  migration 057; never ship), `archive/focused-feistel`,
  `archive/mystifying-johnson`. `codex/production-readiness` has 13 commits
  not in `main` (also on GitHub); don't build on it.
- `backend/data/nexgen.db` is the owner's copy of station data, refreshed
  by the owner after 2026-10-29 (shifts to #157, none open). Never run the backend on
  it; E2E uses `scripts/e2e` on a scratch copy.
- **Incident, 2026-10-23:** removing an old Codex worktree deleted through its
  `node_modules` junction and emptied `backend`, `desktop`, `mobile`, `shared`
  and `node_modules` here, including the station data copy and the dev
  `backend/data/backups` folder (the station's own backups were not touched).
  Code was restored from git, packages reinstalled, the phone app rebuilt and
  all 45 suites pass. The old untracked `mobile/android` scaffold went too.
  Rule added: `ENGINEERING-STANDARDS.md` §6 and CLAUDE.md.
- Private evidence, never committed: `.e2e-data/reading-recovery-20261023-102120/`,
  `ui-proposal-20261023/`, `wage-fix-audit-20261023/`.
- Never start ngrok here (`station:bg`, `dev:bg`, `*:tunnel` all do).

## Manuals

| File | Covers |
|---|---|
| `SHIFTS.md` | Opening, recording, closing, current figures, what attendants see |
| `CORRECTIONS.md` | Fixing closed records, undo, Move balance |
| `CUSTOMERS.md` | Money and invoice customers, limits, invoices, notes, documents |
| `STAFF-AND-PAY.md` | Pay plans, payroll, shortages, My Account |
| `STOCK.md` | Deliveries, FIFO, dips, low-fuel warning, prices |
| `STATION-PC.md` | Running, backups, updates, audits, station profile |

## Open items for the owner

- **Screen phase 5** (dashboard, expenses, reports, corrections, settings):
  proposal next (`ROADMAP.md` item 1).
- **Public repository:** the tracked spreadsheets `NEXGENLTRS (Autosaved).xlsx`
  and `NexGen_Litres_Tracker.xlsx` may hold station figures; staff names remain
  in pushed migrations 018/023 and one-off `backend/scripts/repair_*`, `fix_*`
  and `clear_*` scripts. Old commits keep removed docs that named staff.
  Owner to decide; nothing removed yet.
- Accepted for now: desktop has no login (shared key), ngrok for phones,
  unsigned installer, eTIMS stays with POSitive.

## Station facts code must respect

- Pumps: petrol, diesel main, diesel 2. Meters have 6 digits and roll over at
  999,999.99 (litres and KES), except diesel main litres at 99,999.999.
  Readings are stored as running totals past each rollover.
- Prices are EPRA's published price plus the owner's transport cost.
- One or two attendants per shift, mostly paid daily; payroll also has
  non-attendant staff. Pay is never reduced for shortages.
- Customers: money (credit) customers and invoice customers.
- POSitive (Asprime) is the fiscal/eTIMS system; NexGen documents are not tax
  invoices.
