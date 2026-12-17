'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { EyeOff, FolderInput, FolderMinus, FolderPlus, Heart, Loader2, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  SelectionContext,
  type SelectionState,
  type Visible,
} from '@/components/model/model-selection'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Select } from '@/components/ui/select'
import { ACTIVITY_REFRESH_EVENT } from '@/components/shell/activity-events'
import {
  bulkLike,
  bulkMove,
  bulkRemove,
  bulkSetCollection,
  listBulkMoveTargets,
  type BulkResult,
} from './bulk-actions'

/**
 * Selecting several models on the grid and acting on them together.
 *
 * The selection is the visible page only, and is dropped when the page
 * changes: a selection that silently carried across pages and filters would
 * mean acting on models nobody can see any more, which is the wrong surprise
 * for "remove from library".
 */

export interface BulkPermissions {
  like: boolean
  collect: boolean
  move: boolean
  remove: boolean
}

export function BulkSelection({
  visible,
  permissions,
  collections,
  children,
}: {
  visible: Visible[]
  permissions: BulkPermissions
  collections: { id: string; name: string }[]
  children: React.ReactNode
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const anchor = useRef<string | null>(null)
  const key = visible.map((model) => model.publicId).join(',')

  /*
   * A new page, a new filter or a refresh after removing: start again. Done
   * while rendering rather than in an effect, so the stale selection is never
   * shown; a stale anchor is harmless, since it is no longer on the page.
   */
  const [seenKey, setSeenKey] = useState(key)
  if (seenKey !== key) {
    setSeenKey(key)
    setSelected(new Set())
  }

  const state = useMemo<SelectionState>(
    () => ({
      selected,
      toggle(publicId, extend) {
        const ids = visible.map((model) => model.publicId)
        const from = anchor.current ? ids.indexOf(anchor.current) : -1
        const to = ids.indexOf(publicId)
        setSelected((current) => {
          const next = new Set(current)
          // Shift-click selects the run from the last card clicked, as a file
          // manager does; the run takes the state of the card that ends it.
          if (extend && from >= 0 && to >= 0) {
            const on = !current.has(publicId)
            for (const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) {
              if (on) next.add(id)
              else next.delete(id)
            }
          } else if (next.has(publicId)) next.delete(publicId)
          else next.add(publicId)
          return next
        })
        anchor.current = publicId
      },
    }),
    [selected, visible],
  )

  return (
    <SelectionContext.Provider value={state}>
      <BulkActionBar
        visible={visible}
        selected={selected}
        setSelected={setSelected}
        permissions={permissions}
        collections={collections}
      />
      {children}
    </SelectionContext.Provider>
  )
}

type Dialogs = 'move' | 'collection' | 'remove' | null

function BulkActionBar({
  visible,
  selected,
  setSelected,
  permissions,
  collections,
}: {
  visible: Visible[]
  selected: ReadonlySet<string>
  setSelected: (next: ReadonlySet<string>) => void
  permissions: BulkPermissions
  collections: { id: string; name: string }[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [dialog, setDialog] = useState<Dialogs>(null)
  const [result, setResult] = useState<BulkResult | null>(null)

  const count = selected.size
  const ids = [...selected]
  const allSelected = count > 0 && count === visible.length
  const someSelected = count > 0 && !allSelected
  const selectAll = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = someSelected
  }, [someSelected])

  if (!Object.values(permissions).some(Boolean)) return null

  function run(action: () => Promise<BulkResult>, after?: (result: BulkResult) => void) {
    setResult(null)
    startTransition(async () => {
      const outcome = await action()
      setResult(outcome)
      // Closed either way, so the answer below the bar is not behind a dialog.
      setDialog(null)
      if (outcome.ok) {
        after?.(outcome)
        router.refresh()
      }
    })
  }

  return (
    <div className="sticky top-2 z-30 mb-4">
      <div
        role="toolbar"
        aria-label="Selected models"
        className={cn(
          'flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border px-3 py-2 text-sm',
          count > 0
            ? 'border-[var(--color-accent)] bg-[var(--color-surface)] shadow-[var(--shadow-pop)]'
            : 'border-[var(--color-border)] bg-[var(--color-surface)]',
        )}
      >
        <label className="flex cursor-pointer items-center gap-2 pr-2">
          <Checkbox
            ref={selectAll}
            checked={allSelected}
            onChange={() =>
              setSelected(allSelected ? new Set() : new Set(visible.map((m) => m.publicId)))
            }
          />
          <span aria-live="polite">
            {count > 0 ? `${count} selected` : 'Select all on this page'}
          </span>
        </label>

        {count > 0 && (
          <>
            {permissions.like && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => run(() => bulkLike(ids))}
              >
                <Heart />
                Like
              </Button>
            )}
            {permissions.collect && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => setDialog('collection')}
              >
                <FolderPlus />
                Collection
              </Button>
            )}
            {permissions.move && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => setDialog('move')}
              >
                <FolderInput />
                Move
              </Button>
            )}
            {permissions.remove && (
              <Button
                size="sm"
                variant="ghost"
                className="text-[var(--color-danger)]"
                disabled={pending}
                onClick={() => setDialog('remove')}
              >
                <EyeOff />
                Remove
              </Button>
            )}
            {pending && <Loader2 className="size-4 animate-spin" aria-label="Working" />}
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => {
                setSelected(new Set())
                setResult(null)
              }}
            >
              <X />
              Clear
            </Button>
          </>
        )}
      </div>

      {result && <ResultNotice result={result} onDismiss={() => setResult(null)} />}

      <MoveDialog
        open={dialog === 'move'}
        count={count}
        pending={pending}
        onOpenChange={(open) => setDialog(open ? 'move' : null)}
        onMove={(libraryId) =>
          run(
            () => bulkMove(ids, libraryId),
            (outcome) => {
              // Ask the activity panel to look now rather than at its next poll.
              if (outcome.ok && outcome.batchId)
                window.dispatchEvent(new Event(ACTIVITY_REFRESH_EVENT))
            },
          )
        }
      />
      <CollectionDialog
        open={dialog === 'collection'}
        count={count}
        pending={pending}
        collections={collections}
        onOpenChange={(open) => setDialog(open ? 'collection' : null)}
        onApply={(collectionId, member) => run(() => bulkSetCollection(ids, collectionId, member))}
      />
      <RemoveDialog
        open={dialog === 'remove'}
        count={count}
        pending={pending}
        onOpenChange={(open) => setDialog(open ? 'remove' : null)}
        onRemove={() =>
          run(
            () => bulkRemove(ids),
            () => setSelected(new Set()),
          )
        }
      />
    </div>
  )
}

