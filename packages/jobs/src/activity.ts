import type { Db as IDatabase } from 'pg-boss'
import { JOB } from './names'

export interface ActivityJob {
  id: string
  name: typeof JOB.libraryScan | typeof JOB.healthDetect
  state: 'created' | 'retry' | 'active' | 'completed' | 'cancelled' | 'failed'
  libraryId: string | null
  startedOn: Date | null
  createdOn: Date
  completedOn: Date | null
}

/** Read activity without bootstrapping the queue or exposing its payloads/errors. */
export async function activityJobs(
  db: IDatabase,
  schema = 'pgboss',
  trackedIds: string[] = [],
): Promise<ActivityJob[]> {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema)) throw new Error('Invalid queue schema')
  const exists = await db.executeSql('SELECT to_regclass($1) AS table_name', [`${schema}.job`])
  if (!exists.rows[0]?.table_name) return []
  const result = await db.executeSql(
    `SELECT id, name, state, data->>'libraryId' AS "libraryId",
            started_on AS "startedOn", created_on AS "createdOn", completed_on AS "completedOn"
     FROM "${schema}".job
     WHERE name = ANY($1::text[])
       AND (state IN ('created', 'retry', 'active') OR completed_on > now() - interval '5 minutes'
            OR id = ANY($2::uuid[]))
     ORDER BY created_on, id`,
    [[JOB.libraryScan, JOB.healthDetect], trackedIds],
  )
  return result.rows as ActivityJob[]
}

export interface MoveBatchJob {
  id: string
  batchId: string
  state: ActivityJob['state']
  modelId: string
  destinationLibraryId: string
  createdOn: Date
  startedOn: Date | null
  completedOn: Date | null
}

/**
 * Every job of each bulk move that is still worth showing.
 *
 * A batch is shown whole or not at all. Picking jobs one by one with the same
 * window as scans would drop the first moves of a long batch once they were
 * five minutes old, and the progress would count backwards; so the window
 * picks batches, and then every job in them is read.
 */
export async function moveBatchJobs(
  db: IDatabase,
  schema = 'pgboss',
  trackedIds: string[] = [],
): Promise<MoveBatchJob[]> {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema)) throw new Error('Invalid queue schema')
  const exists = await db.executeSql('SELECT to_regclass($1) AS table_name', [`${schema}.job`])
  if (!exists.rows[0]?.table_name) return []
  const result = await db.executeSql(
    `SELECT id, state, data->>'batchId' AS "batchId", data->>'modelId' AS "modelId",
            data->>'destinationLibraryId' AS "destinationLibraryId",
            started_on AS "startedOn", created_on AS "createdOn", completed_on AS "completedOn"
     FROM "${schema}".job
     WHERE name = $1 AND data ? 'batchId'
       AND data->>'batchId' IN (
         SELECT data->>'batchId' FROM "${schema}".job
         WHERE name = $1 AND data ? 'batchId'
           AND (state IN ('created', 'retry', 'active') OR completed_on > now() - interval '5 minutes'
                OR data->>'batchId' = ANY($2::text[])))
     ORDER BY created_on, id`,
    [JOB.modelMove, trackedIds],
  )
  return result.rows as MoveBatchJob[]
}
