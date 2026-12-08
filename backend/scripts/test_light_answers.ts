import assert from 'assert';
import compression from 'compression';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

// Update #31: lighter answers for slow station PCs and phones on mobile data,
// with the same figures. Grouped balance reads equal the one-by-one reads; an
// employee's pay statement asks a fixed number of questions however many
// shifts they worked and leaves out repeated plan copies; table checks are
// remembered; answers are compressed; the logo is answered "unchanged" cheaply.

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexgen-light-answers-test-'));
  process.env.NEXGEN_DATA_DIR = directory;
  process.env.DESKTOP_KEY = 'light-answers-test-desktop-key-0123';
  const { default: db } = await import('../src/database');
  const { readAccountBalance, readAccountBalances } = await import('../src/services/accountBalance');
  const { employeePayStatement } = await import('../src/services/employeePay');
  const { hasTable, hasColumn } = await import('../src/utils/schemaCache');
  const { serveStationLogo } = await import('../src/routes/stationProfile');
  const { setStationLogo } = await import('../src/services/stationProfile');

  let server: any;
  try {
    await db.migrate.latest();

    // 1. Grouped balance reads give exactly the one-by-one figures, for every kind of account.
    const [attendant] = await db('employees').insert({ name: 'Day Attendant', daily_wage: 500, pin: 'test-only', role: 'attendant', active: true });
    const [shift] = await db('shifts').insert({ employee_id: attendant, shift_date: '2026-01-02', start_time: '2026-01-02T03:00:00Z', end_time: '2026-01-02T15:00:00Z', status: 'closed', wage_paid: 0 });
    const customer = async (name: string, mode: 'money' | 'invoice') =>
      Number((await db('credit_accounts').insert({ name, type: 'customer', billing_mode: mode, balance: 0, payment_terms_days: 0 }))[0]);
    const owes = await customer('Owes Money', 'money');
    const paidUp = await customer('Paid Up', 'money');
    const billed = await customer('Invoice Customer', 'invoice');
    const nothing = await customer('No Invoices', 'invoice');
    await db('credits').insert([
      { customer_name: 'Owes Money', amount: 1200.5, balance: 1200.5, shift_id: shift, status: 'outstanding', account_id: owes },
      { customer_name: 'Owes Money', amount: 300, balance: 0, shift_id: shift, status: 'paid', account_id: owes },
      // A rounding leftover below zero is not counted, the same as the single-account read.
      { customer_name: 'Owes Money', amount: 10, balance: -0.5, shift_id: shift, status: 'paid', account_id: owes },
      { customer_name: 'Owes Money', amount: 99, balance: 99, shift_id: shift, status: 'outstanding', account_id: owes, deleted_at: '2026-01-03 00:00:00' },
      { customer_name: 'Paid Up', amount: 50, balance: 0, shift_id: shift, status: 'paid', account_id: paidUp },
    ]);
    await db('customer_invoices').insert([
      { account_id: billed, invoice_number: 'CINV-TEST-1', from_date: '2026-01-01', to_date: '2026-01-31', status: 'issued', total_amount: 5000, balance: 5000 },
      { account_id: billed, invoice_number: 'CINV-TEST-2', from_date: '2026-02-01', to_date: '2026-02-28', status: 'partial', total_amount: 3000, balance: 1000.25 },
      { account_id: billed, invoice_number: 'CINV-TEST-3', from_date: '2026-03-01', to_date: '2026-03-31', status: 'draft', total_amount: 700, balance: 700 },
    ]);
    const [staffAccount] = await db('credit_accounts').insert({ name: 'Day Attendant', type: 'employee', employee_id: attendant, balance: 0 });
    const accounts = await db('credit_accounts').select('id', 'type', 'billing_mode', 'employee_id');
    const grouped = await readAccountBalances(accounts, db);
    for (const account of accounts) {
      assert.equal(grouped.get(Number(account.id)), await readAccountBalance(Number(account.id), db), `account ${account.id}: same balance grouped and alone`);
    }
    assert.deepEqual([grouped.get(owes), grouped.get(paidUp), grouped.get(billed), grouped.get(nothing), grouped.get(Number(staffAccount))], [1200.5, 0, 6000.25, 0, 0]);

    // 2. A pay statement asks the same few questions for 5 shifts or 60, and
    //    its shift lines carry what the screens show, not the plan again.
    const [plan] = await db('employee_compensation_plans').insert({ employee_id: attendant, name: 'Daily', pay_schedule: 'daily', effective_from: '2020-01-01', status: 'active', version: 1 });
    const addShifts = async (from: number, to: number) => {
      for (let n = from; n < to; n += 1) {
        const date = new Date(Date.UTC(2025, 0, 1) + n * 86400000).toISOString().slice(0, 10);
        const [id] = await db('shifts').insert({ employee_id: attendant, shift_date: date, start_time: `${date}T03:00:00Z`, end_time: `${date}T15:00:00Z`, status: 'closed', wage_paid: n % 3 === 0 ? 300 : 500 });
        await db('employee_earnings').insert({ employee_id: attendant, plan_id: plan, shift_id: id, earning_date: date, source_type: 'shift', source_key: `test-shift-${id}`, gross_amount: 500 });
        if (n % 5 === 0) await db('wage_deductions').insert({ shift_id: id, employee_id: attendant, original_wage: 500, deduction_amount: 100, final_wage: 400 });
      }
    };
    const questionsFor = async () => {
      let count = 0;
      const listener = () => { count += 1; };
      db.on('query', listener);
      const statement = await employeePayStatement(attendant, db);
      db.off('query', listener);
      return { count, statement };
    };
    await addShifts(0, 5);
    const small = await questionsFor();
    await addShifts(5, 60);
    const large = await questionsFor();
    assert.equal(large.count, small.count, `pay statement questions stay at ${small.count} for 5 or 60 shifts (got ${large.count})`);
    assert.equal(large.statement.accrued_shift_details.length, 60);
    const line = large.statement.accrued_shift_details.find((row: any) => row.deductions === 100 && row.paid === 200);
    assert.ok(line, 'KES 300 taken with a KES 100 deduction: 200 paid, 100 deducted');
    assert.equal(line.remaining, 200, 'and 200 still owed of the 500 earned');
    for (const row of large.statement.accrued_shift_details) {
      assert.equal(row.plan, undefined, 'shift lines do not repeat the plan');
      assert.equal(row.components, undefined, 'shift lines do not repeat the plan parts');
      assert.equal(row.remaining, Math.max(0, row.gross - row.paid - row.deductions));
    }
    assert.equal((large.statement as any).accrued, undefined, 'the duplicate earnings list is gone');

    // 3. Table and column checks are remembered once seen.
    let schemaQuestions = 0;
    const counter = (q: any) => { if (String(q.sql).includes('sqlite_master') || String(q.sql).includes('table_info')) schemaQuestions += 1; };
    assert.equal(await hasTable(db, 'shifts'), true);
    assert.equal(await hasColumn(db, 'shifts', 'shift_date'), true);
    db.on('query', counter);
    assert.equal(await hasTable(db, 'shifts'), true);
    assert.equal(await hasColumn(db, 'shifts', 'shift_date'), true);
    assert.equal(await hasTable(db, 'no_such_table'), false, 'a missing table is not remembered as there');
    db.off('query', counter);
    assert.equal(schemaQuestions, 1, 'only the missing table was asked about again');

    // 4. Answers are compressed; the logo is answered "unchanged" without sending it again.
    const app = express();
    app.use(compression());
    app.get('/big', (_req, res) => res.json({ rows: Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `Row ${i}` })) }));
    app.get('/logo', serveStationLogo);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const raw = await new Promise<{ encoding: string | undefined; body: Buffer }>((resolve, reject) => {
      require('http').get(`${base}/big`, { headers: { 'Accept-Encoding': 'gzip' } }, (res: any) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ encoding: res.headers['content-encoding'], body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.equal(raw.encoding, 'gzip');
    const plain = zlib.gunzipSync(raw.body);
    assert.ok(raw.body.length * 4 < plain.length, `compressed ${raw.body.length} bytes for ${plain.length}`);
    assert.equal(JSON.parse(plain.toString()).rows.length, 2000);

    const first = await fetch(`${base}/logo`);
    const tag = first.headers.get('etag');
    assert.equal(first.status, 200);
    assert.ok(tag && (await first.arrayBuffer()).byteLength > 1000, 'the default logo is sent with a tag');
    assert.match(String(first.headers.get('cache-control')), /stale-while-revalidate/);
    const again = await fetch(`${base}/logo`, { headers: { 'If-None-Match': tag! } });
    assert.equal(again.status, 304, 'an unchanged logo is not sent again');
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
    await setStationLogo(db, png);
    const changed = await fetch(`${base}/logo`, { headers: { 'If-None-Match': tag! } });
    assert.equal(changed.status, 200, 'a new logo is sent');
    assert.notEqual(changed.headers.get('etag'), tag);
    assert.equal(Buffer.from(await changed.arrayBuffer()).length, png.length);

    console.log(`light answers: grouped balances match; pay statement ${small.count} questions for 5 or 60 shifts; table checks remembered; answers compressed; logo 304 when unchanged`);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await db.destroy();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
