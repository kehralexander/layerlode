'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import * as tus from 'tus-js-client'
import { CheckCircle2, Folder, FolderUp, Info, TriangleAlert, Upload, X } from 'lucide-react'
import { isIgnoredPath, isUploadable, planUpload, uploadTarget } from '@pb/core/uploads'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/cn'
import { formatBytes } from '@/lib/format'
import { createUploadTicket } from './actions'

/**
 * Resumable uploads, via tus.
 *
 * Resumability is the point. A single miniature can be hundreds of megabytes
 * and a pack can be gigabytes; losing all of it to a dropped connection at 90%
 * is the difference between a feature people use and one they avoid. tus
 * resumes from the last confirmed byte, including across a page reload.
 *
 * Folder drag-and-drop preserves the directory structure, because that
 * structure is exactly what the scanner uses to group files into models — a
 * flattened upload of "Dragon/stl/body.stl" would become an unrelated loose
 * file.
 *
 * Files picked on their own get a folder too. Which ones share it is worked out
 * by planUpload and shown before the upload starts, so nobody has to zip a
 * project and its G-code to keep them together.
 */

type Status = 'queued' | 'uploading' | 'done' | 'failed'

interface Item {
  id: number
  file: File
  /** Path within the drop, so folder structure survives. */
  path: string
  /**
   * Where the file is sent, settled when its upload starts and kept for a
   * retry: planning it again would give it a second folder.
   */
  target?: string
  /** The folder it was sent to, for listing it there. */
  folder?: string
  progress: number
  status: Status
  error?: string
  upload?: tus.Upload
}

