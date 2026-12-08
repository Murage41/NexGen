# NexGen Engineering Standards

Mandatory for every change, in every session. `CLAUDE.md` is the short version
and points here. Read the section that matches the change before writing code.

## 1. Money and records: correct, never edit

NexGen is an accounting system. What was recorded stays recorded; a mistake is
corrected by a new, dated entry that refers to the original.

- **A closed shift's recorded facts never change.** Its saved close and source
  facts remain protected. Later corrections use the existing posting helpers.
  A2 shows current financial facts separately from the preserved original close;
  changing a read view never reopens, recloses or posts to an account.
- **Financial rows are never deleted.** Payments, receipts, notes and
  repayments are *reversed* (status `reversed`, who, when, reason); an unpaid
  document is *voided*. Soft delete (`deleted_at`) is only for non-financial
  master data.
- **Corrections are dated the day they are made** (`getKenyaDate()`), not
  back-dated into a closed period, and carry a reason.
- **One mechanism over many features** (owner principle): before adding a
  button, entry type or automatic rule, find the existing record type that can
  express it with an option or label. Manager decisions are ordinary entries,
  not automatic rules. When the owner says "do away with X", remove X entirely.
- **Attendant shortages** are derived on read from `employee_variance_entries`
  (`computeVarianceStatement`); nothing stores a running balance. An employee
  owes the shortages of their short shifts and pays them in money; surpluses
  belong to the station. See `docs/STAFF-AND-PAY.md`.
- **Double entry for moves:** every amount taken off one party is put on
  another in the same transaction (customer, employee, station, or revenue).
- **Money arithmetic in cents** (`Math.round(x * 100)`), rounded back with the
  existing helpers (`roundMoney`, `toMoney`). Never accumulate floats.
- **A breakdown must add up to its total.** Entry litres can have 3 decimals
  (diesel main meter) while totals are rounded to 2, so rounding each row
  separately drifts. Share the total out by largest remainder (`shareOut` in
  `services/documents.ts`), and test with 3-decimal litres.
- **Retired financial features need historical-data coverage.** Test with
  nonzero old fields and missing retired configuration, not only a fresh
  empty database. Check nested API records as well as aggregate responses.
  A1's `test:mpesa-fee-removal` follows this rule without changing legacy
  columns, original close snapshots or pushed migrations.

## 2. Data immutability policy

Every field belongs to exactly one category. Decide which when adding a field.

**A: immutable historical facts.** Once recorded, never changed; corrected only
by a new entry. Pump readings (`opening_/closing_litres`, `_amount`), tank dip
measured litres, fuel delivery litres/cost/date, shift collections, shift
expenses, credit payments, delivery batch originals, `batch_consumption` (FIFO
cost locked at consumption).

**B: live computed, never stored.** Always computed from source rows on read:
P&L, book stock for a date (`computeBookStock`), FIFO costs by range, variance
percentages, margins, attendant shortages, receivable aging.

**C: event-recomputed caches.** Stored for speed but recomputed (never
incremented) whenever a source changes, atomically in the same transaction:

| Field | Recompute trigger |
|---|---|
| `tanks.current_stock_litres` | delivery changes, shift close, dip changes |
| `delivery_batches.remaining_litres` (and adjustment batches) | shift close (FIFO consumption); reversal and replay recount (`recountBatches`) |
| `credit_accounts.balance` | any credit, payment, reversal, move (`recomputeAccountBalance`) |
| `credits.balance` | payment allocations; reversal recounts (`recountCreditBalance`) |
| `customer_invoices.balance`, `status` | payments, credit applications, notes (`recomputeInvoiceTotals`) |
| `supplier_invoices.balance`, `status` | supplier payments; a void recounts (`recountSupplierBill`) |
| `tank_dips.book_stock_at_dip`, `variance_litres` | deliveries or shift closes on/before the dip date |
| `shift_tank_snapshots` opening, deliveries, closing litres | deliveries and stock adjustments on/before the shift (`recountShiftTankSnapshotsFrom`); `cogs` by the FIFO replay |

The debt, supplier bill and batch formulas live once in
`services/cacheRecounts.ts`: reversals recount with them and the drift check
(`findStoredBalanceDrift`, shown on Today and in the System check) compares
every row with them. A forward allocation may subtract; a reversal never adds
back.

Decision rule for a new field: a physical event we recorded → A. Cheap to
derive → B (default when unsure). Expensive and changes on known events → C,
with its triggers listed and a recompute function called from every trigger.

