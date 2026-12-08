import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import cors, { CorsOptionsDelegate } from 'cors';
import path from 'path';
import db, { dataDir } from './database';
import { verifiedDatabaseBackup } from './services/databaseBackup';
import { recomputeAllDipsFromDate } from './services/stockCalculator';
import { recomputeAllAccountBalances } from './services/accountBalance';
import { detectDrift } from './services/driftDetector';
import { assertAuthConfiguration, requireAdmin, requireAuth } from './middleware/requireAdmin';
import { redactSensitiveValues } from './utils/redact';
import employeesRouter from './routes/employees';
import pumpsRouter from './routes/pumps';
import tanksRouter from './routes/tanks';
import shiftsRouter from './routes/shifts';
import fuelPricesRouter from './routes/fuelPrices';
import expensesRouter from './routes/expenses';
import fuelDeliveriesRouter from './routes/fuelDeliveries';
import tankDipsRouter from './routes/tankDips';
import dashboardRouter from './routes/dashboard';
import reportsRouter from './routes/reports';
import authRouter from './routes/auth';
import creditAccountsRouter from './routes/creditAccounts';
import balanceMovesRouter from './routes/balanceMoves';
import correctionsRouter from './routes/corrections';
import customerInvoicesRouter from './routes/customerInvoices';
import suppliersRouter from './routes/suppliers';
import supplierInvoicesRouter from './routes/supplierInvoices';
import supplierPaymentsRouter from './routes/supplierPayments';
import payrollRouter from './routes/payroll';
import operationsRouter from './routes/operations';
import paymentCodesRouter from './routes/paymentCodes';
import stationProfileRouter, { serveStationLogo } from './routes/stationProfile';
import { idempotentAdds, pruneCompletedIdempotencyRecords } from './services/idempotency';

const app = express();
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || (IS_PRODUCTION ? '127.0.0.1' : '0.0.0.0');
const CONFIGURED_CORS_ORIGINS = new Set(
  (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);

function isPrivateLanHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)
  );
}

function isAllowedDevOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return isPrivateLanHost(url.hostname);
  } catch {
    return false;
  }
}

const corsOptionsDelegate: CorsOptionsDelegate = (req, callback) => {
  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const allowed =
    !origin ||
    origin === 'null' ||
    origin.startsWith('file://') ||
    CONFIGURED_CORS_ORIGINS.has(origin) ||
    (!IS_PRODUCTION && isAllowedDevOrigin(origin));

  callback(null, {
    origin: allowed && origin ? origin : false,
    allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning', 'x-desktop-key', 'Idempotency-Key'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    optionsSuccessStatus: 204,
  });
};

app.use(cors(corsOptionsDelegate));
// Answers and the phone app's files are compressed: phones on mobile data and a
// busy station PC send and receive several times less.
app.use(compression());
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '12mb' }));

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const level = res.statusCode >= 400 ? 'ERROR' : 'INFO';
    console.log(`[API:${level}] ${req.method} ${req.path} -> ${res.statusCode} (${ms}ms)`);
    if (res.statusCode >= 400 && req.body && Object.keys(req.body).length) {
      console.log('[API:BODY]', JSON.stringify(redactSensitiveValues(req.body)));
    }
  });
  next();
});

app.use('/api/auth', authRouter);

app.get('/api/health', async (_req, res) => {
  try {
    await db.raw('SELECT 1');
    res.json({ status: 'ok', database: 'ok', timestamp: new Date().toISOString() });
  } catch (err: any) {
    res.status(503).json({ status: 'error', database: 'unavailable', error: err.message });
  }
});

