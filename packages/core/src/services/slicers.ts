/**
 * Opening a file directly in a desktop slicer.
 *
 * Every modern slicer registers a custom URL scheme, so a link can hand a file
 * straight to it. This works for any printer, including ones with no network API.
 *
 * It is also the honest answer for Bambu specifically: their printers have no
 * simple HTTP upload, and pushing to them means FTPS plus MQTT with LAN mode
 * enabled. Handing the file to Bambu Studio, which already knows how to talk to
 * them, is both simpler and more reliable.
 *
 * **The file has to be a 3MF.** Bambu Studio's handler contains
 *
 *   if (!extension.Contains(".3mf") && !extension.Contains(".3MF")) {
 *     msg = _L("Download failed, unknown file format."); return; }
 *
 * and it runs that check before downloading, so a link to an STL is refused
 * without a request ever reaching the server. Callers convert on the way out;
 * see serve-as-3mf. The `accepts` lists below describe what each slicer can
 * open once it has the bytes, which is what decides whether to offer the link
 * at all.
 *
 * Expect a "this file is not from a trusted site" prompt too: the handler
 * allowlists makerworld, public-cdn.bblmw.com, amazonaws.com and aliyuncs.com,
 * and a self-hosted instance is none of those. There is nothing to be done
 * about that from this end.
 */

export type SlicerId =
  | 'bambustudio'
  | 'crealityprint'
  | 'orcaslicer'
  | 'snapmaker-orca'
  | 'anycubic-slicer-next'
  | 'prusaslicer'
  | 'cura'
  | 'lychee'

/** An admin-added entry's id: prefixed, so it can never collide with a built-in. */
export type CustomSlicerId = `custom-${string}`

export interface Slicer {
  id: SlicerId | CustomSlicerId
  label: string
  /** URL scheme the desktop application registers. */
  scheme: string
  /**
   * The whole link, with `{file}` where the encoded file URL goes. Only
   * admin-added entries have one; built-ins are `scheme?file=`.
   */
  template?: string
  /**
   * What this slicer opens natively.
   *
   * Documentation, and the 3MF check in slicersFor — it is NOT what decides
   * which files get a link, because every hand-off is delivered as 3MF.
   */
  accepts: readonly string[]
  /** Shown when the link does nothing, which means the app is not installed. */
  hint: string
}

export const SLICERS: readonly Slicer[] = [
  {
    id: 'bambustudio',
    label: 'Bambu Studio',
    scheme: 'bambustudio://open',
    accepts: ['stl', '3mf', 'obj', 'step', 'stp'],
    hint: 'Bambu Studio 1.7 or later registers this link.',
  },
  {
    id: 'crealityprint',
    label: 'Creality Print',
    scheme: 'crealityprintlink://open',
    accepts: ['stl', '3mf', 'obj', 'amf'],
    hint: 'Creality Print registers this link on install.',
  },
  {
    id: 'orcaslicer',
    label: 'Orca Slicer',
    scheme: 'orcaslicer://open',
    accepts: ['stl', '3mf', 'obj', 'step', 'stp'],
    hint: 'Orca Slicer 1.8 or later registers this link.',
  },
  {
    id: 'snapmaker-orca',
    label: 'Snapmaker Orca',
    scheme: 'snapmaker-orca://open',
    accepts: ['stl', '3mf', 'obj', 'step', 'stp'],
    hint: 'Associate snapmaker-orca:// links with Snapmaker Orca on this computer.',
  },
  {
    /*
     * Registers acnext://, not anycubicslicer:// as its own strings might
     * suggest: that is the scheme in the desktop entry of the 2.0 release.
     */
    id: 'anycubic-slicer-next',
    label: 'Anycubic Slicer Next',
    scheme: 'acnext://open',
    accepts: ['stl', '3mf', 'obj', 'step', 'stp'],
    hint: 'Anycubic Slicer Next registers this link on install.',
  },
  {
    id: 'prusaslicer',
    label: 'PrusaSlicer',
    scheme: 'prusaslicer://open',
    accepts: ['stl', '3mf', 'obj', 'step', 'stp', 'amf'],
    hint: 'PrusaSlicer 2.6 or later registers this link.',
  },
  {
    id: 'cura',
    label: 'Cura',
    scheme: 'cura://open',
    accepts: ['stl', '3mf', 'obj', 'amf'],
    hint: 'Cura 5.x registers this link on install.',
  },
  {
    id: 'lychee',
    label: 'Lychee',
    scheme: 'lychee://open',
    accepts: ['stl', '3mf', 'obj'],
    hint: 'Lychee Slicer registers this link on install.',
  },
] as const

