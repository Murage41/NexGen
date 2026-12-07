import type { Knex } from 'knex';

// Tables and columns only ever appear (through migrations at start-up); they
// never disappear while NexGen runs. So once one is seen it is remembered,
// instead of asking the database again on every screen (Today asked 30 times).
// Kept per database file, so test suites with their own databases stay apart.
const seen = new Set<string>();

function databaseOf(conn: Knex): string {
  const connection: any = (conn as any)?.client?.config?.connection;
  return String(connection?.filename ?? 'default');
}

export async function hasTable(conn: Knex, table: string): Promise<boolean> {
  const key = `${databaseOf(conn)}|${table}`;
  if (seen.has(key)) return true;
  const exists = await conn.schema.hasTable(table);
  if (exists) seen.add(key);
  return exists;
}

export async function hasColumn(conn: Knex, table: string, column: string): Promise<boolean> {
  const key = `${databaseOf(conn)}|${table}.${column}`;
  if (seen.has(key)) return true;
  const exists = await conn.schema.hasColumn(table, column);
  if (exists) seen.add(key);
  return exists;
}