Rejected patterns: storing a derived value without its triggers; incrementing a
cache instead of recomputing; computing at event time and never updating.

**Archiving master data never removes its financial rows.** Archiving a
customer (or any party) only sets the account's `deleted_at`; its credits,
payments and documents stay. History queries (positions as of a date,
activity, cash inflows, shift figures) do not filter on the account's
`deleted_at`; only lists and current-state views do. Every delete or archive
guard counts from records, never from a stored balance, and checks
allocation tables, not only a direct link column (general payments carry no
`invoice_id`).

## 3. Approvals, permissions, idempotency

- **Admin approval** uses `services/approval.ts`: the client asks
  `POST /auth/verify-pin` for a short-lived token bound to the exact decision
  (`approvalBindings.<purpose>`: every field that matters, e.g. amount, account,
  shift). The server rebuilds the binding from the request and
  `resolveApprover()` rejects any mismatch. Desktop: admin picker + PIN
  (`shared/ui/ApproverConfirm.tsx`). Mobile: the signed-in admin approves.
  When a decision gains a field, add it to the binding on both sides.
- **Role checks are server-side** (`requireAdmin`, `requireOwnShiftOrAdmin`).
  Hiding a button is not a permission. Attendant-facing payloads are filtered
  on the server (see the dashboard's non-admin branch in `routes/dashboard.ts`).
- **What attendants see** is fixed in `docs/SHIFTS.md` (M6). A new
  `GET` route that returns money, cost, stock variance or anyone else's data
  is `requireAdmin` unless an attendant screen needs it; then send only the
  fields that screen needs and add the route to `test_attendant_access.ts`.
  Don't assume a router is admin-only: several were open until M6 found them.
  A page served to both roles must not read fields the attendant payload
  leaves out (the phone's home screen would have crashed on them).
- **Double-submit safety (one mechanism, #31):** every screen POST carries
  an `Idempotency-Key`, added by `shared/ui/requestGuard.ts` (installed in
  both apps' `services/api.ts`): an identical write still on its way is
  joined, not sent again; a retry after a lost answer reuses the key; a new
  press after an answer gets a new key, so a deliberate second identical
  entry still saves. On the server `idempotentAdds`
  (`services/idempotency.ts`, on `/api` after `requireAuth`) stores each
  keyed POST once per path and replays its answer; same key with other data
  is 409; a refused save frees the key; a record stuck in progress over
  5 minutes is reclaimed. Retryable money actions with their own business key
  (shift close, payments, moves, payroll) also use `runIdempotent`. Don't add
  per-screen "disable the button" code for this. Suite `test:double-submit`.
- **Full-total corrections start from the shared current view.** Use saved
  close evidence plus signed correction history, rather than a divergent
  source/cache row. Preview the result from the same current variance reports
  show. Bind approval to that financial state and its history, so an edit
  followed by undo still invalidates an older approval. A saved close is valid
  count evidence even when its old collection row is absent; an open-shift
  cache row alone is not a count. Both independent amounts are required and
  must distinguish explicit zero from missing or invalid input.
- **Paid-debt corrections need allocation proof.** A shift sale and its debt
  must match; debt amount equals remaining balance plus active allocations.
  Contributing payments must belong to the same customer and partition into
  allocations, held credit and posted refunds. Refuse incomplete evidence
  with an audit instruction; never infer a payment or clamp away the mismatch.
  Replacement credit-limit checks use net resulting exposure, allowing for the
  full original debt and released paid money. Check projected age as well as
  amount, and record the same before/delta/after approved in preview. Customer
  debt/payment corrections leave counted cash/M-Pesa fixed; any count mistake
  is an independent correction. Bind approval to involved allocation history.

## 4. Code conventions

- **A shortages balance is net of credit:** `buildLedger` in
  `employeeVariances.ts` lists only what moved the debt, so its top balance
  equals `totals.net`. Keep that true when adding an entry type.
- **Check a file name is free before creating it** (2026-11-04: a new
  `services/shiftHistory.ts` overwrote the shift list query of that name and
  was restored from git). Edit history lives in `services/shiftEdits.ts`.

- **Slow PCs (#31).** A page that reloads when a month, tank, customer,
  shift or tab changes uses `useLatestRequest` (`shared/ui/latestRequest.ts`)
  so a late answer for an earlier choice is dropped; after a save, refresh
  without blanking the page (show Loading only on the first load or a new
  choice). Images that load late (the logo) sit in a fixed-size box. Outside
  migrations, `hasTable` / `hasColumn` go through `utils/schemaCache.ts`.
  Never one query per row of a list: load the related rows with `whereIn` in
  chunks of 500 and group them in memory (`readAccountBalances`, the pay
  statement, the monthly report); `test:light-answers` counts the queries.

- **Messages on screen** (`shared/ui/Notify.tsx`, owner 2026-10-27: "just what
  is needed"). A short green "done" comes from the API layer for writes listed
  in its `DONE` table (open/close a shift, money in or out, invoices, notes,
  corrections, deliveries, dips, staff, payroll); add a line there for a new
  action of that kind, never for autosaves or where the page already shows
  its own result. Lost connection and server failures show a red message
  automatically; form errors stay on the form; a catch that would otherwise
  fail silently calls `notify('error', errorText(err))`. No helper paragraphs:
  only warnings, errors, confirmations and empty-list lines.

- **Logging.** Every route handler logs its entry, and every catch logs the
  error, tagged `[file:functionOrRoute]`:
  `console.log('[shifts:close]', { shiftId, body })`,
  `console.error('[shifts:close] ERROR', err.message)`. Frontend catches log
  `console.error('[Page:action]', err.response?.data || err.message)`. Never
  log PINs or approval tokens (redact them, as the note routes do).
- **API contract.** Every response is `{ success, data?, error?, code? }`.
  Errors carry an HTTP status and a plain-language `error` the owner can act on.
- **Error display.** Show the server's message:
  `setError(err.response?.data?.error || err.message || 'Operation failed')`.
- **Shared UI.** Components used by both desktop and mobile live in
  `shared/ui/` and take their API calls as props.
- **Closed records are corrected, never changed** (Corrections,
  `docs/CORRECTIONS.md`). Original figures come from the close snapshot
  (`shift_close_reconciliations`, `services/shiftSnapshot.ts`); current figures
  use `services/shiftFinancials.ts`. Database triggers refuse changes to a closed shift's
  recorded facts and to any snapshot (migration 053). A mistake is a
  Correction (`services/corrections.ts`): one preview-and-post service, one
  rule per record type (`services/correctionRules/`), approval bound to the
  plan hash, undo as a cancelling correction. A new record type adds a rule;
  it never adds its own button, route or table.
- **Current versus original is explicit.** Default closed detail and financial
  reports use the common current reader: active full sale/expense/fuel rows,
  posted receipts and collection adjustments once. `?view=original` uses the
  saved snapshot and `asRecorded*` helpers, preserving the backfilled distinction.
  Never mix original lists with current totals. Anchor closed reconciliation
  sales/wage basis to its saved close; actual wage cash is a separate figure.
  Fixed meter revenue and posting-dated invoice revenue events keep their own
  meanings. Missing historical inputs are not invented or backfilled on GET.
- **Invoice issue fixes the fuel source.** B2 refuses issued consumption
  correction/replacement/undo and release through void, with database guards
  for original source, line and invoice facts. Drafts alone release fuel.
  New notes use money and reason, never litres or employee responsibility;
  retained payments and excess credit use existing settlement helpers.
  A credit cap includes historical inline debit notes on the same bill, but
  not separate linked DN bills. Keep an invoice account available while it
  holds credit; reverse notes only on an active invoice-mode account.
  New DN construction is draft header, amount line, then issue in the same
  transaction. Never weaken issued-line insertion guards for a test fixture.
- **Opening funds use a versioned basis.** Only new shifts use `balances_v1`;
  older and already-open shifts stay legacy. Original opening declarations
  never change; effective openings include their correction lines. Freeze
  effective openings and movements at close and do not apply pre-close changes
  twice. Use `collections_revision > 0` plus a saved collections row as evidence
  of an explicit balance count: credit entries can create a cache with no count.
  Require the balance contract and current custody-history revision at close.
  Opening money and internal transfers are not receipts, revenue or expenses.
  Inferred collections are combined evidence; channel receipts are unavailable
  from custody counts alone. Exclude cancelled/uncounted money from inferred
  receipt totals and keep legacy reconciliation distinct from actual payouts.
- **A correction rule** (`services/correctionRules/`) never writes a closed
  record's facts: it reverses (soft delete or status, plus a
  `reversed_by_record_correction_id` link) and adds (a new row with a
  `created_by_record_correction_id` link); each line carries its change to the
  shift's result. Customer money goes through the existing ledger functions
  (allocation, `applyCustomerCredit`, `recomputeAccountBalance`), never around
  them. Inside a correction's transaction, never call a helper that uses the
  global `db` (SQLite has one connection; it deadlocks), e.g.
  `services/mpesaFees.ts`.
- **A closed-shift test fixture** either inserts its rows while the shift is
  closed (inserts are allowed) and then its snapshot, from
  `accountabilityFromRows` (`scripts/test_corrections.ts`), or records the
  shift through the real routes and closes it with `PUT /shifts/:id/close`
  (`scripts/test_corrections_money.ts`); updating or deleting a closed shift's
  rows afterwards fails on the guards, as it should.
- **Documents** (M8): a new document type builds its body with
  `services/documentLayout.ts` (shared header, footer and "not a tax invoice"
  notice) and is saved once through `services/documents.ts`
  (`stored_documents`, in the database). A saved document is served as it is,
  never re-rendered. Save it right after the record is issued, without failing
  the issue.
- **Uploaded files** live under the data folder (`getDataDirectory()`), never a
  fixed `backend/data` path, so test runs stay isolated and backups copy them
  (`services/databaseBackup.ts`).
- **Fuel in a tank** comes from `services/tankStock.ts`: `tanksWithStockNow`
  (book stock less the open shift's sales) and `shiftTankMovement` (a shift's
  opening, deliveries, sales, closing; the close saves it). Don't rebuild it
  from `current_stock_litres` plus deliveries: that already holds them (the
  open-shift tank card once counted a day's deliveries twice).
- **Match the surrounding code**: naming, comment density, idioms. Comments say
  why, in plain words.
- **Wording shown to the owner** is plain English: short sentences, no jargon,
  says what happens to the money.

## 5. Migrations

- File name `backend/migrations/YYYYMMDD_NNN_short_name.ts`, numbered after the
  last one. Never edit a migration that has been pushed; add a new one.
- Guard every change (`hasTable` / `hasColumn`) so a re-run is harmless.
- Financial history cannot be rolled back: `down()` throws with a message to
  restore a verified pre-update backup instead.
- Some test scripts build their own minimal schema (e.g.
  `test_invoice_accounting_controls.ts`, `test_invoice_draft_reservations.ts`,
  `test_receivable_payment_integrity.ts`). When a service starts reading a new
  table or column, add it there too or those suites fail.
- A migration means the station update backs up the database first.

## 6. Testing

- **Type checks** for every touched package:
  `npx tsc --noEmit -p backend` (and `-p desktop`, `-p mobile`).
- **Backend suites** are `backend/scripts/test_*.ts`, registered in
  `backend/package.json` as `test:<name>`. Each creates a private temporary
  database (`NEXGEN_DATA_DIR` = a fresh temp folder) and exercises the real
  routes. New behaviour gets a new section or suite, registered there.
- **Run all suites** (from `backend/`):
  `for t in $(grep -o '"test:[a-z0-9-]*"' package.json | tr -d '"'); do npm run -s $t >/dev/null 2>&1 && echo "ok $t" || echo "FAIL $t"; done`
- **Mutation check new logic:** plant each important bug (remove a guard,
  change a sign) and confirm a test fails; restore the file afterwards.
- **Changing a figure worked out on every read** (shortages, balances): keep
  a copy of the old function, compare old and new on thousands of random
  histories and on the data copy, and say which cases differ and why
  (done for #32's shortage order).
- **Test what a screen starts with, not only typed values.** A prefilled
  figure the owner relies on (the daily wage at close) is behaviour. Update
  #16 silently started it at 0 and its tests passed because they always typed
  the wage (fixed 2026-10-23, `test:shift-drawer-wage`). When a release changes
  a default, say so to the owner in plain words.
- **No git worktrees.** Work in `D:\NexGen` itself, one branch per change
  (`git switch -c <branch>` from the commit you are building on). On
  2026-10-23 removing an old worktree whose `node_modules` was a junction to
  `D:\NexGen\node_modules` deleted through it, and npm's workspace links in
  there emptied `backend`, `desktop`, `mobile`, `shared` and the real
  database copy in `D:\NexGen`. Code came back from git; the database had to
  be copied from the station again. Before deleting any folder, list its
  junctions (`Get-ChildItem <dir> -Recurse -Force -Attributes ReparsePoint`),
  unlink each with `cmd /c rmdir <link>` (never `/s`), and check none remain.
- **End-to-end on a scratch copy of real data**, never on
  `backend/data/nexgen.db`:
  1. `node scripts/e2e/copy-db.cjs` (copy + saves the real DB fingerprint)
  2. `NEXGEN_DATA_DIR="$PWD/.e2e-data" node node_modules/tsx/dist/cli.mjs scripts/e2e/add-test-admin.ts`
     ("E2E Test Admin", PIN 9731); for the attendant's phone views also run
     `scripts/e2e/add-test-attendant.ts` the same way ("E2E Test Attendant",
     PIN 9732). The phone app runs at `http://localhost:5174/mobile/`.
  3. Start `e2e-backend`, `e2e-desktop` (or `e2e-mobile`) from
     `.claude/launch.json` (they run `node scripts/e2e/start.cjs <part>`).
     If the file lacks them, add entries with `runtimeExecutable: "node"`,
     `runtimeArgs: ["scripts/e2e/start.cjs", "<part>"]`, ports 3099 / 5183 / 5174.
     **Never** pass `NEXGEN_DATA_DIR` through `cmd /c set ...` in launch.json.
     The e2e backend does not reload on code changes: restart it after editing
     backend code. If the browser pane is hidden, clicks fail; read pages with
     `get_page_text` and drive them with page scripts instead.
  4. `NEXGEN_DATA_DIR="$PWD/.e2e-data" npm run audit:receivables -w backend`
  5. Stop the servers, then `node scripts/e2e/fingerprint.cjs check` must print
     `REAL-DB-UNCHANGED`. If not, stop and tell the owner.

## 7. Station deployment

The station PC runs its own database; it is updated only by fast-forwarding to
pushed commits.

1. Checks pass → commit (only when the owner asks) → push `origin/main` →
   `git status --short` clean.
2. Give the owner **one command block per pending update, in order**, each
   ending with its own short check. Never one combined jump unless the owner
   says so (allowed once, for update #16).
   **A fix the station needs ahead of work already on `main`** (as update #17
   was ahead of B2): branch from the station's commit, push that branch, and
   pin the station to it. Then merge the branch into `main` with an ordinary
   merge commit (never rebase or force), so the station can later
   fast-forward onto `main`.
3. Each block, in this order: `npm run dev:stop` **first**, then
   `git fetch origin` (first block), `git merge --ff-only <commit>`,
   `npm run backup:database -w backend` (always when a migration is included),
   `npm install` (when dependencies changed), `npm run build:backend` (from
   #31 the station runs the built backend), `npm run build:mobile` (the
   phone app is served from `mobile/dist`), `npm run build:desktop` (from
   #29 the desktop screens are served from `desktop/dist`, with the key from
   `desktop\.env` built in), `npm run station:bg`.
   Why stop first (the owner caught this, 2026-09-25): before #31 the station
   backend ran `tsx watch`, so a merge while it ran restarted it on the new
   files, and it migrates the database on start, i.e. **before** the backup
   step. Keep stopping first: the start-up task or the window's start link
   can start NexGen at any moment, and it migrates on start.
4. If a fast-forward fails, stop and review; never force, rebase or reset the
   station.
5. Record the station's confirmed commit and pending updates in
   `docs/PROJECT-STATUS.md`.

`npm run station:bg` runs NexGen as one program (the built backend, which also
serves the desktop screens on `localhost:5173`) plus ngrok, for normal
operation on the station; `npm run station:classic:bg` is the pre-#31 way
(`tsx watch`, `vite preview`, concurrently), kept as the way back. The
development PC keeps `npm run dev`. `npm run dev:bg` adds the mobile dev server and also starts ngrok,
so it is for testing on the station only; on the development PC never start
ngrok (use `scripts/e2e`).

**Writing the commands:** the owner runs them in **Command Prompt** at
`E:\NexGen` on the station (Windows 10). Every command must work in cmd:
plain `git` / `npm` lines, and anything PowerShell-only wrapped as
`powershell -NoProfile -Command "..."`. Before giving commands, check the
scripts and docs they rely on; don't assume. Say what each check should show,
and to stop and report if something differs.

**One command per line, pasted one at a time** (2026-11-21): pasting a whole
block into Command Prompt once joined the lines into one, which ran the wrong
commands. Say so above every block. A new station PC needs its own
`backend\.env` and `desktop\.env` keys before ngrok starts (`STATION-PC.md`);
without them the backend uses the public test keys.

**Station infrastructure** (start-up task, `scripts/*.ps1`): change only what
the owner asked, with the smallest change, and give the way back. A broad
change to the start-up task on 2026-09-24 had to be undone.
