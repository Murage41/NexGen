import { createHash } from 'crypto';
import type { Knex } from 'knex';

type StoredRecord = {
  request_hash: string;
  response_status: number | null;
  response_body: string | null;
};

type OperationResult<T> = {
  status: number;
  body: T;
};

export type IdempotentResult<T> = OperationResult<T> & {
  replayed: boolean;
};

export const DEFAULT_IDEMPOTENCY_RETENTION_DAYS = 90;

function httpError(message: string, status: number, code: string) {
  return Object.assign(new Error(message), { httpStatus: status, http: status, code });
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

function requestHash(payload: unknown) {
  return createHash('sha256').update(JSON.stringify(stableValue(payload))).digest('hex');
}

function replay<T>(record: StoredRecord, hash: string): IdempotentResult<T> {
  if (record.request_hash !== hash) {
    throw httpError(
      'This operation key was already used for different data. Refresh and submit again.',
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
  }
  if (record.response_status === null || record.response_body === null) {
    throw httpError(
      'This operation is still being processed. Wait briefly, then refresh.',
      409,
      'IDEMPOTENCY_OPERATION_IN_PROGRESS',
    );
  }
  return {
    status: Number(record.response_status),
    body: JSON.parse(record.response_body) as T,
    replayed: true,
  };
}

export function normalizeIdempotencyKey(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw httpError('Idempotency-Key must be a string.', 400, 'INVALID_IDEMPOTENCY_KEY');
  }
  const key = value.trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw httpError(
      'Idempotency-Key must be 8-128 characters using letters, numbers, dot, underscore, colon, or hyphen.',
      400,
      'INVALID_IDEMPOTENCY_KEY',
    );
  }
  return key;
}

export async function runIdempotent<T>(
  conn: Knex,
  input: {
    scope: string;
    key?: string;
    payload: unknown;
  },
  operation: (trx: Knex.Transaction) => Promise<OperationResult<T>>,
): Promise<IdempotentResult<T>> {
  if (!input.key) {
    const result = await conn.transaction(operation);
    return { ...result, replayed: false };
  }

  const hash = requestHash(input.payload);
  const existing = await conn('idempotency_records')
    .where({ scope: input.scope, idempotency_key: input.key })
    .first<StoredRecord>();
  if (existing) return replay<T>(existing, hash);

  try {
    return await conn.transaction(async (trx) => {
      await trx('idempotency_records').insert({
        scope: input.scope,
        idempotency_key: input.key,
        request_hash: hash,
      });

      const result = await operation(trx);
      await trx('idempotency_records')
        .where({ scope: input.scope, idempotency_key: input.key })
        .update({
          response_status: result.status,
          response_body: JSON.stringify(result.body),
        });
      return { ...result, replayed: false };
    });
  } catch (err: any) {
    const isDuplicate = err?.code === 'SQLITE_CONSTRAINT'
      || String(err?.message || '').includes('UNIQUE constraint failed: idempotency_records');
    if (!isDuplicate) throw err;

    const winner = await conn('idempotency_records')
      .where({ scope: input.scope, idempotency_key: input.key })
      .first<StoredRecord>();
    if (!winner) throw err;
    return replay<T>(winner, hash);
  }
}