/**
 * Formats we can hand to a slicer.
 *
 * Not "what slicers can open" — what WE can deliver. Everything goes over as
 * 3MF because Bambu Studio accepts nothing else, so the question is whether we
 * can produce a 3MF from it: the four formats packages/mesh can read, one of
 * which is already 3MF.
 *
 * STEP is deliberately absent. It is a CAD kernel format, and reading it would
 * mean OpenCASCADE — the native dependency this project exists to avoid. A
 * slicer may well open a STEP file happily; we simply cannot get it there.
 */
export const CONVERTIBLE_TO_3MF: readonly string[] = ['stl', '3mf', 'obj', 'ply']

export function canOpenInSlicer(extension: string): boolean {
  return CONVERTIBLE_TO_3MF.includes(extension.toLowerCase().replace(/^\./, ''))
}

/**
 * Which slicers an instance offers, as an admin set it up.
 *
 * Built-ins are stored as the ones turned OFF, not the ones turned on, so a
 * built-in added in a later release shows up on an instance that configured
 * this before it existed. Storing the enabled list would hide every new slicer
 * until someone noticed it in the settings.
 */
export interface SlicerSettings {
  disabled: SlicerId[]
  custom: CustomSlicer[]
}

/**
 * A slicer Layerlode does not know, added by an admin.
 *
 * The template is the whole link, so a slicer that does not read `file=` can
 * be added too. Whatever it is, it is sent a 3MF, like every other slicer.
 */
export interface CustomSlicer {
  id: CustomSlicerId
  label: string
  template: string
}

export const DEFAULT_SLICER_SETTINGS: SlicerSettings = { disabled: [], custom: [] }

export const MAX_CUSTOM_SLICERS = 20
export const FILE_PLACEHOLDER = '{file}'

export class SlicerSettingsValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SlicerSettingsValidationError'
  }
}

/**
 * Schemes a custom entry may not use.
 *
 * The link is put in front of every user with download rights, so an admin form
 * must not become a way to plant script, a page on another site, or a local
 * file behind the menu. A desktop slicer registers its own scheme, which is
 * none of these: listing what to refuse is the only option, because nobody can
 * list every slicer's scheme in advance.
 */
const REFUSED_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'data',
  'blob',
  'file',
  'filesystem',
  'about',
  'http',
  'https',
  'ftp',
  'ws',
  'wss',
  'mailto',
  'tel',
  'sms',
  'intent',
])

const CUSTOM_ID = /^custom-[a-z0-9-]{1,40}$/

/**
 * Checks and normalises what the settings form sent.
 *
 * A built-in id this version does not know is dropped rather than refused: a
 * slicer removed in a later release must not make the stored setting invalid,
 * which would quietly reset everything else in it to the default.
 */
export function validateSlicerSettings(value: unknown): SlicerSettings {
  const input = (value ?? {}) as { disabled?: unknown; custom?: unknown }
  const known = new Set<string>(SLICERS.map((slicer) => slicer.id))

  const disabled = Array.isArray(input.disabled)
    ? [...new Set(input.disabled.filter((id): id is SlicerId => known.has(String(id))))]
    : []

  if (input.custom != null && !Array.isArray(input.custom)) {
    throw new SlicerSettingsValidationError('Custom slicers must be a list.')
  }
  const rawCustom = (input.custom ?? []) as unknown[]
  if (rawCustom.length > MAX_CUSTOM_SLICERS) {
    throw new SlicerSettingsValidationError(`Add at most ${MAX_CUSTOM_SLICERS} custom slicers.`)
  }

  const ids = new Set<string>()
  const custom = rawCustom.map((entry, index): CustomSlicer => {
    const raw = (entry ?? {}) as { id?: unknown; label?: unknown; template?: unknown }
    const label = String(raw.label ?? '').trim()
    if (!label) throw new SlicerSettingsValidationError('Every custom slicer needs a name.')
    if (label.length > 40) {
      throw new SlicerSettingsValidationError(`Keep the name “${label}” under 40 characters.`)
    }

    const template = validateTemplate(String(raw.template ?? ''), label)

    // Kept when valid, because a browser remembers hidden slicers by id.
    let id = String(raw.id ?? '')
    if (!CUSTOM_ID.test(id) || ids.has(id)) id = `custom-${index + 1}`
    while (ids.has(id)) id = `${id}-1`
    ids.add(id)

    return { id: id as CustomSlicerId, label, template }
  })

  return { disabled, custom }
}

