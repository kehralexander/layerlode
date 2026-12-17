import { sql } from 'drizzle-orm'
import type { Database } from '@pb/db'
import type { UpdateStatus } from '@pb/core'
import { activityJobs, moveBatchJobs, JOB, type MoveBatchJob } from '@pb/jobs'
import { derivedWorkFileSql } from '@pb/core'
import type { Db as IDatabase } from 'pg-boss'

export interface Activity {
  id: string
  kind: 'processing' | 'scan' | 'health' | 'move' | 'update'
  /** `available` is a standing notice, not work: it has no end of its own. */
  state: 'queued' | 'running' | 'completed' | 'failed' | 'available'
  label: string
  href: '/models' | '/admin/libraries' | '/admin/health' | '/admin/settings'
  count?: number
  failures?: number
  createdAt?: string
  /** The release being announced, so a dismissal survives a reload. */
  version?: string
}

/** The id is stable so one notice is reused as releases come and go. */
export const UPDATE_ACTIVITY_ID = 'update-available'

/**
 * The "a new version is out" notice, or nothing at all.
 *
 * Only an upgrade someone can act on is announced: a failed check, an
 * unreadable version and an up-to-date instance are all silence. The activity
 * feed is read every few seconds, and a row that says nothing new would be a
 * permanent fixture in the corner of the screen.
 */
export function updateActivity(status: UpdateStatus | null): Activity | null {
  if (!status?.updateAvailable || !status.latestVersion) return null
  return {
    id: UPDATE_ACTIVITY_ID,
    kind: 'update',
    state: 'available',
    label: `Layerlode ${status.latestVersion} is available`,
    href: '/admin/settings',
    version: status.latestVersion,
  }
}

/**
 * Model counts include every library, even when none of its cards are mounted.
 *
 * `includeMoves` is separate from `includeOperations` because the people who
 * move models are members, who are not shown scans and health checks: a bulk
 * move they started is theirs to watch.
 */
