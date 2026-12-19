'use client'

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type { MeshFormat } from '@/workers/mesh-loader.worker'

/** A file the rail can show: a mesh in the 3D viewer, or an image as it is. */
export type PreviewItem = {
  id: string
  filename: string
  kind: 'mesh' | 'image'
  /** For meshes only. */
  format?: MeshFormat
  size: number
  triangles: number | null
  dimensions: string | null
  /** For images: the picture itself. For meshes: a render to show while loading. */
  imageUrl: string | null
  /** A small picture for the gallery; null when there is nothing rendered yet. */
  thumbUrl?: string | null
  /**
   * A print photo rather than a model file. Shown like an image, but it is
   * not a file of the model: no file download, no slicer.
   */
  photo?: boolean
  canOpenInSlicer: boolean
}

type View = 'image' | 'model'

type PreviewState = {
  items: Map<string, PreviewItem>
  /** The mesh the 3D view shows, or loads when switched to. */
  meshId: string | null
  /** An image picked from the files; null shows the model's own artwork. */
  imageId: string | null
  view: View
  /** Whether the 3D view has been shown, so the viewer stays mounted after. */
  modelVisited: boolean
  setView: (view: View) => void
  /** Show a file in the rail. Files the rail cannot show are ignored. */
  show: (fileId: string) => void
  /** Whether the rail is currently showing this file. */
  isShowing: (fileId: string) => boolean
  /** The sliced files "Ready to print" offers, in its order. */
  plateIds: ReadonlySet<string>
  /** The plate "Ready to print" has picked; null without plates. */
  plateId: string | null
  /** Pick a plate, from the strip or the files table. Other files are ignored. */
  pickPlate: (fileId: string) => void
}

const PreviewContext = createContext<PreviewState | null>(null)

/**
 * What the rail beside the model page shows, and which plate "Ready to print"
 * has picked, shared with the files table so that picking a row puts it in
 * the viewer or picks its plate, and the table follows either.
 */
export function PreviewProvider({
  items,
  initialMeshId,
  hasArtwork,
  plates = [],
  children,
}: {
  items: PreviewItem[]
  initialMeshId: string | null
  /** With artwork to show, the rail starts on it and loads the mesh on request. */
  hasArtwork: boolean
  /** Ids of the sliced files "Ready to print" offers; the first starts picked. */
  plates?: string[]
  children: ReactNode
}) {
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const initialView: View = hasArtwork || !initialMeshId ? 'image' : 'model'
  const [meshId, setMeshId] = useState(initialMeshId)
  const [imageId, setImageId] = useState<string | null>(null)
  const [view, setViewState] = useState<View>(initialView)
  const [modelVisited, setModelVisited] = useState(initialView === 'model')
  const plateIds = useMemo(() => new Set(plates), [plates])
  const [pickedPlate, setPickedPlate] = useState<string | null>(plates[0] ?? null)
  // A plate that has gone (deleted, refreshed away) falls back to the first.
  const plateId = pickedPlate && plateIds.has(pickedPlate) ? pickedPlate : (plates[0] ?? null)

  const pickPlate = useCallback(
    (fileId: string) => {
      if (plateIds.has(fileId)) setPickedPlate(fileId)
    },
    [plateIds],
  )

  const setView = useCallback((next: View) => {
    if (next === 'model') setModelVisited(true)
    setViewState(next)
  }, [])

  const show = useCallback(
    (fileId: string) => {
      const item = byId.get(fileId)
      if (!item) return
      if (item.kind === 'mesh') {
        setMeshId(item.id)
        setView('model')
      } else {
        setImageId(item.id)
        setView('image')
      }
    },
    [byId, setView],
  )

  const isShowing = useCallback(
    (fileId: string) => (view === 'model' ? meshId === fileId : imageId === fileId),
    [view, meshId, imageId],
  )

  const value = useMemo(
    () => ({
      items: byId,
      meshId,
      imageId,
      view,
      modelVisited,
      setView,
      show,
      isShowing,
      plateIds,
      plateId,
      pickPlate,
    }),
    [
      byId,
      meshId,
      imageId,
      view,
      modelVisited,
      setView,
      show,
      isShowing,
      plateIds,
      plateId,
      pickPlate,
    ],
  )

  return <PreviewContext.Provider value={value}>{children}</PreviewContext.Provider>
}

export function usePreview(): PreviewState {
  const value = useContext(PreviewContext)
  if (!value) throw new Error('usePreview must be used inside PreviewProvider')
  return value
}
