'use client'

import { useState } from 'react'
import { ModelPreview } from '@/components/viewer/model-preview'
import { ThumbnailGallery, type GalleryItem } from '@/components/model/thumbnail-gallery'

type MeshFormat = 'stl' | '3mf' | 'obj' | 'ply'

/** A file of the shared model the viewer can show. Never a print photo. */
export interface ShareItem {
  id: string
  kind: 'part' | 'image'
  filename: string
  /** Parts only. */
  format?: MeshFormat
  size: number
  /** Rendered thumbnail, when there is one. */
  thumbKey: string | null
}

/**
 * The 3D viewer on a shared page, with a gallery of the model's parts and
 * project images under it.
 *
 * The same viewer the app uses, pointed at the share file route instead of the
 * authenticated one — an anonymous visitor has no session for the normal route
 * to check. Every URL here goes through the token, and the route checks the
 * token against each file, so the gallery can only ever reach this model's own
 * files. Print photos are not offered at all: they carry no public/private
 * flag, and someone sharing a model has not said they meant to share those.
 */
export function ShareViewer({
  token,
  items,
  initialMeshId,
  heroId,
  heroKey,
}: {
  token: string
  items: ShareItem[]
  /** The part loaded first: the largest. */
  initialMeshId: string | null
  /** The picture shown first, if any has been rendered. */
  heroId: string | null
  /** The hero's render key; it may be a file the gallery does not list, like a plate. */
  heroKey: string | null
}) {
  const byId = new Map(items.map((item) => [item.id, item]))
  const [meshId, setMeshId] = useState(initialMeshId)
  const [imageId, setImageId] = useState(heroId)
  const [view, setView] = useState<'image' | 'model'>('image')

  const fileUrl = (id: string) => `/api/share/${token}/files/${id}?inline=1`
  const thumbUrl = (item: ShareItem) =>
    item.thumbKey
      ? `/api/share/${token}/files/${item.id}?thumb=1&v=${encodeURIComponent(item.thumbKey)}`
      : null

  const mesh = meshId ? byId.get(meshId) : undefined
  const image = imageId ? byId.get(imageId) : undefined
  // A picked image is shown as itself; the starting hero may be a part's render.
  const imageUrl = image
    ? image.kind === 'image'
      ? fileUrl(image.id)
      : thumbUrl(image)
    : imageId && imageId === heroId && heroKey
      ? `/api/share/${token}/files/${heroId}?thumb=1&v=${encodeURIComponent(heroKey)}`
      : null

  const gallery: GalleryItem[] = items.map((item) => ({
    id: item.id,
    kind: item.kind,
    label: item.filename,
    thumbUrl: thumbUrl(item) ?? (item.kind === 'image' ? fileUrl(item.id) : null),
  }))

  function select(id: string) {
    const item = byId.get(id)
    if (!item) return
    if (item.kind === 'part') {
      setMeshId(id)
      // Its own render shows behind the viewer while the mesh loads.
      if (item.thumbKey) setImageId(id)
      setView('model')
    } else {
      setImageId(id)
      setView('image')
    }
  }

  return (
    <div className="space-y-3">
      <ModelPreview
        // A new pick starts the preview afresh on what was picked.
        key={`${view}:${view === 'model' ? meshId : imageId}`}
        initialView={view}
        name={mesh?.filename || 'Shared model'}
        imageUrl={imageUrl}
        model={
          mesh?.format
            ? {
                fileId: mesh.id,
                format: mesh.format,
                fileSize: mesh.size,
                filename: mesh.filename,
                thumbnailFileId: mesh.thumbKey ? mesh.id : null,
                thumbnailKey: mesh.thumbKey,
                urlFor: (id, kind) =>
                  kind === 'thumb'
                    ? `/api/share/${token}/files/${id}?thumb=1`
                    : `/api/share/${token}/files/${id}?inline=1`,
              }
            : null
        }
      />
      <ThumbnailGallery
        items={gallery}
        isActive={(id) => (view === 'model' ? meshId === id : imageId === id)}
        onSelect={select}
      />
    </div>
  )
}
