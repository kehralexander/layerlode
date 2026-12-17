import { eq, inArray, sql } from 'drizzle-orm'
import type { Database } from '@pb/db'
import { schema } from '@pb/db'
import { normalizePath } from '../library/paths'
import { createStorageAdapter } from '../storage/factory'
import type { StorageAdapter } from '../storage/types'
import { BrowseError, addModelToCollection, removeModelFromCollection } from './browse-service'
import { DeleteError, removeModel } from './delete-service'
import { ensureLikedList } from './list-service'
import { MoveError, assertMoveAllowed } from './move-service'
import { resolveLibraryLocation } from './s3-connection-service'

/**
 * Acting on several models at once, from the library grid.
 *
 * Every bulk action here is the single-model action run once per model, with
 * the same checks and the same domain functions, rather than a set-based
 * shortcut with its own idea of what is allowed. The single paths are where the
 * rules were worked out; a second, looser copy of them for the bulk case would
 * be how a selection of fifty slips past a refusal that one model would get.
 *
 * Results are per model. One model that cannot be moved, because a library is
 * read-only or something already sits at its path, says why and leaves the
 * other forty-nine to go ahead: the same answer the single path gives for that
 * one model, and the one a person working through a selection can act on.
 */

/** A page of the grid is 48; this is a sanity bound, not a feature limit. */
export const BULK_LIMIT = 200

export class BulkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BulkError'
  }
}

export interface BulkModel {
  id: string
  publicId: string
  name: string
  libraryId: string
  path: string
  isPackage: boolean
}

/*
 * A package is not offered "Move" or "Remove" on its own page: it is a folder
 * of child models declared by its sidecar, and both are done to the folder
 * rather than from here. A selection must not become the way around that.
 */
const PACKAGE_REFUSAL = {
  move: 'A package cannot be moved from here.',
  remove: 'A package cannot be removed from here.',
}

export interface BulkOutcome {
  publicId: string
  /** Absent only when the model was not found at all. */
  name?: string
  ok: boolean
  error?: string
}

/**
 * The selected models, in the order they were selected.
 *
 * Public ids are what the browser knows. Ones that no longer resolve are
 * reported rather than dropped, since a model removed in another tab is
 * exactly the case a person would otherwise read as the action not working.
 */
export async function resolveBulkModels(
  db: Database,
  publicIds: readonly string[],
): Promise<{ found: BulkModel[]; missing: BulkOutcome[] }> {
  const unique = [...new Set(publicIds.filter((id) => typeof id === 'string' && id.length > 0))]
  if (unique.length === 0) throw new BulkError('Select at least one model.')
  if (unique.length > BULK_LIMIT) {
    throw new BulkError(`Select at most ${BULK_LIMIT} models at a time.`)
  }

  const rows = await db
    .select({
      id: schema.models.id,
      publicId: schema.models.publicId,
      name: schema.models.name,
      libraryId: schema.models.libraryId,
      path: schema.models.path,
      isPackage: schema.models.isPackage,
    })
    .from(schema.models)
    .where(inArray(schema.models.publicId, unique))

  const byPublicId = new Map(rows.map((row) => [row.publicId, row]))
  const found: BulkModel[] = []
  const missing: BulkOutcome[] = []
  for (const publicId of unique) {
    const row = byPublicId.get(publicId)
    if (row) found.push(row)
    else missing.push({ publicId, ok: false, error: 'That model no longer exists.' })
  }
  return { found, missing }
}

/**
 * Adds every model to the user's liked list.
 *
 * Deliberately "like", not "toggle": the single heart flips, but flipping a
 * mixed selection would unlike whatever was already liked, which nobody
 * selecting things to like means.
 */
export async function likeModels(
  db: Database,
  userId: string,
  models: readonly BulkModel[],
): Promise<BulkOutcome[]> {
  if (models.length === 0) return []
  const listId = await ensureLikedList(db, userId)
  const ids = models.map((model) => model.id)
  await db.execute(sql`
    INSERT INTO list_items (list_id, model_id)
    SELECT ${listId}, id FROM models WHERE id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})
    ON CONFLICT DO NOTHING`)
  return models.map((model) => ({ publicId: model.publicId, name: model.name, ok: true }))
}

/**
 * Puts every model into, or takes it out of, one collection.
 *
 * Checked up front that the collection still exists: inserting into one that
 * was deleted in another tab would otherwise fail on its foreign key once per
 * model, which reads as fifty errors for one cause.
 */