function ResultNotice({ result, onDismiss }: { result: BulkResult; onDismiss: () => void }) {
  return (
    <div
      role="status"
      className={cn(
        'mt-2 rounded-[var(--radius-card)] border bg-[var(--color-surface)] px-3 py-2 text-sm shadow-[var(--shadow-pop)]',
        result.ok && result.failures.length === 0
          ? 'border-[var(--color-border)]'
          : 'border-[var(--color-danger)]',
      )}
    >
      <div className="flex items-start gap-2">
        <p className="flex-1">{result.ok ? result.message : result.error}</p>
        <Button
          size="icon"
          variant="ghost"
          className="-my-1 size-7"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <X />
        </Button>
      </div>
      {result.ok && result.failures.length > 0 && (
        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-xs text-[var(--color-ink-muted)]">
          {result.failures.map((failure) => (
            <li key={failure.publicId}>
              <span className="font-medium text-[var(--color-ink)]">
                {failure.name ?? failure.publicId}
              </span>
              : {failure.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const models = (count: number) => `${count} model${count === 1 ? '' : 's'}`

function MoveDialog({
  open,
  count,
  pending,
  onOpenChange,
  onMove,
}: {
  open: boolean
  count: number
  pending: boolean
  onOpenChange: (open: boolean) => void
  onMove: (libraryId: string) => void
}) {
  const [targets, setTargets] = useState<{ id: string; name: string }[] | null>(null)
  const [choice, setChoice] = useState('')
  const [loading, startLoading] = useTransition()

  // Fetched on open: most visits to the grid never move anything.
  useEffect(() => {
    if (!open) return
    startLoading(async () => {
      const list = await listBulkMoveTargets()
      setTargets(list)
      setChoice((current) => current || list[0]?.id || '')
    })
  }, [open])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" title={`Move ${models(count)}`} className="space-y-3">
        <p className="text-sm text-[var(--color-ink-muted)]">
          Each model keeps its tags, notes, collections and share link. The files are moved in the
          background, one model at a time; progress shows in the corner. Models that cannot go to
          the library you pick are listed, and the rest still move.
        </p>
        {loading || targets === null ? (
          <Loader2 className="size-4 animate-spin" />
        ) : targets.length === 0 ? (
          <p className="text-sm text-[var(--color-ink-muted)]">
            No library accepts moves. Only managed libraries, and in-place ones with writes enabled,
            can take models.
          </p>
        ) : (
          <Select
            aria-label="Destination library"
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
          >
            {targets.map((target) => (
              <option key={target.id} value={target.id}>
                {target.name}
              </option>
            ))}
          </Select>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={pending || !choice} onClick={() => onMove(choice)}>
            {pending ? <Loader2 className="animate-spin" /> : <FolderInput />}
            Move
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function CollectionDialog({
  open,
  count,
  pending,
  collections,
  onOpenChange,
  onApply,
}: {
  open: boolean
  count: number
  pending: boolean
  collections: { id: string; name: string }[]
  onOpenChange: (open: boolean) => void
  onApply: (collectionId: string, member: boolean) => void
}) {
  const [choice, setChoice] = useState('')
  const selected = choice || collections[0]?.id || ''
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" title={`Collection for ${models(count)}`} className="space-y-3">
        {collections.length === 0 ? (
          <p className="text-sm text-[var(--color-ink-muted)]">
            There are no collections yet. Create one from the Collections page, or from any
            model&rsquo;s page.
          </p>
        ) : (
          <Select
            aria-label="Collection"
            value={selected}
            onChange={(event) => setChoice(event.target.value)}
          >
            {collections.map((collection) => (
              <option key={collection.id} value={collection.id}>
                {collection.name}
              </option>
            ))}
          </Select>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={pending || !selected}
            onClick={() => onApply(selected, false)}
          >
            <FolderMinus />
            Take out
          </Button>
          <Button size="sm" disabled={pending || !selected} onClick={() => onApply(selected, true)}>
            {pending ? <Loader2 className="animate-spin" /> : <FolderPlus />}
            Add
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The same promise as the single remove: forgotten here, untouched on disk. */
function RemoveDialog({
  open,
  count,
  pending,
  onOpenChange,
  onRemove,
}: {
  open: boolean
  count: number
  pending: boolean
  onOpenChange: (open: boolean) => void
  onRemove: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" title={`Remove ${models(count)}`} className="space-y-3">
        <p className="text-sm text-[var(--color-ink-muted)]">
          Forgets {count === 1 ? 'this model' : `these ${count} models`}. Files on disk are not
          deleted: they stay exactly where they are, and a scan will not bring the models back. You
          can undo this from the library settings.
        </p>
        <p className="text-xs text-[var(--color-ink-faint)]">
          To delete files from disk as well, do it one model at a time from its page.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="danger" size="sm" disabled={pending} onClick={onRemove}>
            {pending ? <Loader2 className="animate-spin" /> : <EyeOff />}
            Remove from library
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
