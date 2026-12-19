/**
 * Collapses a model's mesh files into parts with variants, so a download of
 * forty STLs reads as six parts rather than forty rows.
 *
 * Creators name variants by putting a size, a count or a qualifier after the
 * part: "Detergent Dispenser - Dosing Mechanism 50ml.stl",
 * "Cup (up to 95ml).stl", "Tank 150mm no window.stl". Two steps undo that:
 *
 *   1. A prefix nearly every file shares ("Detergent Dispenser - ") is the
 *      model's name repeated, and is dropped.
 *   2. What remains is split where the variant starts: at the first bracket,
 *      or the first word with a digit in it.
 *
 * Only files that end up with the same folder, part and extension are merged;
 * anything the heuristic cannot split stays a row of its own. Presentation
 * only — every action still gets the file's real name.
 */

import { formatDuration } from '@/lib/format'

export type GroupableFile = {
  id: string
  filename: string
  extension: string
}

export type FileVariant<F extends GroupableFile> = {
  file: F
  /** What tells this file apart from its siblings; '' for a part with one file. */
  label: string
}

export type FileGroup<F extends GroupableFile> = {
  key: string
  /** The part's name, without the shared prefix and the variant. */
  part: string
  /** The folder inside the model, '' at its root. */
  folder: string
  extension: string
  variants: FileVariant<F>[]
}

/** Below this many files a shared prefix is as likely to be a coincidence. */
const PREFIX_MIN_FILES = 3
/** How many of the files must share a prefix for it to count as the model's name. */
const PREFIX_SHARE = 0.75

const SEPARATOR = /[\s_\-–—.,+]/
const TRAILING_SEPARATORS = /[\s_\-–—.,+([]+$/
const LEADING_SEPARATORS = /^[\s_\-–—.,+)\]]+/

const NATURAL = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function splitPath(filename: string): { folder: string; base: string } {
  const slash = filename.lastIndexOf('/')
  const name = slash >= 0 ? filename.slice(slash + 1) : filename
  const dot = name.lastIndexOf('.')
  return {
    folder: slash >= 0 ? filename.slice(0, slash) : '',
    base: dot > 0 ? name.slice(0, dot) : name,
  }
}

/**
 * The longest prefix, ending on a separator, that most of the names share.
 * Returned with its separators, so stripping it leaves a clean name.
 */
export function sharedPrefix(names: string[]): string {
  if (names.length < PREFIX_MIN_FILES) return ''
  const needed = Math.ceil(names.length * PREFIX_SHARE)

  const counts = new Map<string, number>()
  for (const name of new Set(names)) {
    // Every prefix that ends right after a run of separators is a candidate.
    for (let i = 1; i < name.length; i++) {
      if (SEPARATOR.test(name[i - 1]!) && !SEPARATOR.test(name[i]!)) {
        const candidate = name.slice(0, i)
        counts.set(candidate, (counts.get(candidate) ?? 0) + 1)
      }
    }
  }
  // Duplicates were folded above; count them back in.
  const multiplicity = new Map<string, number>()
  for (const name of names) multiplicity.set(name, (multiplicity.get(name) ?? 0) + 1)
  for (const candidate of counts.keys()) {
    let total = 0
    for (const [name, times] of multiplicity) if (name.startsWith(candidate)) total += times
    counts.set(candidate, total)
  }

  let best = ''
  for (const [candidate, count] of counts) {
    if (count >= needed && candidate.length > best.length) best = candidate
  }
  return best
}

