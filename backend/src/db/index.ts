import pg from "pg";
import { config } from "../config.js";

export type Tx = pg.PoolClient;

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

// Embeddings are only ever written (as pgvector text literals), never read back,
// so no custom type parser is registered.

/**
 * Principle II: every query against an owned table runs inside this function.
 * It opens a transaction and sets `app.user_id` for that transaction only, so the
 * row-level security policies limit every statement to the caller's rows.
 */
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Transactions on auth-only tables (users, sessions), which are not owner-scoped. */
export async function withAuthTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Calls to SECURITY DEFINER job functions (no user context). */
export async function systemQuery<R extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
  return pool.query<R>(sql, params);
}

/** pgvector text literal, e.g. "[0.1,0.2]". */
export function toVectorSql(v: ArrayLike<number>): string {
  return `[${Array.from(v).join(",")}]`;
}
