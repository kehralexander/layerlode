'use client'

import { Plus, Trash2 } from 'lucide-react'
import {
  FILE_PLACEHOLDER,
  MAX_CUSTOM_SLICERS,
  SLICERS,
  type CustomSlicer,
  type CustomSlicerId,
  type SlicerSettings,
} from '@pb/core/slicers'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Toggle } from './toggle'

/**
 * Which slicers "Open in slicer" offers on this instance.
 *
 * Instance-wide, because adding a link that every user is shown is an admin's
 * decision. Which slicers are installed differs per computer, so each browser
 * hides the ones it lacks from the menu itself; this list is the most any
 * browser can see.
 */
export function SlicerSettingsSection({
  value,
  onChange,
}: {
  value: SlicerSettings
  onChange: (value: SlicerSettings) => void
}) {
  const disabled = new Set<string>(value.disabled)

  function toggle(id: (typeof SLICERS)[number]['id'], on: boolean) {
    const next = on ? value.disabled.filter((d) => d !== id) : [...value.disabled, id]
    onChange({ ...value, disabled: next as SlicerSettings['disabled'] })
  }

  function update(index: number, patch: Partial<CustomSlicer>) {
    onChange({
      ...value,
      custom: value.custom.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
    })
  }

  function add() {
    // A stable id, so browsers that hid this slicer keep it hidden after a rename.
    // Not crypto.randomUUID: it only exists on HTTPS, and plenty of instances
    // are reached over plain HTTP on a LAN.
    const id = `custom-${Math.random().toString(36).slice(2, 10)}` as CustomSlicerId
    onChange({
      ...value,
      custom: [
        ...value.custom,
        { id, label: '', template: `myslicer://open?file=${FILE_PLACEHOLDER}` },
      ],
    })
  }

  function remove(index: number) {
    onChange({ ...value, custom: value.custom.filter((_, i) => i !== index) })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Open in slicer</CardTitle>
        <CardDescription>
          The slicers offered on a model. Everyone can hide the ones they do not have from the menu,
          in their own browser.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          {SLICERS.map((slicer) => (
            <Toggle
              key={slicer.id}
              label={slicer.label}
              hint={slicer.hint}
              checked={!disabled.has(slicer.id)}
              onChange={(on) => toggle(slicer.id, on)}
            />
          ))}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium text-[var(--color-ink)]">Other slicers</p>
          <p className="text-xs text-[var(--color-ink-faint)]">
            For a slicer not listed above. Give the link it registers, with {FILE_PLACEHOLDER} where
            the file goes, for example myslicer://open?file={FILE_PLACEHOLDER}. It is always sent a
            3MF. Web links are not accepted.
          </p>
          {value.custom.length > 0 && (
            <ul className="space-y-3 sm:space-y-2">
              {value.custom.map((entry, index) => (
                <li
                  key={entry.id}
                  className="grid grid-cols-[minmax(0,1fr)_2.25rem] gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_2.25rem]"
                >
                  <Input
                    aria-label="Slicer name"
                    value={entry.label}
                    placeholder="My slicer"
                    onChange={(e) => update(index, { label: e.target.value })}
                    className="col-span-2 sm:col-span-1"
                  />
                  <Input
                    aria-label={`Link for ${entry.label || 'this slicer'}`}
                    value={entry.template}
                    spellCheck={false}
                    onChange={(e) => update(index, { template: e.target.value })}
                    className="font-mono text-xs"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${entry.label || 'this slicer'}`}
                    onClick={() => remove(index)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={add}
            disabled={value.custom.length >= MAX_CUSTOM_SLICERS}
          >
            <Plus />
            Add a slicer
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