app.get('/api/health/db-stats', requireAdmin, async (_req, res) => {
  try {
    const tables = [
      'employees', 'pumps', 'tanks', 'shifts', 'pump_readings',
      'shift_collections', 'shift_expenses', 'shift_credits', 'wage_deductions',
      'fuel_deliveries', 'delivery_batches', 'batch_consumption',
      'tank_dips', 'tank_stock_ledger', 'shift_tank_snapshots',
      'fuel_prices',
      'credits', 'credit_accounts', 'credit_payments',
      'invoice_consumption', 'customer_invoices', 'invoice_lines',
      'invoice_payments', 'invoice_payment_allocations',
      'invoice_adjustment_notes', 'invoice_accounting_events', 'invoice_document_sequences',
      'shift_accountability_adjustments', 'staff_debt_adjustments',
      'expenses', 'staff_debts', 'employee_variance_entries',
      'suppliers', 'supplier_invoices', 'supplier_payments',
      'supplier_payment_allocations',
      'tank_stock_adjustments', 'tank_adjustment_batches', 'tank_adjustment_batch_effects',
      'employee_compensation_plans', 'employee_compensation_components', 'employee_earnings',
      'payroll_periods', 'payroll_runs', 'payroll_lines', 'payroll_deductions',
      'payroll_debt_allocations', 'payroll_payments',
    ];
    const stats: Record<string, any> = {};
    for (const t of tables) {
      try {
        const total = await db(t).count('* as c').first();
        const row: any = { total: Number(total?.c || 0) };
        const hasDeletedAt = await db.schema.hasColumn(t, 'deleted_at');
        if (hasDeletedAt) {
          const active = await db(t).whereNull('deleted_at').count('* as c').first();
          row.active = Number(active?.c || 0);
          row.deleted = row.total - row.active;
        }
        stats[t] = row;
      } catch (e: any) {
        stats[t] = { error: e.message };
      }
    }
    res.json({ success: true, data: stats, timestamp: new Date().toISOString() });
  } catch (err: any) {
    console.error('[health:db-stats] ERROR', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/health/drift-check', requireAdmin, async (_req, res) => {
  try {
    const report = await detectDrift();
    res.json({ success: true, ...report });
  } catch (err: any) {
    console.error('[health:drift-check] ERROR', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/health/backup', requireAdmin, async (_req, res) => {
  try {
    const backup = await verifiedDatabaseBackup(db, path.join(dataDir, 'backups'));
    res.json({ success: true, file: backup.file, size_bytes: backup.size_bytes });
  } catch (err: any) {
    console.error('[health:backup] ERROR', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/health/phase1-backfill', requireAdmin, async (_req, res) => {
  try {
    const dipsUpdated = await recomputeAllDipsFromDate('1900-01-01');
    const acctsUpdated = await recomputeAllAccountBalances();
    res.json({ success: true, dips_recomputed: dipsUpdated, accounts_recomputed: acctsUpdated });
  } catch (err: any) {
    console.error('[health:phase1-backfill] ERROR', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// The station's logo is public (it is on the canopy): the phone's sign-in page shows it.
app.get('/api/station-profile/logo', serveStationLogo);

app.use('/api', requireAuth);
// A save sent twice with the same operation key is recorded once (services/idempotency.ts).
app.use('/api', idempotentAdds(db));
app.use('/api/employees', employeesRouter);
app.use('/api/pumps', pumpsRouter);
app.use('/api/tanks', tanksRouter);
app.use('/api/shifts', shiftsRouter);
app.use('/api/fuel-prices', fuelPricesRouter);
app.use('/api/expenses', expensesRouter);
app.use('/api/fuel-deliveries', fuelDeliveriesRouter);
app.use('/api/tank-dips', tankDipsRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/credit-accounts', creditAccountsRouter);
app.use('/api/balance-moves', balanceMovesRouter);
app.use('/api/corrections', correctionsRouter);
app.use('/api/customer-invoices', customerInvoicesRouter);
app.use('/api/suppliers', suppliersRouter);
app.use('/api/supplier-invoices', supplierInvoicesRouter);
app.use('/api/supplier-payments', supplierPaymentsRouter);
app.use('/api/payroll', payrollRouter);
app.use('/api/operations', operationsRouter);
app.use('/api/payment-codes', paymentCodesRouter);
app.use('/api/station-profile', stationProfileRouter);

// Built files carry their content in their name, so browsers keep them for good;
// the page and the service worker are checked every time.
const builtFiles = (dist: string) => express.static(dist, {
  setHeaders: (res, filePath) => {
    if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else res.setHeader('Cache-Control', 'no-cache');
  },
});

const mobileDist = path.join(__dirname, '../../mobile/dist');
app.use('/mobile', builtFiles(mobileDist));
app.get('/mobile/*', (_req, res) => {
  res.sendFile(path.join(mobileDist, 'index.html'));
});

// Station mode (`--serve-desktop`, from Start-NexGenStationStack.ps1): this same
// program also serves the desktop screens (desktop/dist) on http://localhost:5173,
// instead of a second program (vite preview) and its wrappers. Only on this PC's
// own loopback addresses: the desktop screens carry the desktop key, so they must
// never be reachable from the network or the remote link (those use port 3001).
const SERVE_DESKTOP = process.argv.includes('--serve-desktop');
const DESKTOP_PORT = Number(process.env.DESKTOP_PORT || 5173);

function serveDesktopScreens() {
  const desktopDist = path.join(__dirname, '../../desktop/dist');
  const screens = express();
  screens.disable('x-powered-by');
  screens.use(compression());
  screens.use(builtFiles(desktopDist));
  screens.get('*', (_req, res) => res.sendFile(path.join(desktopDist, 'index.html')));
  for (const host of ['127.0.0.1', '::1']) {
    screens.listen(DESKTOP_PORT, host, () => {
      console.log(`NexGen desktop screens on http://${host.includes(':') ? `[${host}]` : host}:${DESKTOP_PORT}`);
    }).on('error', (err: NodeJS.ErrnoException) => {
      // A PC without IPv6 has no ::1; 127.0.0.1 is enough for Chrome's localhost.
      if (host === '::1' && (err.code === 'EADDRNOTAVAIL' || err.code === 'EAFNOSUPPORT')) return;
      console.error(`[desktop-screens] ERROR cannot listen on ${host}:${DESKTOP_PORT}:`, err.message);
    });
  }
}

async function start() {
  assertAuthConfiguration();

  await runPendingMigrations();
  await db.raw('PRAGMA journal_mode = WAL');
  await db.raw('PRAGMA busy_timeout = 5000');
  const idempotencyRetentionDays = Number(process.env.IDEMPOTENCY_RETENTION_DAYS || 90);
  const prunedIdempotencyRecords = await pruneCompletedIdempotencyRecords(db, idempotencyRetentionDays);
  console.log('Database migrations complete');
  if (prunedIdempotencyRecords > 0) {
    console.log(`Pruned ${prunedIdempotencyRecords} expired idempotency records`);
  }

  app.listen(PORT, HOST, () => {
    console.log(`NexGen API running on http://${HOST}:${PORT}`);
  });
  if (SERVE_DESKTOP) serveDesktopScreens();
}

// Migrations stay TypeScript files (a pushed migration is never edited). When this
// program runs from the compiled backend/dist, they are read through tsx only on a
// start that has migrations to run, so a normal start loads no TypeScript at all.
async function runPendingMigrations() {
  if (!__filename.endsWith('.js')) {
    await db.migrate.latest();
    return;
  }
  const [, pending] = await db.migrate.list();
  if (pending.length === 0) return;
  const { register } = require('tsx/cjs/api') as { register: () => () => void };
  const unregister = register();
  try {
    await db.migrate.latest();
  } finally {
    unregister();
  }
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