function validateTemplate(input: string, label: string): string {
  const template = input.trim()
  if (!template) {
    throw new SlicerSettingsValidationError(`Give “${label}” a link.`)
  }
  if (template.length > 500) {
    throw new SlicerSettingsValidationError(`The link for “${label}” is too long.`)
  }
  // Whitespace and control characters have no place in a link, and some
  // browsers strip them, which is how `java\tscript:` gets past a check.
  // eslint-disable-next-line no-control-regex -- matching them is the point
  if (/[\s\u0000-\u001f\u007f]/.test(template)) {
    throw new SlicerSettingsValidationError(`The link for “${label}” cannot contain spaces.`)
  }

  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(template)?.[1]?.toLowerCase()
  if (!scheme) {
    throw new SlicerSettingsValidationError(
      `The link for “${label}” must start with the slicer's own scheme, like myslicer://open.`,
    )
  }
  if (REFUSED_SCHEMES.has(scheme)) {
    throw new SlicerSettingsValidationError(
      `“${scheme}:” links cannot be used for a slicer. Use the scheme the slicer registers.`,
    )
  }
  if (!template.includes(FILE_PLACEHOLDER)) {
    throw new SlicerSettingsValidationError(
      `The link for “${label}” needs ${FILE_PLACEHOLDER} where the file goes.`,
    )
  }
  return template
}

function customToSlicer(entry: CustomSlicer): Slicer {
  return {
    id: entry.id,
    label: entry.label,
    scheme: entry.template.slice(0, entry.template.indexOf(':') + 1),
    template: entry.template,
    accepts: ['3mf'],
    hint: 'Added by an admin of this Layerlode.',
  }
}

/**
 * Which slicers to offer for a file.
 *
 * Gated on whether we can deliver the file at all, not on each slicer's native
 * format list. Those two came apart once everything started going over as 3MF:
 * STEP was offered and could never be sent, while PLY was convertible and never
 * offered. Showing a link that cannot work is worse than showing none.
 *
 * `settings` is the instance's choice of slicers. A browser can hide more of
 * them on top of that, which happens in the menu itself.
 */
export function slicersFor(
  extension: string,
  settings: SlicerSettings = DEFAULT_SLICER_SETTINGS,
): Slicer[] {
  if (!canOpenInSlicer(extension)) return []
  const disabled = new Set<string>(settings.disabled)
  // Every slicer here reads 3MF, but check rather than assume, so adding one
  // that does not cannot silently produce a broken link.
  const builtIn = SLICERS.filter(
    (slicer) => slicer.accepts.includes('3mf') && !disabled.has(slicer.id),
  )
  return [...builtIn, ...settings.custom.map(customToSlicer)]
}

/**
 * Builds the handoff link.
 *
 * The slicer fetches the URL itself, so it must be absolute and reachable from
 * the desktop — a relative path means nothing outside the browser. It carries
 * its own signature because the slicer is a separate application with no
 * session cookie.
 *
 * `file=` is the parameter every built-in slicer reads. An admin-added one
 * says where the file goes in its template.
 */
export function slicerUrl(slicer: Slicer, absoluteFileUrl: string): string {
  const file = encodeURIComponent(absoluteFileUrl)
  if (slicer.template) return slicer.template.replaceAll(FILE_PLACEHOLDER, file)
  return `${slicer.scheme}?file=${file}`
}

/**
 * True when a URL can be handed to a desktop slicer.
 *
 * localhost works only when the slicer runs on the same machine as the browser,
 * which for a self-hosted app on a NAS it usually does not. Callers surface
 * this so the failure is explained rather than silent.
 */
export function isReachableByDesktop(absoluteUrl: string): boolean {
  try {
    const url = new URL(absoluteUrl)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