export async function setCollectionMembershipMany(
  db: Database,
  collectionId: string,
  models: readonly BulkModel[],
  member: boolean,
): Promise<{ collectionName: string; outcomes: BulkOutcome[] }> {
  const collection = await db
    .select({ name: schema.collections.name })
    .from(schema.collections)
    .where(eq(schema.collections.id, collectionId))
    .limit(1)
  if (!collection[0]) throw new BrowseError('That collection no longer exists.')

  const outcomes: BulkOutcome[] = []
  for (const model of models) {
    if (member) await addModelToCollection(db, collectionId, model.id)
    else await removeModelFromCollection(db, collectionId, model.id)
    outcomes.push({ publicId: model.publicId, name: model.name, ok: true })
  }
  return { collectionName: collection[0].name, outcomes }
}

/**
 * Forgets every model, leaving every file where it is.
 *
 * One `removeModel` per model, so each records its exclusion exactly as the
 * single remove does, and a model that vanished in the meantime is reported
 * on its own line rather than failing the rest.
 */
export async function removeModels(
  db: Database,
  models: readonly BulkModel[],
  userId?: string,
): Promise<(BulkOutcome & { libraryId: string })[]> {
  const outcomes: (BulkOutcome & { libraryId: string })[] = []
  for (const model of models) {
    if (model.isPackage) {
      outcomes.push({
        publicId: model.publicId,
        name: model.name,
        libraryId: model.libraryId,
        ok: false,
        error: PACKAGE_REFUSAL.remove,
      })
      continue
    }
    try {
      await removeModel(db, model.id, userId)
      outcomes.push({
        publicId: model.publicId,
        name: model.name,
        libraryId: model.libraryId,
        ok: true,
      })
    } catch (error) {
      if (!(error instanceof DeleteError)) throw error
      outcomes.push({
        publicId: model.publicId,
        name: model.name,
        libraryId: model.libraryId,
        ok: false,
        error: error.message,
      })
    }
  }
  return outcomes
}

type LibraryRow = typeof schema.libraries.$inferSelect

export interface BulkMovePlan {
  destination: { id: string; name: string }
  /** Checked and ready to queue, one job each. */
  accepted: (BulkModel & { sourceLibraryName: string })[]
  /** Refused now, with the reason the single move would have given. */
  refused: BulkOutcome[]
}

/**
 * Which of the selected models can move to a library, and why the rest cannot.
 *
 * Every model goes through `assertMoveAllowed`, the same check the single move
 * button makes and the worker makes again before moving anything. On top of
 * that, one rule only a selection can break: two selected models from
 * different libraries that share a path would both pass the check, since
 * neither has arrived yet, and the second would then be refused by the worker
 * after the first took the spot. That is caught here, where it can still be
 * said to the person who chose them.
 */
export async function planBulkMove(
  db: Database,
  models: readonly BulkModel[],
  destinationLibraryId: string,
  adapterFor: (library: LibraryRow) => Promise<StorageAdapter> = async (library) =>
    createStorageAdapter(await resolveLibraryLocation(db, library)),
): Promise<BulkMovePlan> {
  const destinationRows = await db
    .select()
    .from(schema.libraries)
    .where(eq(schema.libraries.id, destinationLibraryId))
    .limit(1)
  const destinationRow = destinationRows[0]
  if (!destinationRow) throw new MoveError('That library no longer exists.')
  if (destinationRow.removalMode) throw new MoveError('That library is being removed.')

  const sourceIds = [...new Set(models.map((model) => model.libraryId))]
  const sources =
    sourceIds.length === 0
      ? []
      : await db.select().from(schema.libraries).where(inArray(schema.libraries.id, sourceIds))
  const sourceById = new Map(sources.map((row) => [row.id, row]))

  const destination = await adapterFor(destinationRow)
  const adapters = new Map<string, StorageAdapter>()

  const accepted: BulkMovePlan['accepted'] = []
  const refused: BulkOutcome[] = []
  const claimed = new Map<string, string>()

  for (const model of models) {
    const refuse = (error: string) =>
      refused.push({ publicId: model.publicId, name: model.name, ok: false, error })

    if (model.isPackage) {
      refuse(PACKAGE_REFUSAL.move)
      continue
    }
    const sourceRow = sourceById.get(model.libraryId)
    if (!sourceRow) {
      refuse('Its library no longer exists.')
      continue
    }
    if (sourceRow.removalMode) {
      refuse('Its library is being removed, which moves its models itself.')
      continue
    }

    try {
      let source = adapters.get(sourceRow.id)
      if (!source) {
        source = await adapterFor(sourceRow)
        adapters.set(sourceRow.id, source)
      }
      const { destinationPath } = await assertMoveAllowed(db, source, destination, model.id)

      const key = normalizePath(destinationPath)
      const other = claimed.get(key)
      if (other) {
        refuse(`"${other}", also selected, would land at ${destinationPath} too.`)
        continue
      }
      claimed.set(key, model.name)
      accepted.push({ ...model, sourceLibraryName: sourceRow.name })
    } catch (error) {
      if (!(error instanceof MoveError)) throw error
      refuse(error.message)
    }
  }

  return { destination: { id: destinationRow.id, name: destinationRow.name }, accepted, refused }
}
