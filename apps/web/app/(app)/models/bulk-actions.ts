'use server'

import { randomUUID } from 'node:crypto'
import { and, eq, isNull, or } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import {
  BrowseError,
  BulkError,
  MoveError,
  PolicyError,
  assertCan,
  likeModels,
  planBulkMove,
  removeModels,
  resolveBulkModels,
  setCollectionMembershipMany,
  type Action,
  type BulkOutcome,
} from '@pb/core'
import { requireUser } from '@pb/auth'
import { getDb, schema } from '@pb/db'
import { JOB, getStartedQueue } from '@pb/jobs'
import { audit } from '@/lib/audit'

/**
 * The actions behind the selection bar on the models grid.
 *
 * Each is the single-model action of the same name run over a selection: the
 * same permission, checked once for the caller because every one of these
 * permissions is a role rather than something granted per model, and the same
 * domain function per model. What differs is the answer, which lists every
 * model that did not go through and why, so a partial success is shown as one.
 */

export type BulkResult =
  | {
      ok: true
      message: string
      /** Models that were not acted on, each with its own reason. */
      failures: BulkOutcome[]
      /** For a move: the id the activity panel reports it under. */
      batchId?: string
    }
  | { ok: false; error: string }

async function requireAllowed(action: Action) {
  const user = await requireUser()
  assertCan({ id: user.id, role: user.role ?? null, banned: user.banned ?? false }, action)
  return user
}

const plural = (count: number, word = 'model') => `${count} ${word}${count === 1 ? '' : 's'}`

function summary(done: string, failures: BulkOutcome[]): string {
  return failures.length === 0 ? done : `${done} ${plural(failures.length)} skipped, listed below.`
}

/** Libraries a selection could move into, by the same rule as a single move. */
export async function listBulkMoveTargets(): Promise<{ id: string; name: string }[]> {
  try {
    await requireAllowed('model:edit')
  } catch {
    return []
  }
  const rows = await getDb()
    .select({
      id: schema.libraries.id,
      name: schema.libraries.name,
      backend: schema.libraries.backend,
      path: schema.libraries.path,
      s3ConnectionId: schema.libraries.s3ConnectionId,
    })
    .from(schema.libraries)
    .where(
      and(
        or(eq(schema.libraries.kind, 'managed'), eq(schema.libraries.allowWrites, true)),
        isNull(schema.libraries.removalMode),
      ),
    )
    .orderBy(schema.libraries.name)
  return rows
    .filter((row) => (row.backend === 's3' ? Boolean(row.s3ConnectionId) : Boolean(row.path)))
    .map(({ id, name }) => ({ id, name }))
}

/**
 * Checks every model, then queues one move job each.
 *
 * Queued, never done here, for the reason the single move is: a move between
 * backends copies every byte. One job per model rather than one job for the
 * lot, so the worker's own re-check and refusal stay per model, and one model
 * it declines does not stop the rest. The jobs share a batch id, which is what
 * the activity panel groups them by.
 */
export async function bulkMove(
  publicIds: string[],
  destinationLibraryId: string,
): Promise<BulkResult> {
  try {
    const user = await requireAllowed('model:edit')
    const db = getDb()
    const { found, missing } = await resolveBulkModels(db, publicIds)
    const plan = await planBulkMove(db, found, destinationLibraryId)
    const failures = [...missing, ...plan.refused]

    if (plan.accepted.length === 0) {
      return {
        ok: true,
        message: `Nothing was moved: no selected model can go to ${plan.destination.name}.`,
        failures,
      }
    }

    const batchId = randomUUID()
    const queue = await getStartedQueue()
    let queued = 0
    for (const model of plan.accepted) {
      const id = await queue.send(
        JOB.modelMove,
        { modelId: model.id, destinationLibraryId, batchId },
        { singletonKey: `move:${model.id}` },
      )
      // The move queue keeps one waiting job per model; a second is refused.
      if (!id) {
        failures.push({
          publicId: model.publicId,
          name: model.name,
          ok: false,
          error: 'A move of this model is already waiting.',
        })
        continue
      }
      queued++
      await audit(
        user,
        'model.moved',
        { type: 'model', id: model.publicId, label: model.name },
        { from: model.sourceLibraryName, to: plan.destination.name, batchId },
      )
    }

    revalidatePath('/models')
    return {
      ok: true,
      message: summary(
        queued > 0
          ? `Moving ${plural(queued)} to ${plan.destination.name}. Progress shows in the corner.`
          : 'Nothing was moved.',
        failures,
      ),
      failures,
      batchId: queued > 0 ? batchId : undefined,
    }
  } catch (error) {
    return fail(error, 'Could not start that move.')
  }
}

