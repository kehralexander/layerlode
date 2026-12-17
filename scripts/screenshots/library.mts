/**
 * Writes the screenshot library: eighteen small, recognisable models with
 * sidecars for their creator, tags and licence, plus a project image.
 *
 * Every model is generated here, so the README never shows somebody else's
 * design.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { renderThumbnail } from '@pb/mesh'
import {
  binaryStl,
  box,
  cylinder,
  lathe,
  onBed,
  prism,
  rotateX,
  rotateY,
  scale,
  sphere,
  torus,
  translate,
  tray,
  type Mesh,
} from './geometry.mts'

interface DemoModel {
  folder: string
  files: Record<string, Mesh>
  creator?: string
  tags?: string[]
  license?: string
  notes?: string
}

function dragonParts(): Record<string, Mesh> {
  const body = [
    ...scale(sphere([0, 0, 0], 10), [1.6, 1, 0.9]),
    ...sphere([-14, 0, -2], 6),
    ...sphere([-24, 0, -4], 4),
    ...sphere([8, 6, -8], 4),
    ...sphere([8, -6, -8], 4),
    ...sphere([-8, 6, -8], 4),
    ...sphere([-8, -6, -8], 4),
  ]
  const head = [
    ...sphere([22, 0, 6], 7),
    ...scale(sphere([0, 0, 0], 4), [1.6, 1, 0.8]).map((t) =>
      t.map(([x, y, z]) => [x + 29, y, z + 4]),
    ),
    ...translate(
      lathe(
        [
          [2, 0],
          [0.1, 7],
        ],
        12,
      ),
      [20, 3, 11],
    ),
    ...translate(
      lathe(
        [
          [2, 0],
          [0.1, 7],
        ],
        12,
      ),
      [20, -3, 11],
    ),
  ] as Mesh
  // Swept back and up from the shoulders; the right wing mirrors the left.
  const wing = (side: 1 | -1): Mesh => {
    const outline: [number, number][] =
      side === 1
        ? [
            [-10, 0],
            [12, 0],
            [-16, 28],
          ]
        : [
            [-10, 0],
            [-16, -28],
            [12, 0],
          ]
    return translate(rotateX(prism(outline, 1.6), side * 35), [0, side * 6, 6])
  }
  return {
    'body.stl': onBed([...body, ...head, ...wing(1), ...wing(-1)]),
    'head.stl': onBed(head),
    'wing-left.stl': onBed(
      prism(
        [
          [-10, 0],
          [12, 0],
          [-16, 28],
        ],
        1.6,
      ),
    ),
    'wing-right.stl': onBed(
      prism(
        [
          [-10, 0],
          [-16, -28],
          [12, 0],
        ],
        1.6,
      ),
    ),
    'tail.stl': onBed([
      ...sphere([0, 0, 0], 6),
      ...sphere([-10, 0, -2], 4),
      ...sphere([-18, 0, -3], 3),
    ]),
  }
}

function chess(profile: [number, number][], extra: Mesh = []): Mesh {
  return onBed([...lathe(profile, 48), ...extra])
}

const MODELS: DemoModel[] = [
  {
    folder: 'Articulated Dragon',
    files: dragonParts(),
    creator: 'Fotis Mint',
    tags: ['dragons', 'print-in-place'],
    notes: 'Prints in place, no supports. Wiggle the joints free while still warm.',
  },
  {
    folder: 'Bag Clip',
    files: {
      'bag-clip.stl': onBed([
        ...box(0, 0, 0, 60, 4, 10),
        ...box(0, 8, 0, 60, 4, 10),
        ...cylinder(62, 6, 0, 6, 10),
      ]),
    },
  },
  {
    folder: 'Kitchen/Bud Vase',
    files: {
      'bud-vase.stl': chess(
        [
          [16, 0],
          [22, 12],
          [24, 24],
          [20, 40],
          [9, 54],
          [7, 60],
          [10, 66],
        ],
        [],
      ),
    },
    creator: 'Forge & Fable',
    tags: ['home', 'kitchen', 'vase-mode'],
    license: 'CC BY 4.0',
  },
  {
    folder: 'Cable Tidy',
    files: { 'cable-tidy.stl': onBed(torus([0, 0, 0], 14, 4)) },
    tags: ['organizer'],
  },
  {
    folder: 'Desk/Desk Organizer',
    files: {
      'desk-organizer.stl': onBed([
        ...tray(0, 0, 120, 80, 40, 2.4),
        ...tray(0, 40, 60, 40, 70, 2.4),
        ...box(60, 0, 0, 2.4, 80, 40),
      ]),
    },
    creator: 'Ready Set Print',
    tags: ['organizer', 'desk'],
    license: 'CC BY-NC 4.0',
  },
  {
    folder: 'Filament Swatch',
    files: {
      'filament-swatch.stl': onBed([...box(0, 0, 0, 40, 30, 2), ...box(0, 0, 2, 40, 8, 1)]),
    },
  },
  {
    folder: 'Gridfinity Bin 2x3',
    files: {
      'gridfinity-bin-2x3.stl': onBed([
        ...tray(0, 0, 84, 126, 42, 1.6),
        ...box(0, 41, 0, 84, 1.6, 30),
        ...box(0, 83, 0, 84, 1.6, 30),
      ]),
    },
    creator: 'Ready Set Print',
    tags: ['organizer', 'gridfinity'],
    license: 'MIT',
  },
  {
    folder: 'Headphone Hook',
    files: {
      'headphone-hook.stl': onBed([
        ...box(0, 0, 0, 30, 8, 60),
        ...box(0, 0, 60, 30, 40, 8),
        ...box(0, 32, 40, 30, 8, 28),
      ]),
    },
    creator: 'Forge & Fable',
    tags: ['home', 'desk'],
  },
  {
    folder: 'Chess/King',
    files: {
      'king.stl': chess(
        [
          [14, 0],
          [14, 4],
          [10, 8],
          [7, 30],
          [10, 34],
          [6, 38],
          [8, 46],
          [4, 50],
        ],
        [...box(-1.5, -1.5, 50, 3, 3, 12), ...box(-5, -1.5, 55, 10, 3, 3)],
      ),
    },
    creator: 'Fotis Mint',
    tags: ['chess', 'games'],
    license: 'CC BY 4.0',
  },
  {
    folder: 'Chess/Pawn',
    files: {
      'pawn.stl': chess(
        [
          [12, 0],
          [12, 4],
          [8, 7],
          [5, 20],
          [8, 23],
          [4, 26],
        ],
        sphere([0, 0, 31], 7),
      ),
    },
    creator: 'Fotis Mint',
    tags: ['chess', 'games'],
    license: 'CC BY 4.0',
  },
  {
    folder: 'Chess/Rook',
    files: {
      'rook.stl': chess([
        [13, 0],
        [13, 4],
        [9, 8],
        [8, 28],
        [11, 31],
        [11, 40],
      ]),
    },
    creator: 'Fotis Mint',
    tags: ['chess', 'games'],
    license: 'CC BY 4.0',
  },
  {
    folder: 'Kitchen/Paper Towel Holder',
    files: {
      'paper-towel-holder.stl': onBed([...cylinder(0, 0, 0, 40, 6), ...cylinder(0, 0, 6, 8, 160)]),
    },
    creator: 'Forge & Fable',
    tags: ['kitchen', 'home'],
  },
  {
    folder: 'Mushroom Lamp',
    files: {
      'mushroom-lamp.stl': chess([
        [16, 0],
        [14, 20],
        [14, 36],
        [44, 40],
        [40, 50],
        [24, 58],
        [0.5, 62],
      ]),
    },
    creator: 'Forge & Fable',
    tags: ['home', 'lighting'],
    license: 'CC BY-SA 4.0',
  },
  {
    folder: 'Plant Pot',
    files: {
      'plant-pot.stl': chess([
        [30, 0],
        [36, 40],
        [40, 44],
        [40, 50],
      ]),
    },
    creator: 'Forge & Fable',
    tags: ['home', 'garden'],
  },
  {
    folder: 'Desk/Pen Holder',
    files: {
      'pen-holder.stl': onBed(
        lathe(
          [
            [22, 0],
            [22, 95],
          ],
          6,
        ),
      ),
    },
    creator: 'Ready Set Print',
    tags: ['organizer', 'desk'],
  },
  {
    folder: 'Desk/Phone Stand',
    files: {
      'phone-stand.stl': onBed([
        ...box(0, 0, 0, 70, 70, 5),
        ...translate(rotateX(box(0, 0, 0, 70, 6, 80), -25), [0, 18, 3]),
        ...box(0, 0, 5, 70, 6, 10),
      ]),
    },
    creator: 'Ready Set Print',
    tags: ['organizer', 'desk'],
    license: 'CC BY 4.0',
  },
  {
    folder: 'Tools/Hex Key Rack',
    files: {
      'hex-key-rack.stl': onBed([
        ...box(0, 0, 0, 110, 24, 16),
        ...Array.from({ length: 8 }, (_, i) =>
          cylinder(10 + i * 13, 12, 16, 3 + i * 0.3, 4, 6),
        ).flat(),
      ]),
    },
    creator: 'Ready Set Print',
    tags: ['workshop', 'organizer'],
  },
  {
    folder: 'Tools/Spool Holder',
    files: {
      'spool-holder.stl': onBed([
        ...box(0, 0, 0, 80, 60, 6),
        ...rotateY(cylinder(0, 30, 0, 12, 90), 90).map((t) =>
          t.map(([x, y, z]) => [x + 80, y, z + 40]),
        ),
        ...box(0, 18, 6, 10, 24, 46),
      ] as Mesh),
    },
    tags: ['workshop'],
  },
]

export async function writeDemoLibrary(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true })
  for (const model of MODELS) {
    const dir = path.join(root, model.folder)
    await mkdir(dir, { recursive: true })
    for (const [name, mesh] of Object.entries(model.files)) {
      await writeFile(path.join(dir, name), binaryStl(mesh))
    }
    if (model.creator || model.tags || model.license || model.notes) {
      const sidecar = {
        version: 1,
        generator: 'layerlode',
        creator: model.creator ?? null,
        tags: model.tags ?? [],
        license: model.license ?? null,
        notes: model.notes ?? null,
      }
      await writeFile(path.join(dir, '.layerlode.json'), JSON.stringify(sidecar, null, 2) + '\n')
    }
  }

  // A project image beside the dragon's parts, for the model page's gallery.
  const dragon = binaryStl(dragonParts()['body.stl']!)
  const image = await renderThumbnail('stl', () => Readable.from(dragon), {
    size: 900,
    format: 'png',
    direction: [0.8, -1, 0.6],
    material: [0.86, 0.36, 0.22],
    background: [0.97, 0.95, 0.9, 1],
  })
  await mkdir(path.join(root, 'Articulated Dragon', 'images'), { recursive: true })
  await writeFile(path.join(root, 'Articulated Dragon', 'images', 'painted.png'), image.data)
}

/** The camera frame for the paused Kobra X: the organiser it is printing, in orange. */
export async function cameraFrame(): Promise<Buffer> {
  const organiser = binaryStl(
    MODELS.find((m) => m.folder === 'Desk/Desk Organizer')!.files['desk-organizer.stl']!,
  )
  const frame = await renderThumbnail('stl', () => Readable.from(organiser), {
    size: 640,
    format: 'png',
    direction: [0.3, -1, 0.45],
    material: [0.95, 0.55, 0.15],
    background: [0.16, 0.17, 0.19, 1],
    margin: 0.2,
  })
  return frame.data
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const target = process.argv[2]
  if (!target) throw new Error('usage: library.mts <directory>')
  await writeDemoLibrary(target)
  console.log(`wrote ${MODELS.length} models to ${target}`)
}