/** "Dosing Mechanism 50ml" → part "Dosing Mechanism", variant "50ml". */
export function splitVariant(name: string): { part: string; variant: string } {
  let at = name.length
  const bracket = name.search(/[([]/)
  if (bracket > 0) at = bracket

  // The first word with a digit in it, words being split on separators.
  const word = /(^|[\s_\-–—,+])([^\s_\-–—,+]*\d)/.exec(name)
  if (word) {
    const start = word.index + word[1]!.length
    if (start > 0 && start < at) at = start
  }

  const part = name.slice(0, at).replace(TRAILING_SEPARATORS, '')
  if (!part) return { part: name, variant: '' }

  const variant = name
    .slice(at)
    .replace(LEADING_SEPARATORS, '')
    .replace(/[([\])]/g, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { part, variant }
}

export function groupFiles<F extends GroupableFile>(
  files: F[],
): { prefix: string; groups: FileGroup<F>[] } {
  const parsed = files.map((file) => ({ file, ...splitPath(file.filename) }))
  const prefix = sharedPrefix(parsed.map((entry) => entry.base))

  const groups = new Map<string, FileGroup<F>>()
  for (const entry of parsed) {
    const stripped =
      prefix && entry.base.startsWith(prefix) && entry.base.length > prefix.length
        ? entry.base.slice(prefix.length)
        : entry.base
    const { part, variant } = splitVariant(stripped)
    const extension = entry.file.extension.toLowerCase()
    const key = `${entry.folder}\u0000${part.toLowerCase()}\u0000${extension}`

    let group = groups.get(key)
    if (!group) {
      group = { key, part, folder: entry.folder, extension, variants: [] }
      groups.set(key, group)
    }
    group.variants.push({ file: entry.file, label: variant || stripped })
  }

  for (const group of groups.values()) {
    if (group.variants.length === 1) {
      // Nothing to choose between: show the whole name rather than half of it.
      const only = group.variants[0]!
      const { base } = splitPath(only.file.filename)
      group.part =
        prefix && base.startsWith(prefix) && base.length > prefix.length
          ? base.slice(prefix.length)
          : base
      only.label = ''
    } else {
      group.variants.sort((a, b) => NATURAL.compare(a.label, b.label))
    }
  }

  return { prefix, groups: [...groups.values()] }
}

/**
 * What a sliced file says about itself (model_files.slicer_meta), as much of it
 * as grouping needs. Null until the worker has read the file, or for a format
 * it cannot read.
 */
export type SlicedFacts = {
  printerName?: string
  material?: string
  /** Every tool's material, for files that print with more than one. */
  materials?: string[]
  layerHeightMm?: number
  nozzleMm?: number
  durationMin?: number
}

export type SlicedFile = GroupableFile & { sliced: SlicedFacts | null }

/*
 * Sliced files are named by the slicer's output template rather than by a
 * person, and every template is the model's name with print settings around
 * it: "panel v1a_Anycubic Kobra 4_PETG_0.2mm_1h19m31s" (Orca),
 * "panel_0.4n_0.2mm_PLA_MK4S_1h19m" (PrusaSlicer), "panel_PLA_1h19m" (Bambu).
 * Rather than guess at one template, each file's own settings are taken out of
 * its name wherever they appear; what is left is the part. Files with the same
 * part, folder and extension are one part with a variant each, labelled from
 * their settings rather than from the name.
 *
 * Only values the file itself declares are removed, so a name is never cut on
 * a guess, and a file the worker has not read yet keeps its whole name.
 */

/** '.' is not one: it is the decimal point in "0.2mm". */
const SLICED_SEPARATOR = String.raw`[\s_\-–—,+;()[\]]`
const SLICED_TRIM = new RegExp(`^${SLICED_SEPARATOR}+|${SLICED_SEPARATOR}+$`, 'g')
const BEFORE = `(?<=^|${SLICED_SEPARATOR})`
const AFTER = `(?=${SLICED_SEPARATOR}|$)`
/** A cut-out; the pieces between cut-outs are what remains of the name. */
const CUT = '\u0000'

const NUMBER_TOKEN = new RegExp(`${BEFORE}(\\d*\\.\\d+|\\d+)(mm|n)?${AFTER}`, 'gi')
const DURATION_TOKEN = new RegExp(
  `${BEFORE}(?:(\\d+)d\\s?)?(?:(\\d+)h\\s?)?(?:(\\d+)m(?:in)?\\s?)?(?:(\\d+)s)?${AFTER}`,
  'gi',
)

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A phrase as a whole run of words, whatever separates them in the name. */
function phrase(text: string): RegExp | null {
  const words = text
    .split(/[\s_]+/)
    .filter(Boolean)
    .map(escapeRegExp)
  if (words.length === 0) return null
  return new RegExp(`${BEFORE}${words.join(`${SLICED_SEPARATOR}+`)}${AFTER}`, 'gi')
}

/** A slicer's rounding of the same estimate lands within a minute or two. */
function sameDuration(minutes: number, declared: number): boolean {
  return Math.abs(minutes - declared) <= Math.max(2, declared * 0.02)
}

function materialsOf(facts: SlicedFacts): string[] {
  return [...new Set([facts.material, ...(facts.materials ?? [])].filter(Boolean) as string[])]
}

/**
 * The model's name inside a sliced file's name: the name with the file's own
 * printer, materials, layer height, nozzle and print time cut out. '' when
 * nothing of the name is left.
 */
export function slicedPart(base: string, facts: SlicedFacts | null): string {
  if (!facts) return base
  let name = base

  // Longest first, so "Anycubic Kobra 4" goes before a material it contains.
  const phrases = [facts.printerName, ...materialsOf(facts)]
    .filter((text): text is string => !!text?.trim())
    .sort((a, b) => b.length - a.length)
  for (const text of phrases) {
    const pattern = phrase(text)
    if (pattern) name = name.replace(pattern, CUT)
  }

  name = name.replace(NUMBER_TOKEN, (token, digits: string, unit: string | undefined) => {
    const value = Number(digits)
    const suffix = unit?.toLowerCase()
    // A bare number counts only with a decimal point: "Bin 3" is a name.
    const layer =
      facts.layerHeightMm != null &&
      value === facts.layerHeightMm &&
      (suffix === 'mm' || (!suffix && digits.includes('.')))
    const nozzle =
      facts.nozzleMm != null && value === facts.nozzleMm && (suffix === 'n' || suffix === 'mm')
    return layer || nozzle ? CUT : token
  })

  const declared = facts.durationMin
  name = name.replace(
    DURATION_TOKEN,
    (token, days?: string, hours?: string, minutes?: string, seconds?: string, at?: number) => {
      if (!hours && !minutes && !days) return token
      const total =
        Number(days ?? 0) * 1440 +
        Number(hours ?? 0) * 60 +
        Number(minutes ?? 0) +
        Number(seconds ?? 0) / 60
      if (declared != null && sameDuration(total, declared)) return CUT
      // Every template ends on the time, and a re-sliced file can keep a stale
      // one; last in the name, straight after other settings, it is still one.
      const before = name.slice(0, at).replace(new RegExp(`${SLICED_SEPARATOR}+$`), '')
      const after = name.slice((at ?? 0) + token.length)
      return before.endsWith(CUT) && !after.replace(SLICED_TRIM, '') ? CUT : token
    },
  )

  if (!name.includes(CUT)) return base
  return name
    .split(CUT)
    .map((piece) => piece.replace(SLICED_TRIM, ''))
    .filter(Boolean)
    .join(' ')
}

function formatLayer(mm: number): string {
  return `${mm} mm`
}

/**
 * Printer names without the words they all start with, bar the last of those:
 * "Anycubic Kobra 4" and "Anycubic Kobra X" read "Kobra 4" and "Kobra X", so
 * the difference survives the narrow variant column.
 */
function shortPrinters(names: string[]): Map<string, string> {
  const words = names.map((name) => name.split(/\s+/).filter(Boolean))
  let shared = 0
  while (words.every((list) => shared < list.length - 1 && list[shared] === words[0]![shared])) {
    shared++
  }
  const drop = Math.max(0, shared - 1)
  return new Map(names.map((name, i) => [name, words[i]!.slice(drop).join(' ')]))
}

/**
 * Labels for a part's variants: the settings that tell them apart, then the
 * print time. Settings every variant shares say nothing and are left out.
 */
function slicedLabels(files: SlicedFile[], base: (file: SlicedFile) => string): string[] {
  const fields: Array<(facts: SlicedFacts) => string | undefined> = [
    (facts) => facts.printerName,
    (facts) => materialsOf(facts).join(' + ') || undefined,
    (facts) => (facts.layerHeightMm != null ? formatLayer(facts.layerHeightMm) : undefined),
    (facts) => (facts.nozzleMm != null ? `${facts.nozzleMm} mm nozzle` : undefined),
  ]
  const facts = files.map((file) => file.sliced ?? {})
  const printers = shortPrinters([
    ...new Set(facts.map((one) => one.printerName).filter(Boolean) as string[]),
  ])
  fields[0] = (one) => (one.printerName ? printers.get(one.printerName) : undefined)
  const telling = fields.filter((field) => new Set(facts.map(field)).size > 1)

  const labels = facts.map((one) => {
    const parts = telling.map((field) => field(one)).filter(Boolean) as string[]
    if (one.durationMin != null) parts.push(formatDuration(one.durationMin))
    return parts.join(' · ')
  })
  // Two the settings cannot tell apart fall back to their names.
  return labels.map((label, i) =>
    !label || labels.indexOf(label) !== labels.lastIndexOf(label) ? base(files[i]!) : label,
  )
}

/** Sliced files folded into parts, by what each file says it was sliced from. */
export function groupSlicedFiles<F extends SlicedFile>(files: F[]): FileGroup<F>[] {
  const groups = new Map<string, FileGroup<F>>()
  for (const file of files) {
    const { folder, base } = splitPath(file.filename)
    const part = slicedPart(base, file.sliced) || base
    const extension = file.extension.toLowerCase()
    const key = `${folder}\u0000${part.toLowerCase()}\u0000${extension}`

    let group = groups.get(key)
    if (!group) {
      group = { key, part, folder, extension, variants: [] }
      groups.set(key, group)
    }
    group.variants.push({ file, label: '' })
  }

  for (const group of groups.values()) {
    if (group.variants.length === 1) {
      // Nothing to choose between: show the whole name, as for meshes.
      group.part = splitPath(group.variants[0]!.file.filename).base
      continue
    }
    const labels = slicedLabels(
      group.variants.map((variant) => variant.file),
      (file) => splitPath(file.filename).base,
    )
    group.variants.forEach((variant, i) => (variant.label = labels[i]!))
    group.variants.sort((a, b) => NATURAL.compare(a.label, b.label))
  }
  return [...groups.values()]
}