export async function readActivity(
  db: Database,
  queueDb: IDatabase,
  includeOperations: boolean,
  trackedIds: string[] = [],
  includeMoves = false,
): Promise<Activity[]> {
  const [models, jobs, moves] = await Promise.all([
    db.execute<{ pending: number; failed: number }>(sql`
      SELECT count(*) FILTER (WHERE pending)::int AS pending,
             count(*) FILTER (WHERE failed AND NOT pending)::int AS failed
      FROM (
        SELECT m.id,
          bool_or(f.thumb_state = 'pending') AS pending,
          bool_or(f.thumb_state = 'failed') AS failed
        FROM models m
        JOIN model_files f ON f.model_id = m.id
        WHERE m.missing_at IS NULL AND f.missing_at IS NULL AND ${derivedWorkFileSql('f')}
          AND f.thumb_state IN ('pending', 'failed')
        GROUP BY m.id
      ) processing
    `),
    includeOperations ? activityJobs(queueDb, 'pgboss', trackedIds) : Promise.resolve([]),
    includeMoves ? moveBatchJobs(queueDb, 'pgboss', trackedIds) : Promise.resolve([]),
  ])
  const { pending = 0, failed = 0 } = models.rows[0] ?? {}
  const activities: Activity[] = [
    {
      id: 'model-processing',
      kind: 'processing',
      state: pending ? 'running' : 'completed',
      label: pending
        ? `Processing ${pending} model${pending === 1 ? '' : 's'}…`
        : 'Model processing finished',
      href: '/models',
      count: pending,
      failures: failed,
    },
  ]
  const batches = await moveActivities(db, moves)
  if (includeOperations || includeMoves) {
    const returnedIds = new Set([...jobs, ...batches].map((job) => job.id))
    for (const id of trackedIds) {
      if (!returnedIds.has(id))
        activities.push({
          id,
          kind: includeOperations ? 'scan' : 'move',
          state: 'failed',
          label: 'Background task status is no longer available',
          href: includeOperations ? '/admin/libraries' : '/models',
        })
    }
  }
  activities.push(...batches)
  if (!jobs.length) return activities

  const libraries = await db.execute<{ id: string; name: string }>(
    sql`SELECT id, name FROM libraries`,
  )
  const names = new Map(libraries.rows.map((library) => [library.id, library.name]))
  // A refused scan completes its queue job normally. Read its audit record so
  // an unmounted drive/mass disappearance cannot be announced as a success.
  const scans = await db.execute<{ library_id: string; started_at: Date; status: string }>(sql`
    SELECT library_id, started_at, status FROM scan_runs
    WHERE started_at >= ${new Date(Math.min(...jobs.map((job) => new Date(job.startedOn ?? job.createdOn).getTime())))}
    ORDER BY started_at DESC
  `)
  for (const job of jobs) {
    if (job.libraryId && !names.has(job.libraryId)) {
      if (trackedIds.includes(job.id))
        activities.push({
          id: job.id,
          kind: 'scan',
          state: 'failed',
          label: 'This task’s library is no longer available',
          href: '/admin/libraries',
        })
      continue
    }
    const kind = job.name === JOB.libraryScan ? 'scan' : 'health'
    let state: Activity['state'] =
      job.state === 'active'
        ? 'running'
        : job.state === 'created' || job.state === 'retry'
          ? 'queued'
          : job.state === 'completed'
            ? 'completed'
            : 'failed'
    if (kind === 'scan' && state === 'completed' && job.startedOn && job.completedOn) {
      const run = scans.rows.find(
        (scan) =>
          scan.library_id === job.libraryId &&
          new Date(scan.started_at) >= new Date(job.startedOn!) &&
          new Date(scan.started_at) <= new Date(job.completedOn!),
      )
      if (run && run.status !== 'succeeded') state = 'failed'
    }
    const target = job.libraryId ? `“${names.get(job.libraryId)}”` : 'libraries'
    const label =
      kind === 'scan'
        ? state === 'running'
          ? `Scanning ${target}…`
          : state === 'queued'
            ? `Scan queued for ${target}`
            : state === 'completed'
              ? `Scan finished for ${target}`
              : `Scan needs attention: ${target}`
        : state === 'running'
          ? `Checking health of ${target}…`
          : state === 'queued'
            ? `Health check queued for ${target}`
            : state === 'completed'
              ? `Health check finished for ${target}`
              : `Health check needs attention: ${target}`
    activities.push({
      id: job.id,
      kind,
      state,
      label,
      href: kind === 'scan' ? '/admin/libraries' : '/admin/health',
      createdAt: new Date(job.createdOn).toISOString(),
    })
  }
  return activities
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * One row per bulk move, however many models it holds.
 *
 * A queue job that completed is not proof the model moved: the worker declines
 * a move that became impossible after it was queued (a library turned
 * read-only, a scan started, the spot was taken) and completes the job
 * normally, because retrying a considered "no" gets the same answer. So
 * whether each model arrived is read from where the model is now, and a batch
 * where any did not is reported as needing attention rather than as done.
 */
export async function moveActivities(db: Database, jobs: MoveBatchJob[]): Promise<Activity[]> {
  if (!jobs.length) return []
  const modelIds = [...new Set(jobs.map((job) => job.modelId))]
  const libraryIds = [...new Set(jobs.map((job) => job.destinationLibraryId))]
  const [locations, libraries] = await Promise.all([
    db.execute<{ id: string; library_id: string }>(
      sql`SELECT id, library_id FROM models WHERE id IN (${sql.join(
        modelIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    ),
    db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM libraries WHERE id IN (${sql.join(
        libraryIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    ),
  ])
  const libraryOf = new Map(locations.rows.map((row) => [row.id, row.library_id]))
  const names = new Map(libraries.rows.map((row) => [row.id, row.name]))

  const batches = new Map<string, MoveBatchJob[]>()
  for (const job of jobs) batches.set(job.batchId, [...(batches.get(job.batchId) ?? []), job])

  const activities: Activity[] = []
  for (const [batchId, members] of batches) {
    const total = members.length
    let waiting = 0
    let running = 0
    let moved = 0
    for (const job of members) {
      if (job.state === 'created' || job.state === 'retry') waiting++
      else if (job.state === 'active') running++
      else if (job.state === 'completed' && libraryOf.get(job.modelId) === job.destinationLibraryId)
        moved++
    }
    const finished = total - waiting - running
    const problems = finished - moved
    const state: Activity['state'] =
      running > 0 || (waiting > 0 && finished > 0)
        ? 'running'
        : waiting > 0
          ? 'queued'
          : problems > 0
            ? 'failed'
            : 'completed'
    const destination = names.get(members[0]!.destinationLibraryId)
    const target = destination ? `“${destination}”` : 'another library'
    const label =
      state === 'running'
        ? `Moving ${plural(total, 'model')} to ${target}: ${finished} done…`
        : state === 'queued'
          ? `Move of ${plural(total, 'model')} to ${target} queued`
          : state === 'completed'
            ? `Moved ${plural(total, 'model')} to ${target}`
            : `Moved ${moved} of ${plural(total, 'model')} to ${target}; ${problems} could not be moved`
    activities.push({
      id: batchId,
      kind: 'move',
      state,
      label,
      href: '/models',
      count: total,
      failures: problems,
      createdAt: new Date(members[0]!.createdOn).toISOString(),
    })
  }
  return activities
}
