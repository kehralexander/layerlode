/**
 * Deciding which folder each uploaded file lands in.
 *
 * Every upload gets a folder of its own. A loose file in the library root is a
 * model with nowhere to put a second file, and anything that is not a mesh —
 * the G-code sliced from it, a photo — is not picked up there at all, so
 * uploading "benchy.3mf" with "benchy.gcode" used to lose the G-code without a
 * word.
 *
 * Pure, so the upload page can show the outcome before anything is sent.
 */

import { isCommonSubfolder } from './grouping'
import { categoryOf, extensionOf, isIndexable, isModelFile } from './media-types'
import { basename, isIgnoredName, isIgnoredPath, joinPath, normalizePath, stemOf } from './paths'

export { isIgnoredPath }

/** Filesystems stop at 255 bytes; this leaves room for a " (12)" suffix. */
const MAX_FOLDER_BYTES = 240

/**
 * A folder name the scan will read as a model, from whatever someone typed.
 *
 * A name the grouping step reads as part of its parent ("stl", "parts" …) or
 * ignores outright would not come back as a model, so those get a suffix.
 */
export function modelFolderName(name: string): string {
  const characters = [
    ...name
      .replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[. ]+|[. ]+$/g, ''),
  ]
  const encoder = new TextEncoder()
  while (encoder.encode(characters.join('')).length > MAX_FOLDER_BYTES) characters.pop()
  const clean = characters.join('').trim()

  if (!clean || isIgnoredName(clean) || isCommonSubfolder(clean)) return `${clean || 'model'} model`
  return clean
}

/** "plate.gcode.3mf" is a sliced export of "plate", so both extensions go. */
function modelStem(path: string): string {
  const stem = stemOf(path)
  return isIndexable(stem) ? stemOf(stem) : stem
}

/** The folder a loose file gets: its own name without the extension. */
export function folderNameFor(filePath: string): string {
  return modelFolderName(modelStem(filePath))
}

/** A format the library indexes, under a name the scan does not ignore. */
export function isUploadable(path: string): boolean {
  return isIndexable(path) && !isIgnoredPath(path)
}

export interface PlannedModel {
  /** The folder to ask for. The server picks a free variant of it if taken. */
  folder: string
  /** Files picked one by one, a folder that keeps its structure, or a ZIP. */
  from: 'files' | 'folder' | 'zip'
  /** `index` into the planned paths; `target` is the path inside `folder`. */
  files: { index: number; target: string }[]
  /** Sliced files with no 3D file beside them. */
  slicedOnly: boolean
}

export interface UploadPlan {
  models: PlannedModel[]
  /** Indexes of files in a format the library does not keep. */
  unsupported: number[]
  /** Indexes of files, such as a lone photo, that no model here would hold. */
  unplaced: number[]
  /** How many models the loose files make when they are not kept together. */
  separateCount: number
}

interface LooseGroup {
  stem: string
  indexes: number[]
}

export function planUpload(
  paths: string[],
  options: {
    /** Whether files picked one by one make one model, or one per 3D file. */
    loose?: 'together' | 'separate'
    /** Names the one model `together` makes. */
    name?: string
  } = {},
): UploadPlan {
  const plan: UploadPlan = { models: [], unsupported: [], unplaced: [], separateCount: 0 }
  const folders = new Map<string, PlannedModel>()
  const loose: number[] = []

  paths.forEach((raw, index) => {
    const path = normalizePath(raw)
    if (!isUploadable(path)) {
      plan.unsupported.push(index)
      return
    }
    const slash = path.indexOf('/')
    if (slash !== -1) {
      const top = path.slice(0, slash)
      let model = folders.get(top)
      if (!model) {
        // A dropped "stl" folder would be read as part of the library root.
        const folder = isCommonSubfolder(top) ? modelFolderName(top) : top
        model = { folder, from: 'folder', files: [], slicedOnly: false }
        folders.set(top, model)
        plan.models.push(model)
      }
      model.files.push({ index, target: path.slice(slash + 1) })
    } else if (extensionOf(path) === 'zip') {
      plan.models.push({
        folder: folderNameFor(path),
        from: 'zip',
        files: [{ index, target: path }],
        slicedOnly: false,
      })
    } else {
      loose.push(index)
    }
  })

  const name = (index: number) => basename(paths[index]!)
  const separate = splitLoose(loose, name)
  plan.separateCount = separate.groups.length

  let groups = separate.groups
  plan.unplaced = separate.unplaced
  if (options.loose !== 'separate' && groups.length > 0) {
    const meshes = loose.filter((index) => isModelFile(name(index)))
    // A project usually carries the model's real name; its parts do not.
    const lead = meshes.find((index) => extensionOf(name(index)) === '3mf') ?? meshes[0]
    const stem = options.name?.trim() || (lead == null ? groups[0]!.stem : modelStem(name(lead)))
    groups = [{ stem, indexes: loose }]
    plan.unplaced = []
  }

  const taken = new Set(plan.models.map((model) => model.folder.toLowerCase()))
  for (const group of groups) {
    const inFolder = new Set<string>()
    plan.models.push({
      folder: unique(modelFolderName(group.stem), taken),
      from: 'files',
      files: group.indexes.map((index) => ({ index, target: unique(name(index), inFolder) })),
      slicedOnly: !group.indexes.some((index) => isModelFile(name(index))),
    })
  }
  return plan
}

/**
 * One group per 3D file name, with the other files put beside the one they are
 * named after: "benchy_PLA_1h.gcode" goes with "benchy.3mf". Sliced files that
 * match nothing are models of their own; a photo or a document cannot be.
 */
function splitLoose(
  loose: number[],
  name: (index: number) => string,
): { groups: LooseGroup[]; unplaced: number[] } {
  const groups = new Map<string, LooseGroup>()
  const unplaced: number[] = []
  const place = (index: number) => {
    const stem = modelStem(name(index))
    const group = groups.get(stem.toLowerCase()) ?? { stem, indexes: [] }
    group.indexes.push(index)
    groups.set(stem.toLowerCase(), group)
  }

  const isSliced = (index: number) => categoryOf(name(index)) === 'slicer'
  const isMesh = (index: number) => isModelFile(name(index))
  loose.filter(isMesh).forEach(place)
  const meshKeys = [...groups.keys()].sort((a, b) => b.length - a.length)

  for (const index of loose.filter((entry) => !isMesh(entry))) {
    const stem = modelStem(name(index)).toLowerCase()
    const key = meshKeys.find(
      (candidate) =>
        stem.startsWith(candidate) && !/^[\p{L}\p{N}]/u.test(stem.slice(candidate.length)),
    )
    if (key != null) groups.get(key)!.indexes.push(index)
    else if (isSliced(index)) place(index)
    else unplaced.push(index)
  }
  return { groups: [...groups.values()], unplaced }
}

/** `name`, or "name (1)" and so on, ignoring case as Windows and macOS do. */
function unique(name: string, taken: Set<string>): string {
  const extension = isIndexable(name) ? extensionOf(name) : ''
  const stem = extension ? name.slice(0, -(extension.length + 1)) : name
  let candidate = name
  for (let n = 1; taken.has(candidate.toLowerCase()); n++) {
    candidate = extension ? `${stem} (${n}).${extension}` : `${stem} (${n})`
  }
  taken.add(candidate.toLowerCase())
  return candidate
}

/** Where a planned file goes, once the server has settled on `folder`. */
export function uploadTarget(model: PlannedModel, target: string, folder = model.folder): string {
  // The worker unpacks a ZIP into a free folder named after it.
  return model.from === 'zip' ? target : joinPath(folder, target)
}
