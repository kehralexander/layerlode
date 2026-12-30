import { and, eq, inArray } from 'drizzle-orm'
import type { Database } from '@pb/db'
import { schema } from '@pb/db'
import { basename, dirname, joinPath, segments } from '../library/paths'
import { folderNameFor, modelFolderName } from '../library/upload-plan'
import type { StorageAdapter } from '../storage/types'
import { syncSidecar } from './model-service'

/**
 * Turning a single-file model into a folder model, so files can be added to it.
 *
 * A loose "dragon.stl" has nowhere to put a second file: its path IS the file.
 * Moving it into "dragon/dragon.stl" on disk alone would look, to the next
 * scan, like one model vanishing and an unrelated one appearing — losing the
 * tags, notes, print history, collections and share link hanging off the old
 * row. So the row is re-pointed at the new folder in the same step, and the
 * scan afterwards finds a folder model that already exists.
 *
 * The file row keeps its id and its filename: a loose file's filename is its
 * basename, which is exactly its name inside the new folder.
 */

export class FolderConversionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FolderConversionError'
  }
}

export interface FolderConversionTarget {
  model: {
    id: string
    libraryId: string
    path: string
    isFileModel: boolean
    missingAt: Date | null
  }
  library: { groupingMode: 'deepest' | 'top_level' | 'flat'; groupingDepth: number | null }
}

export async function convertFileModelToFolder(
  db: Database,
  storage: StorageAdapter,
  target: FolderConversionTarget,
): Promise<{ path: string }> {
  const { model, library } = target
  if (!model.isFileModel) return { path: model.path }
  if (model.missingAt) throw new FolderConversionError('This model is missing from disk.')

  const parent = dirname(model.path)

  // `flat` only treats folders at one exact depth as models. Anywhere else the
  // new folder would be a container, and its file a loose model again.
  if (
    library.groupingMode === 'flat' &&
    segments(parent).length + 1 !== (library.groupingDepth ?? 1)
  ) {
    throw new FolderConversionError(
      'This library only groups folders at a fixed depth into models, so this file cannot get a folder of its own here.',
    )
  }

  const folder = await freeFolder(
    db,
    model.libraryId,
    parent,
    folderNameFor(model.path),
    await namesIn(storage, parent),
  )
  const from = model.path
  const to = joinPath(folder, basename(model.path))

  await storage.move(from, to)
  try {
    await db
      .update(schema.models)
      .set({ path: folder, isFileModel: false, updatedAt: new Date() })
      .where(and(eq(schema.models.id, model.id), eq(schema.models.isFileModel, true)))
  } catch (error) {
    // The row still says the file is where it was; put it back there.
    await storage.move(to, from).catch(() => undefined)
    throw error
  }

  // A folder can hold the sidecar a loose file never could. Best effort: the
  // conversion itself already succeeded.
  await syncSidecar(db, model.id).catch(() => false)

  return { path: folder }
}

/**
 * A free top-level folder for each model about to be uploaded, by the name
 * asked for.
 *
 * Settled for the whole upload at once, because its files arrive one by one
 * and in any order: a file finding the folder taken cannot tell the rest of
 * its own model from somebody else's. Reusing a folder that was already there
 * would merge two models that happen to share a name, and overwrite files.
 */
export async function freeUploadFolders(
  db: Database,
  storage: StorageAdapter,
  libraryId: string,
  names: string[],
): Promise<Record<string, string>> {
  if (names.length === 0) return {}
  const taken = await namesIn(storage, '')
  const folders: Record<string, string> = {}
  for (const name of new Set(names)) {
    // The names come from a browser.
    const folder = await freeFolder(db, libraryId, '', modelFolderName(name), taken)
    taken.add(folder.toLowerCase())
    folders[name] = folder
  }
  return folders
}

async function namesIn(storage: StorageAdapter, parent: string): Promise<Set<string>> {
  return new Set((await storage.list(parent)).map((entry) => basename(entry.path).toLowerCase()))
}

/**
 * A folder path nothing occupies — on disk, in another model row (a missing one
 * still owns its path for its grace period), or in the removed-models list,
 * which would make the next scan skip the folder entirely.
 */
async function freeFolder(
  db: Database,
  libraryId: string,
  parent: string,
  name: string,
  /** Lowercased names already in `parent`. */
  onDisk: Set<string>,
): Promise<string> {
  const candidates = [name, ...Array.from({ length: 99 }, (_, i) => `${name} (${i + 1})`)]
    .filter((candidate) => !onDisk.has(candidate.toLowerCase()))
    .map((candidate) => joinPath(parent, candidate))
  if (candidates.length === 0) throw new FolderConversionError('No free folder name was found.')

  const [models, exclusions] = await Promise.all([
    db
      .select({ path: schema.models.path })
      .from(schema.models)
      .where(and(eq(schema.models.libraryId, libraryId), inArray(schema.models.path, candidates))),
    db
      .select({ path: schema.modelExclusions.path })
      .from(schema.modelExclusions)
      .where(
        and(
          eq(schema.modelExclusions.libraryId, libraryId),
          inArray(schema.modelExclusions.path, candidates),
        ),
      ),
  ])
  const taken = new Set([...models, ...exclusions].map((row) => row.path))
  const free = candidates.find((candidate) => !taken.has(candidate))
  if (!free) throw new FolderConversionError('No free folder name was found.')
  return free
}