/** Adds the selection to a collection, or takes it out. */
export async function bulkSetCollection(
  publicIds: string[],
  collectionId: string,
  member: boolean,
): Promise<BulkResult> {
  try {
    await requireAllowed('collection:edit')
    const db = getDb()
    const { found, missing } = await resolveBulkModels(db, publicIds)
    const { collectionName } = await setCollectionMembershipMany(db, collectionId, found, member)

    revalidatePath('/collections')
    revalidatePath('/models')
    return {
      ok: true,
      message: summary(
        member
          ? `Added ${plural(found.length)} to ${collectionName}.`
          : `Took ${plural(found.length)} out of ${collectionName}.`,
        missing,
      ),
      failures: missing,
    }
  } catch (error) {
    return fail(error, 'Could not update the collection.')
  }
}

/** Likes the whole selection; anything already liked stays liked. */
export async function bulkLike(publicIds: string[]): Promise<BulkResult> {
  try {
    const user = await requireAllowed('like:toggle')
    const db = getDb()
    const { found, missing } = await resolveBulkModels(db, publicIds)
    await likeModels(db, user.id, found)

    revalidatePath('/lists')
    return {
      ok: true,
      message: summary(`Liked ${plural(found.length)}.`, missing),
      failures: missing,
    }
  } catch (error) {
    return fail(error, 'Could not save that.')
  }
}

/** Forgets the selection. Files stay exactly where they are. */
export async function bulkRemove(publicIds: string[]): Promise<BulkResult> {
  try {
    const user = await requireAllowed('model:delete')
    const db = getDb()
    const { found, missing } = await resolveBulkModels(db, publicIds)

    const libraries = await db
      .select({ id: schema.libraries.id, name: schema.libraries.name })
      .from(schema.libraries)
    const libraryName = new Map(libraries.map((row) => [row.id, row.name]))

    const outcomes = await removeModels(db, found, user.id)
    for (const outcome of outcomes) {
      if (!outcome.ok) continue
      await audit(
        user,
        'model.deleted',
        { type: 'model', id: outcome.publicId, label: outcome.name },
        { library: libraryName.get(outcome.libraryId), filesKept: true, bulk: true },
      )
    }

    const failures = [
      ...missing,
      ...outcomes.filter((outcome) => !outcome.ok).map(({ libraryId: _, ...rest }) => rest),
    ]
    const removed = outcomes.filter((outcome) => outcome.ok).length

    revalidatePath('/models')
    revalidatePath('/admin/libraries')
    revalidatePath('/')
    return {
      ok: true,
      message: summary(
        `Removed ${plural(removed)}. Their files are still on disk, and you can restore them from the library settings.`,
        failures,
      ),
      failures,
    }
  } catch (error) {
    return fail(error, 'Could not remove those models.')
  }
}

function fail(error: unknown, fallback: string): BulkResult {
  if (error instanceof BulkError || error instanceof MoveError || error instanceof BrowseError) {
    return { ok: false, error: error.message }
  }
  if (error instanceof PolicyError) return { ok: false, error: 'Not permitted.' }
  console.error('[bulk]', error)
  return { ok: false, error: fallback }
}
