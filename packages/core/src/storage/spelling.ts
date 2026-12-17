/**
 * Finding a file by its canonical name when the storage spells it differently.
 *
 * Library paths are stored in NFC (see `normalizePath`), but the bytes on disk
 * or in a bucket are whatever the program that wrote them chose. macOS, and NAS
 * shares written from a Mac, often store "Bücherregal" decomposed (NFD): a "u"
 * followed by a combining diaeresis. Linux filesystems and S3 compare names
 * byte for byte, so opening the NFC spelling of such a file fails with "not
 * found" although the scan listed it a moment ago. The adapters resolve each
 * path through these helpers so the canonical spelling stays the database key
 * and the physical spelling is what gets opened.
 */

/**
 * True when normalisation cannot change the text: plain ASCII has a single
 * spelling, so there is nothing to look up and no extra I/O to spend.
 */
export function isPlainAscii(text: string): boolean {
  return asciiPrefix(text).length === text.length
}

/**
 * The leading run of `text` that is ASCII.
 *
 * Narrows an S3 listing to the names that can possibly match. ASCII before the
 * first non-ASCII character is the same in every normalisation form, so every
 * spelling of the name starts with it. (Singletons such as U+212A KELVIN SIGN,
 * which normalises to a plain "K", are the exception; a name spelt with one is
 * not found, exactly as before this lookup existed.)
 */
export function asciiPrefix(text: string): string {
  let end = 0
  while (end < text.length && text.charCodeAt(end) < 0x80) end++
  return text.slice(0, end)
}

/**
 * Which of `names`, all entries of one directory, is `wanted` (an NFC segment).
 *
 * An exact match wins, so a directory holding the NFC spelling is read the
 * way it always was. Otherwise the one entry that normalises to `wanted`. When
 * two different spellings both normalise to it there is no telling which one
 * the stored record meant, so neither is picked: guessing could serve or
 * overwrite the wrong file, and "not found" is the honest answer.
 */
export function pickSpelling(names: Iterable<string>, wanted: string): string | null {
  const matches = new Set<string>()
  for (const name of names) {
    if (name === wanted) return name
    if (name.normalize('NFC') === wanted) matches.add(name)
  }
  return matches.size === 1 ? [...matches][0]! : null
}