export function UploadDropzone({
  libraryId,
  modelId,
  onBusyChange,
}: {
  libraryId: string
  /**
   * Adds the files to this existing model instead of the library root. The
   * worker resolves the model's folder itself; only the id travels.
   */
  modelId?: string
  onBusyChange: (busy: boolean) => void
}) {
  const router = useRouter()
  const [starting, setStarting] = useState(false)
  const [items, setItems] = useState<Item[]>([])
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loose, setLoose] = useState<'together' | 'separate'>('together')
  /** The folder name as typed; null follows the files. */
  const [name, setName] = useState<string | null>(null)
  const nextId = useRef(0)
  const fieldId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)

  const busy = starting || items.some((item) => item.status === 'uploading')
  useEffect(() => {
    onBusyChange(busy)
  }, [busy, onBusyChange])

  const add = useCallback((files: { file: File; relativePath: string }[]) => {
    const added = files
      // A dropped folder brings its .DS_Store and Thumbs.db along; nobody chose
      // those, so they are left out without a word.
      .filter(({ relativePath }) => !relativePath.includes('/') || !isIgnoredPath(relativePath))
      .map(({ file, relativePath }) => ({
        id: nextId.current++,
        file,
        path: relativePath,
        progress: 0,
        status: 'queued' as Status,
      }))
    const key = (item: Item) => `${item.path}:${item.file.size}:${item.file.lastModified}`
    setItems((current) => {
      const waiting = new Set(current.filter((item) => item.status === 'queued').map(key))
      return [...current, ...added.filter((item) => !waiting.has(key(item)))]
    })
  }, [])

  const waiting = useMemo(() => items.filter((item) => item.target == null), [items])
  const plan = useMemo(
    () =>
      modelId
        ? null
        : planUpload(
            waiting.map((item) => item.path),
            { loose, name: name ?? undefined },
          ),
    [waiting, modelId, loose, name],
  )

  const update = useCallback((id: number, patch: Partial<Item>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }, [])

  async function start() {
    if (!libraryId) {
      setError('Choose a library first.')
      return
    }
    setError(null)

    setStarting(true)
    try {
      const planned = plan?.models ?? []
      const ticket = await createUploadTicket(
        libraryId,
        planned.filter((model) => model.from === 'files').map((model) => model.folder),
      )
      if (!ticket.ok) {
        setError(ticket.error)
        return
      }

      const sending: { item: Item; target: string; folder?: string }[] = []
      for (const item of items) {
        if (item.status !== 'failed' && (modelId == null || item.status !== 'queued')) continue
        if (item.target != null) sending.push({ item, target: item.target, folder: item.folder })
        else if (isUploadable(item.path)) sending.push({ item, target: item.path })
      }
      for (const model of planned) {
        const folder =
          model.from === 'files' ? (ticket.folders[model.folder] ?? model.folder) : model.folder
        for (const file of model.files) {
          sending.push({
            item: waiting[file.index]!,
            target: uploadTarget(model, file.target, folder),
            folder,
          })
        }
      }
      // The next files dropped here are a new upload with a name of its own.
      setName(null)
      setLoose('together')

      for (const { item, target, folder } of sending) {
        const upload = new tus.Upload(item.file, {
          endpoint: ticket.endpoint,
          // Five megabytes: small enough that a dropped connection loses little,
          // large enough that per-chunk overhead stays negligible on a big file.
          chunkSize: 5 * 1024 * 1024,
          retryDelays: [0, 1000, 3000, 5000, 10_000],
          metadata: {
            libraryId,
            relativePath: target,
            filename: item.file.name,
            ...(modelId ? { modelId } : {}),
          },
          // Lets tus resume this exact file after a reload instead of restarting.
          storeFingerprintForResuming: true,
          removeFingerprintOnSuccess: true,
          fingerprint: async (file) =>
            [
              'printbench-upload-v4',
              window.location.protocol,
              window.location.host,
              libraryId,
              modelId ?? '',
              file.name,
              file.type,
              file.size,
              file.lastModified,
              target,
            ].join('|'),
          onError: (uploadError) => {
            update(item.id, { status: 'failed', error: uploadError.message })
          },
          onProgress: (sent, total) => {
            update(item.id, { status: 'uploading', progress: total > 0 ? sent / total : 0 })
          },
          onSuccess: () => {
            update(item.id, { status: 'done', progress: 1 })
            // The worker queues a scan on completion, so the model appears on its
            // own; refresh so the library counts catch up.
            router.refresh()
            // An added file shows up once that scan has run, a moment later.
            if (modelId) {
              setTimeout(() => router.refresh(), 2000)
              setTimeout(() => router.refresh(), 6000)
            }
          },
        })

        update(item.id, { status: 'uploading', error: undefined, target, folder, upload })
        upload.start()
      }
    } catch {
      setError('Could not start the upload. Please try again.')
    } finally {
      setStarting(false)
    }
  }

  function cancel(item: Item) {
    void item.upload?.abort()
    setItems((current) => current.filter((entry) => entry.id !== item.id))
  }

  function clear() {
    setItems([])
    setName(null)
    setLoose('together')
  }

  /**
   * Reads a drop, walking directories when the browser exposes them.
   *
   * webkitGetAsEntry is non-standard but universally supported, and it is the
   * only way to get the folder structure out of a drag-and-drop.
   */
  async function onDrop(event: React.DragEvent) {
    event.preventDefault()
    setDragging(false)

    const entries = [...event.dataTransfer.items]
      .map((item) => item.webkitGetAsEntry?.())
      .filter((entry): entry is FileSystemEntry => entry != null)

    if (entries.length === 0) {
      add([...event.dataTransfer.files].map((file) => ({ file, relativePath: file.name })))
      return
    }

    const collected: { file: File; relativePath: string }[] = []
    await Promise.all(entries.map((entry) => walkEntry(entry, '', collected)))
    add(collected)
  }

  const started = items.filter((item) => item.target != null)
  const retryable = started.filter((item) => item.status === 'failed')
  const count = plan
    ? plan.models.reduce((sum, model) => sum + model.files.length, 0) + retryable.length
    : items.filter(
        (item) => item.status !== 'done' && item.status !== 'uploading' && isUploadable(item.path),
      ).length
  const totalBytes = items.reduce((sum, item) => sum + item.file.size, 0)

  const looseModels = plan?.models.filter((model) => model.from === 'files') ?? []
  const canSplit = (plan?.separateCount ?? 0) > 1
  const rejected = modelId
    ? waiting.filter((item) => !isUploadable(item.path))
    : (plan?.unsupported ?? []).map((index) => waiting[index]!)
  const unplaced = (plan?.unplaced ?? []).map((index) => waiting[index]!)

  const sections: { key: string; folder: string | null; note?: string; items: Item[] }[] = []
  if (modelId) {
    const listed = items.filter((item) => !rejected.includes(item))
    if (listed.length > 0) sections.push({ key: 'model', folder: null, items: listed })
  } else {
    for (const model of plan?.models ?? []) {
      sections.push({
        key: `new:${model.from}:${model.folder}:${model.files[0]!.index}`,
        folder: model.folder,
        note: model.from === 'zip' ? 'unpacked from the ZIP' : undefined,
        items: model.files.map((file) => waiting[file.index]!),
      })
    }
    const sent = new Map<string, Item[]>()
    for (const item of started) {
      sent.set(item.folder ?? '', [...(sent.get(item.folder ?? '') ?? []), item])
    }
    for (const [folder, list] of sent) sections.push({ key: `sent:${folder}`, folder, items: list })
  }

  return (
    <div className="space-y-4">
      <div
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => void onDrop(event)}
        className={cn(
          'rounded-[var(--radius-card)] border-2 border-dashed p-6 sm:p-8 text-center transition-colors',
          dragging
            ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)]'
            : 'border-[var(--color-border-strong)]',
        )}
      >
        <Upload className="mx-auto mb-3 size-7 text-[var(--color-ink-faint)]" />
        <p className="text-sm font-medium">
          {modelId ? 'Drop files to add to this model' : 'Drop files or folders here'}
        </p>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          {modelId
            ? '3D files, sliced G-code, images and documents. Same-named files are kept side by side, never replaced. ZIP files are unpacked into the model.'
            : '3D files, sliced G-code, images and documents. Add a 3MF and its G-code together and they become one model.'}
        </p>

        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => inputRef.current?.click()}>
            Choose files
          </Button>
          {!modelId && (
            <Button variant="secondary" size="sm" onClick={() => folderRef.current?.click()}>
              <FolderUp />
              Choose a folder
            </Button>
          )}
        </div>

        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            add([...(event.target.files ?? [])].map((file) => ({ file, relativePath: file.name })))
            // So picking the same file again, after removing it, still registers.
            event.target.value = ''
          }}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          hidden
          // Non-standard but universally supported; the only way to pick a whole
          // folder and keep its structure.
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(event) => {
            add(
              [...(event.target.files ?? [])].map((file) => ({
                file,
                relativePath:
                  (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
              })),
            )
            event.target.value = ''
          }}
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {canSplit && (
        <fieldset disabled={starting} className="space-y-2">
          <legend className="text-sm font-medium">These files are</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={`${fieldId}-loose`}
                checked={loose === 'together'}
                onChange={() => setLoose('together')}
              />
              One model
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={`${fieldId}-loose`}
                checked={loose === 'separate'}
                onChange={() => setLoose('separate')}
              />
              {plan!.separateCount} separate models
            </label>
          </div>
        </fieldset>
      )}

      {looseModels.length === 1 && (
        <Field
          label="Folder name"
          htmlFor={`${fieldId}-name`}
          hint="The new model starts out with this name."
        >
          <Input
            value={name ?? looseModels[0]!.folder}
            onChange={(event) => setName(event.target.value)}
            disabled={starting}
            maxLength={120}
          />
        </Field>
      )}

      {looseModels.some((model) => model.slicedOnly) && (
        <Callout icon={<Info />}>
          <p>
            {looseModels.length === 1
              ? 'Only sliced files here, so this becomes a model without a 3D preview.'
              : 'Sliced files that match no 3D file here become models without a 3D preview.'}{' '}
            To put G-code with a model you already have, open that model and use{' '}
            <span className="font-medium text-[var(--color-ink)]">Add files</span>.
          </p>
        </Callout>
      )}

      {(rejected.length > 0 || unplaced.length > 0) && (
        <Callout tone="warning" icon={<TriangleAlert />} title="Some files will not be uploaded">
          {rejected.length > 0 && (
            <p className="break-words">Format not supported: {namesOf(rejected)}</p>
          )}
          {unplaced.length > 0 && (
            <p className="break-words">No 3D or sliced file to go with: {namesOf(unplaced)}</p>
          )}
        </Callout>
      )}

      {items.length > 0 && (
        <>
          <div className="flex items-center justify-between">
            <p className="text-sm text-[var(--color-ink-muted)]">
              {items.length} file{items.length === 1 ? '' : 's'} · {formatBytes(totalBytes)}
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" disabled={busy} onClick={clear}>
                Clear
              </Button>
              <Button size="sm" disabled={starting || count === 0} onClick={() => void start()}>
                <Upload />
                Upload {count > 0 ? count : ''}
              </Button>
            </div>
          </div>

          {sections.map((section) => (
            <div
              key={section.key}
              className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)]"
            >
              {section.folder != null && (
                <p className="flex items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm">
                  <Folder className="size-4 shrink-0 text-[var(--color-ink-faint)]" />
                  <span className="min-w-0 truncate font-medium">{section.folder}</span>
                  {section.note && (
                    <span className="shrink-0 text-xs text-[var(--color-ink-muted)]">
                      {section.note}
                    </span>
                  )}
                </p>
              )}
              <ul className="divide-y divide-[var(--color-border)]">
                {section.items.map((item) => (
                  <ItemRow key={item.id} item={item} onRemove={() => cancel(item)} />
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
    </div>
  )
}

function ItemRow({ item, onRemove }: { item: Item; onRemove: () => void }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="w-5 shrink-0">
        {item.status === 'done' && <CheckCircle2 className="size-4 text-[var(--color-success)]" />}
        {item.status === 'failed' && (
          <TriangleAlert className="size-4 text-[var(--color-danger)]" />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm" title={item.path}>
          {item.path}
        </span>
        {item.status === 'uploading' && (
          <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-[var(--color-surface-2)]">
            <span
              className="block h-full bg-[var(--color-accent)] transition-[width]"
              style={{ width: `${Math.round(item.progress * 100)}%` }}
            />
          </span>
        )}
        {item.error && (
          <span className="block text-xs text-[var(--color-danger)]">{item.error}</span>
        )}
      </span>

      <span className="shrink-0 text-xs tabular-nums text-[var(--color-ink-muted)]">
        {item.status === 'uploading'
          ? `${Math.round(item.progress * 100)}%`
          : formatBytes(item.file.size)}
      </span>

      {item.status !== 'done' && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onRemove}
          aria-label={`Remove ${item.path}`}
          className="size-7 shrink-0"
        >
          <X />
        </Button>
      )}
    </li>
  )
}

/** The first few names, so one stray folder of extras does not fill the page. */
function namesOf(items: Item[]): string {
  const shown = items.slice(0, 5).map((item) => item.path)
  const rest = items.length - shown.length
  return shown.join(', ') + (rest > 0 ? ` and ${rest} more` : '')
}

/** Recursively reads a dropped directory entry. */
async function walkEntry(
  entry: FileSystemEntry,
  prefix: string,
  out: { file: File; relativePath: string }[],
): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    )
    out.push({ file, relativePath: prefix ? `${prefix}/${entry.name}` : entry.name })
    return
  }

  if (!entry.isDirectory) return
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  const nested = prefix ? `${prefix}/${entry.name}` : entry.name

  /*
   * readEntries returns at most 100 entries per call and signals the end with
   * an empty batch. Reading once silently truncates any folder with more than
   * a hundred files, which a model pack very often has.
   */
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    )
    if (batch.length === 0) break
    await Promise.all(batch.map((child) => walkEntry(child, nested, out)))
  }
}
