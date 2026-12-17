'use client'

import { Card } from '@/components/ui/card'
import { ThumbnailGallery, type GalleryItem } from '@/components/model/thumbnail-gallery'
import { usePreview } from './preview-context'

/**
 * Thumbnails of everything the rail above can show: the model's parts, its
 * project images and its print photos. Picking one shows it in the rail, the
 * same as picking its row in the files table.
 */
export function PreviewGallery() {
  const { items, show, isShowing } = usePreview()
  const gallery: GalleryItem[] = [...items.values()].map((item) => ({
    id: item.id,
    kind: item.kind === 'mesh' ? 'part' : item.photo ? 'photo' : 'image',
    label: item.filename,
    thumbUrl: item.thumbUrl ?? null,
  }))
  if (gallery.length < 2) return null
  return (
    <Card className="p-3">
      <ThumbnailGallery items={gallery} isActive={isShowing} onSelect={show} />
    </Card>
  )
}
