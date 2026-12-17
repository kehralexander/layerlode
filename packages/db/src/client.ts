import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema/index'

export type Database = ReturnType<typeof createDb>['db']

/**
 * Postgres returns bigint as a string to avoid precision loss. Our bigint
 * columns hold file sizes and epoch milliseconds, both far inside JS safe
 * integer range, so parse them to numbers and spare every call site a
 * BigInt conversion.
 */
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v))

let cached: { pool: pg.Pool; db: ReturnType<typeof drizzle<typeof schema>> } | undefined

export function createDb(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.')
  }

  const pool = new pg.Pool({
    connectionString,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
  })

  /*
   * A connection that dies (Postgres restarted, the network dropped, an admin
   * ended the session) emits 'error', and an 'error' event nobody listens to
   * ends the whole process: one lost connection would take every running job
   * with it. The pool reports its idle clients' errors on itself; a client
   * that is checked out reports on the client, which is how the library scan
   * lock, a transaction left open while its scan runs elsewhere, finds out.
   * Either way the next query on that connection fails with the error, and
   * that is where callers handle it, so here it is only logged.
   */
  const warn = (error: Error) => console.warn(`[db] connection lost: ${error.message}`)
  pool.on('error', warn)
  pool.on('connect', (client) => client.on('error', warn))

  return { pool, db: drizzle(pool, { schema }) }
}

/**
 * Process-wide singleton. Both the web and worker processes are long-lived, so
 * a single pool per process is what we want.
 */
export function getDb() {
  cached ??= createDb()
  return cached.db
}

export function getPool() {
  cached ??= createDb()
  return cached.pool
}

export async function closeDb() {
  await cached?.pool.end()
  cached = undefined
}