export async function pruneCompletedIdempotencyRecords(
  conn: Knex,
  retentionDays = DEFAULT_IDEMPOTENCY_RETENTION_DAYS,
) {
  const safeDays = Number.isInteger(retentionDays) && retentionDays >= 7 && retentionDays <= 3650
    ? retentionDays
    : DEFAULT_IDEMPOTENCY_RETENTION_DAYS;
  const cutoff = new Date(Date.now() - safeDays * 86_400_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  return conn('idempotency_records')
    .whereNotNull('response_status')
    .whereNotNull('response_body')
    .where('created_at', '<', cutoff)
    .delete();
}

// One server-side check for every add (POST) that carries an Idempotency-Key
// (docs/ENGINEERING-STANDARDS.md §3). The screens send one with every save
// (shared/ui/requestGuard.ts); the same key again (a retry after a time-out, a
// second press) gets the first answer back instead of a second record. Routes
// that use runIdempotent keep their own, stronger, in-transaction check too.
const WAIT_FOR_FIRST_MS = 15_000;
const ABANDONED_AFTER_MINUTES = 5;
const NOT_RECORDED = /^\/(auth\/|health\/)|\/preview(\/|$)/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function claimKey(conn: Knex, scope: string, key: string, hash: string): Promise<StoredRecord | null> {
  try {
    await conn('idempotency_records').insert({ scope, idempotency_key: key, request_hash: hash });
    return null;
  } catch (err: any) {
    const isDuplicate = err?.code === 'SQLITE_CONSTRAINT'
      || String(err?.message || '').includes('UNIQUE constraint failed: idempotency_records');
    if (!isDuplicate) throw err;
  }
  const existing = await conn('idempotency_records')
    .where({ scope, idempotency_key: key })
    .first<StoredRecord & { created_at: string }>();
  if (!existing) return claimKey(conn, scope, key, hash);
  const abandoned = existing.response_status === null
    && Date.parse(`${String(existing.created_at).replace(' ', 'T')}Z`) < Date.now() - ABANDONED_AFTER_MINUTES * 60_000;
  if (abandoned) {
    await conn('idempotency_records').where({ scope, idempotency_key: key }).whereNull('response_status').delete();
    return claimKey(conn, scope, key, hash);
  }
  return existing;
}

export function idempotentAdds(conn: Knex) {
  return async (req: any, res: any, next: any) => {
    if (req.method !== 'POST') return next();
    const path = `${req.baseUrl || ''}${req.path || ''}`.replace(/^\/api(?=\/)/, '');
    if (NOT_RECORDED.test(path)) return next();
    let key: string | undefined;
    try {
      key = normalizeIdempotencyKey(req.get('Idempotency-Key'));
    } catch (err: any) {
      return res.status(err.httpStatus || 400).json({ success: false, error: err.message, code: err.code });
    }
    if (!key) return next();

    const scope = `http:${path}`.slice(0, 160);
    const hash = requestHash(req.body ?? null);
    try {
      const started = Date.now();
      let existing = await claimKey(conn, scope, key, hash);
      // The same save is still being recorded: wait for its answer.
      while (existing && existing.request_hash === hash && existing.response_status === null
        && Date.now() - started < WAIT_FOR_FIRST_MS) {
        await sleep(200);
        existing = await claimKey(conn, scope, key, hash);
      }
      if (existing) {
        const replayed = replay<unknown>(existing, hash);
        res.set('Idempotent-Replayed', 'true');
        return res.status(replayed.status).json(replayed.body);
      }
    } catch (err: any) {
      if (err?.httpStatus) return res.status(err.httpStatus).json({ success: false, error: err.message, code: err.code });
      return next(err);
    }

    // This request owns the key: keep its answer if it saved something.
    let answer: unknown;
    const sendJson = res.json.bind(res);
    res.json = (body: unknown) => { answer = body; return sendJson(body); };
    let settled = false;
    const settle = async (finished: boolean) => {
      if (settled) return;
      settled = true;
      try {
        const where = { scope, idempotency_key: key };
        if (finished && res.statusCode < 300 && answer !== undefined) {
          await conn('idempotency_records').where(where).update({
            response_status: res.statusCode,
            response_body: JSON.stringify(answer),
          });
        } else {
          // Nothing was saved (refused, failed or cut off): the same key may try again.
          await conn('idempotency_records').where(where).whereNull('response_status').delete();
        }
      } catch (err: any) {
        console.error('[idempotency] could not keep the answer', err?.message);
      }
    };
    res.on('finish', () => { void settle(true); });
    res.on('close', () => { void settle(res.writableFinished); });
    return next();
  };
}
