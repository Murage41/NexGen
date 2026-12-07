import assert from 'assert';
import axios from 'axios';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Update #31: one press = one record. A save sent twice with the same
// operation key (a double-click, Enter pressed twice, a retry after a
// time-out) is recorded once; the screens send a key with every add
// (shared/ui/requestGuard.ts) and the server honours it on every add
// (services/idempotency.ts, idempotentAdds).

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexgen-double-submit-test-'));
  process.env.NEXGEN_DATA_DIR = directory;
  process.env.DESKTOP_KEY = 'double-submit-test-desktop-key-0123';
  const { default: db } = await import('../src/database');
  const { getKenyaDate } = await import('../src/utils/timezone');
  const { idempotentAdds } = await import('../src/services/idempotency');
  const auth = await import('../src/middleware/requireAdmin');
  const routers: Array<[string, any]> = [
    ['/api/expenses', (await import('../src/routes/expenses')).default],
    ['/api/credit-accounts', (await import('../src/routes/creditAccounts')).default],
    ['/api/supplier-payments', (await import('../src/routes/supplierPayments')).default],
    ['/api/fuel-deliveries', (await import('../src/routes/fuelDeliveries')).default],
    ['/api/tank-dips', (await import('../src/routes/tankDips')).default],
    ['/api/suppliers', (await import('../src/routes/suppliers')).default],
    ['/api/employees', (await import('../src/routes/employees')).default],
    ['/api/shifts', (await import('../src/routes/shifts')).default],
  ];
  const { default: authRouter } = await import('../src/routes/auth');

  let server: any;
  try {
    await db.migrate.latest();
    const today = getKenyaDate();
    const [attendant] = await db('employees').insert({ name: 'Day Attendant', daily_wage: 0, pin: 'test-only', role: 'attendant', active: true });
    const [tank] = await db('tanks').insert({ label: 'Petrol', fuel_type: 'petrol', capacity_litres: 20000 });
    await db('pumps').insert({ label: 'P1', nozzle_label: 'A', fuel_type: 'petrol', tank_id: tank, active: true });
    await db('fuel_prices').insert({ fuel_type: 'petrol', price_per_litre: 180, effective_date: '2020-01-01' });
    const [supplier] = await db('suppliers').insert({ name: 'Fuel Supplier' });
    const [customer] = await db('credit_accounts').insert({ name: 'Kamau Builders', type: 'customer', billing_mode: 'money', balance: 5000, payment_terms_days: 0 });
    const [closed] = await db('shifts').insert({ employee_id: attendant, shift_date: today, start_time: `${today}T03:00:00Z`, end_time: `${today}T04:00:00Z`, status: 'closed', wage_paid: 0 });
    await db('credits').insert({ customer_name: 'Kamau Builders', amount: 5000, balance: 5000, shift_id: closed, status: 'outstanding', account_id: customer });

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api', auth.requireAuth);
    app.use('/api', idempotentAdds(db));
    for (const [mount, router] of routers) app.use(mount, router);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const desktop = { 'x-desktop-key': process.env.DESKTOP_KEY!, 'Content-Type': 'application/json' };
    const post = async (url: string, body: any, key?: string) => {
      const response = await fetch(base + url, { method: 'POST', headers: { ...desktop, ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body) });
      return { status: response.status, replayed: response.headers.get('Idempotent-Replayed') === 'true', body: await response.json() as any };
    };
    const count = async (table: string, where: Record<string, unknown> = {}) => Number((await db(table).where(where).count('* as c').first() as any).c);

    // 1. Every add the audit found doubling, sent twice at once with one key: one record.
    const adds: Array<[string, string, any, string, Record<string, unknown>]> = [
      ['Office expense', '/api/expenses', { category: 'Other', description: 'water', amount: 250, date: today }, 'expenses', {}],
      ['Customer cash payment', `/api/credit-accounts/${customer}/payments`, { amount: 300, payment_method: 'cash', date: today, reference: null }, 'credit_payments', {}],
      ['Fuel delivery', '/api/fuel-deliveries', { tank_id: tank, supplier_id: supplier, litres: 5000, cost_per_litre: 170, date: today }, 'fuel_deliveries', {}],
      ['Supplier cash payment', '/api/supplier-payments', { supplier_id: supplier, amount: 1000, payment_method: 'cash', payment_date: today }, 'supplier_payments', {}],
      ['Tank dip', '/api/tank-dips', { tank_id: tank, measured_litres: 4900, dip_date: today }, 'tank_dips', {}],
      ['New supplier', '/api/suppliers', { name: 'Second Supplier' }, 'suppliers', { name: 'Second Supplier' }],
      ['New employee', '/api/employees', { name: 'New Attendant', role: 'attendant', pin: '7391', daily_wage: 500 }, 'employees', { name: 'New Attendant' }],
    ];
    for (const [label, url, body, table, where] of adds) {
      const before = await count(table, where);
      const key = `test:${label.replace(/\W+/g, '-')}-0001`;
      const [first, second] = await Promise.all([post(url, body, key), new Promise((r) => setTimeout(r, 20)).then(() => post(url, body, key))]);
      assert.ok(first.status < 300, `${label}: first save works (${first.status} ${JSON.stringify(first.body)})`);
      assert.equal(second.status, first.status, `${label}: the second press gets the same answer`);
      assert.deepEqual(second.body, first.body, `${label}: the second press gets the first record back`);
      assert.equal(await count(table, where), before + 1, `${label}: recorded once`);
      // A retry later with the same key (answer lost to a time-out): still one record.
      const retry = await post(url, body, key);
      assert.equal(retry.replayed, true, `${label}: a retry is answered from the first save`);
      assert.equal(await count(table, where), before + 1, `${label}: a retry adds nothing`);
    }
    const account = await db('credit_accounts').where({ id: customer }).first();
    assert.equal(Number(account.balance), 4700, 'one KES 300 payment takes 300 off the debt, not 600');

    // 2. The same key with different figures is refused, not silently replayed.
    const reused = await post('/api/expenses', { category: 'Other', description: 'water', amount: 999, date: today }, 'test:Office-expense-0001');
    assert.equal(reused.status, 409);
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED');

    // 3. A refused save frees its key: the corrected entry goes through once.
    const expensesBefore = await count('expenses');
    const refused = await post('/api/expenses', { category: 'Other', amount: -5, date: today }, 'test:refused-then-fixed');
    assert.equal(refused.status, 400);
    const fixed = await post('/api/expenses', { category: 'Other', amount: 5, date: today }, 'test:refused-then-fixed');
    assert.equal(fixed.status, 201, JSON.stringify(fixed.body));
    assert.equal(await count('expenses'), expensesBefore + 1);

    // 4. A real second entry gets a new key from the screens and is recorded.
    const again = await post('/api/expenses', { category: 'Other', description: 'water', amount: 250, date: today }, 'test:second-real-water');
    assert.equal(again.status, 201);
    assert.equal(await count('expenses', { amount: 250 }), 2, 'a deliberate second identical expense is kept');

    // 5. A save cut off mid-way (no answer kept for 5 minutes) does not block its key forever.
    await db('idempotency_records').insert({ scope: 'http:/expenses', idempotency_key: 'test:abandoned-key', request_hash: 'x', created_at: '2020-01-01 00:00:00' });
    const afterAbandon = await post('/api/expenses', { category: 'Other', amount: 7, date: today }, 'test:abandoned-key');
    assert.equal(afterAbandon.status, 201, JSON.stringify(afterAbandon.body));

    // 6. Sign-in answers (tokens) are never stored.
    await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'test:login-key-1' }, body: JSON.stringify({ employee_id: attendant, pin: '0000' }) });
    assert.equal(await count('idempotency_records', { idempotency_key: 'test:login-key-1' }), 0);

    // 7. The screens' side (shared/ui/requestGuard.ts): a double press sends one
    //    request; every add carries a key; a retry after a lost answer keeps it;
    //    after an answer the next identical entry gets a new key.
    const { installRequestGuard, onSavingChange } = await import('../../shared/ui/requestGuard');
    const sent: Array<{ url: string; key: string | undefined }> = [];
    let failNext = false;
    const fakeStation = (config: any) => new Promise<any>((resolve, reject) => setTimeout(() => {
      const key = config.headers?.get?.('Idempotency-Key') ?? config.headers?.['Idempotency-Key'];
      sent.push({ url: config.url, key });
      if (failNext) { failNext = false; reject(Object.assign(new Error('timeout of 30000ms exceeded'), { config })); return; }
      resolve({ data: JSON.stringify({ success: true, n: sent.length }), status: 201, statusText: 'Created', headers: {}, config });
    }, 60));
    const client = axios.create({ baseURL: 'http://station/api' });
    installRequestGuard(client, fakeStation);
    const savingSeen: number[] = [];
    const stop = onSavingChange((n) => savingSeen.push(n));
    const body = { category: 'Other', amount: 250 };
    const [a, b] = await Promise.all([client.post('/expenses', body), client.post('/expenses', body)]);
    assert.equal(sent.length, 1, 'a double press sends one request');
    assert.deepEqual(a.data, b.data, 'both presses get the one answer');
    assert.ok(sent[0].key && sent[0].key.startsWith('save:'), 'every add carries an operation key');
    assert.ok(savingSeen.includes(1) && savingSeen[savingSeen.length - 1] === 0, 'Saving… shows while it is on its way');
    stop();
    await client.post('/expenses', body);
    assert.notEqual(sent[1].key, sent[0].key, 'after an answer, the next identical entry is a new record');
    failNext = true;
    await assert.rejects(client.post('/expenses', { category: 'Fuel', amount: 1 }));
    await client.post('/expenses', { category: 'Fuel', amount: 1 });
    assert.equal(sent[3].key, sent[2].key, 'a retry after a lost answer sends the same key');
    await client.post('/auth/login', { pin: '1' });
    assert.equal(sent[4].key, undefined, 'sign-in never carries a key');
    await client.post('/shifts/1/expenses', body, { headers: { 'Idempotency-Key': 'own-key-123' } });
    assert.equal(sent[5].key, 'own-key-123', 'a screen\'s own key is kept');

    console.log('double submit: one press = one record on every add (7 kinds); retries replay; refused saves free the key; sign-in never stored');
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
