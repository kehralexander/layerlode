import { setTimeout as delay } from 'node:timers/promises'
import { and, eq, sql } from 'drizzle-orm'
import { schema, type Database } from '@pb/db'

/** A live lease is issued only while this process holds the database lock. */
export interface LibraryScanLock {
  readonly libraryId: string
}
const leases = new WeakMap<LibraryScanLock, Database>()

/** The transaction each lease's lock lives in, to ask whether it still does. */
type LockHolder = Pick<Database, 'execute'>
const holders = new WeakMap<LibraryScanLock, LockHolder>()

/**
 * The scan lock was held when the scan began and is not any more.
 *
 * The lock lives as long as one Postgres session, and a session can end under a
 * running scan: the database restarts, the connection drops, a timeout ends an
 * idle transaction. Postgres then hands the lock to the next scanner while this
 * one, writing through other pooled connections, would carry on regardless.
 */
export class LibraryScanLockLostError extends Error {
  constructor(libraryId: string, options?: ErrorOptions) {
    super(`The scan lock for library ${libraryId} was lost; stopping before writing more`, options)
    this.name = 'LibraryScanLockLostError'
  }
}

export function assertLibraryScanLock(lease: LibraryScanLock, db: Database, libraryId: string) {
  if (lease.libraryId !== libraryId || leases.get(lease) !== db) {
    throw new Error('A live library scan lock is required')
  }
}

/**
 * Proves the lock is still held, by a round trip on the connection holding it.
 *
 * A transaction-scoped advisory lock is released only when its transaction
 * ends, and a transaction that has ended (its session gone, or aborted) answers
 * no further query. So a query that succeeds there means the lock is still
 * ours. Call it before writes another scanner could be making too.
 */
export async function confirmLibraryScanLock(lease: LibraryScanLock): Promise<void> {
  const holder = holders.get(lease)
  if (!holder) throw new LibraryScanLockLostError(lease.libraryId)
  try {
    await holder.execute(sql`SELECT 1`)
  } catch (cause) {
    throw new LibraryScanLockLostError(lease.libraryId, { cause })
  }
}

function tryLock(transaction: LockHolder, libraryId: string) {
  return transaction.execute<{ acquired: boolean }>(sql`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${'printbench:library-scan:' + libraryId}, 0)) AS acquired
  `)
}

/**
 * A scan and publication of imported files share one library-wide mutex across
 * worker processes. The lock connection holds no row changes: normal queries
 * still expose scan/import progress. Try-lock retries release their connection
 * while waiting, so competing scans cannot consume the entire database pool.
 */
export async function withLibraryScanLock<T>(
  db: Database,
  libraryId: string,
  work: (lease: LibraryScanLock) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  for (;;) {
    signal?.throwIfAborted()
    const result = await db.transaction(async (transaction) => {
      const locked = await tryLock(transaction, libraryId)
      if (!locked.rows[0]?.acquired) return { acquired: false as const }
      signal?.throwIfAborted()
      const lease = Object.freeze({ libraryId })
      leases.set(lease, db)
      holders.set(lease, transaction)
      try {
        return { acquired: true as const, value: await work(lease) }
      } finally {
        leases.delete(lease)
        holders.delete(lease)
      }
    })
    if (result.acquired) return result.value
    await delay(50, undefined, { signal })
  }
}

/**
 * Marks scans left "running" by a scanner that no longer exists as failed.
 *
 * A worker killed mid-scan leaves its run "running" for good, and a running
 * scan blocks every move in that library. A run is only abandoned if nobody
 * holds its library's scan lock: a live scanner (or an import publishing into
 * the library) holds it for the whole run, so taking it here proves none is
 * there, and holding it while updating keeps a new scan from starting halfway.
 * Libraries whose lock is busy are left for the next pass.
 *
 * Returns how many runs were recovered.
 */
export async function recoverAbandonedScans(db: Database): Promise<number> {
  const libraries = await db
    .selectDistinct({ libraryId: schema.scanRuns.libraryId })
    .from(schema.scanRuns)
    .where(eq(schema.scanRuns.status, 'running'))

  let recovered = 0
  for (const { libraryId } of libraries) {
    recovered += await db.transaction(async (transaction) => {
      const locked = await tryLock(transaction, libraryId)
      if (!locked.rows[0]?.acquired) return 0
      const runs = await transaction
        .update(schema.scanRuns)
        .set({
          status: 'failed',
          finishedAt: new Date(),
          errors: [{ reason: 'The scan was interrupted before it finished.' }],
        })
        .where(and(eq(schema.scanRuns.libraryId, libraryId), eq(schema.scanRuns.status, 'running')))
        .returning({ id: schema.scanRuns.id })
      return runs.length
    })
  }
  return recovered
}
