// @contract web/model-file-groups
import { describe, expect, it } from 'vitest'
import {
  groupFiles,
  groupSlicedFiles,
  sharedPrefix,
  slicedPart,
  splitVariant,
  type SlicedFacts,
} from './file-groups'

const file = (filename: string) => ({
  id: filename,
  filename,
  extension: filename.split('.').pop() ?? '',
})

describe('splitVariant', () => {
  it('splits at the first word with a digit', () => {
    expect(splitVariant('Dosing Mechanism Housing 50ml')).toEqual({
      part: 'Dosing Mechanism Housing',
      variant: '50ml',
    })
    expect(splitVariant('Tank 150mm no window')).toEqual({
      part: 'Tank',
      variant: '150mm no window',
    })
  })

  it('splits at a bracket and drops the brackets', () => {
    expect(splitVariant('Cup (up to 95ml)')).toEqual({ part: 'Cup', variant: 'up to 95ml' })
  })

  it('treats underscores as separators', () => {
    expect(splitVariant('arm_left_v2')).toEqual({ part: 'arm_left', variant: 'v2' })
  })

  it('keeps a name that starts with its digits whole', () => {
    expect(splitVariant('01 head')).toEqual({ part: '01 head', variant: '' })
  })

  it('leaves a name with no variant alone', () => {
    expect(splitVariant('Lid')).toEqual({ part: 'Lid', variant: '' })
  })
})

describe('sharedPrefix', () => {
  it('finds the prefix most names share, ending on a separator', () => {
    expect(
      sharedPrefix([
        'Detergent Dispenser - Lid',
        'Detergent Dispenser - Cup (up to 95ml)',
        'Detergent Dispenser - Tank 120mm',
        'Detergent+Dispenser',
      ]),
    ).toBe('Detergent Dispenser - ')
  })

  it('needs a few files before trusting a prefix', () => {
    expect(sharedPrefix(['Body left', 'Body right'])).toBe('')
  })
})

describe('groupFiles', () => {
  const names = [
    'Detergent Dispenser - 50ml.3mf',
    'Detergent+Dispenser.3mf',
    'Detergent Dispenser - Lid.stl',
    'Detergent Dispenser - Cup (up to 95ml).stl',
    'Detergent Dispenser - Cup (up to 120ml).stl',
    'Detergent Dispenser - Dosing Mechanism 50ml.stl',
    'Detergent Dispenser - Dosing Mechanism 120ml.stl',
    'Detergent Dispenser - Dosing Mechanism 40ml.stl',
    'Detergent Dispenser - Dosing Mechanism Housing 40ml.stl',
    'Detergent Dispenser - Tank 120mm no window.stl',
    'Detergent Dispenser - Tank 120mm.stl',
  ]
  const { prefix, groups } = groupFiles(names.map(file))
  const byPart = Object.fromEntries(groups.map((g) => [`${g.part}.${g.extension}`, g]))

  it('strips the shared prefix', () => {
    expect(prefix).toBe('Detergent Dispenser - ')
  })

  it('merges variants of a part and sorts them naturally', () => {
    expect(byPart['Dosing Mechanism.stl']!.variants.map((v) => v.label)).toEqual([
      '40ml',
      '50ml',
      '120ml',
    ])
    expect(byPart['Tank.stl']!.variants.map((v) => v.label)).toEqual(['120mm', '120mm no window'])
  })

  it('does not merge a part into a longer one that starts the same', () => {
    expect(byPart['Dosing Mechanism Housing 40ml.stl']!.variants).toHaveLength(1)
  })

  it('shows a lone file under its whole name', () => {
    expect(byPart['50ml.3mf']).toBeDefined()
    expect(byPart['Detergent+Dispenser.3mf']).toBeDefined()
    expect(byPart['Lid.stl']!.variants[0]!.label).toBe('')
  })

  it('keeps parts in different folders apart', () => {
    const split = groupFiles([file('a/Arm 1.stl'), file('b/Arm 2.stl')]).groups
    expect(split).toHaveLength(2)
  })
})

describe('slicedPart', () => {
  const kobra: SlicedFacts = {
    printerName: 'Anycubic Kobra 4',
    material: 'PETG',
    layerHeightMm: 0.2,
    nozzleMm: 0.4,
    durationMin: 80,
  }

  it.each([
    // Orca's template, and the same with a bare layer height.
    ['panel v1a_Anycubic Kobra 4_PETG_0.2mm_1h19m31s', 'panel v1a'],
    ['Back_Label_Anycubic Kobra 4_PETG_0.20_1h20m', 'Back_Label'],
    // PrusaSlicer's: nozzle and layer before the material, time last.
    ['panel_0.4n_0.2mm_PETG_Anycubic Kobra 4_1h19m', 'panel'],
    // Settings first, and spaced out.
    ['PETG - panel v1a - 0.2mm - 1h 19m', 'panel v1a'],
  ])('cuts the file’s own settings out of %s', (name, part) => {
    expect(slicedPart(name, kobra)).toBe(part)
  })

  it('leaves numbers that are not the file’s settings', () => {
    expect(slicedPart('Bin 4x5x3_Anycubic Kobra 4_PETG_0.2mm_1h19m', kobra)).toBe('Bin 4x5x3')
    expect(slicedPart('Cable 10m_PETG_1h19m', kobra)).toBe('Cable 10m')
    expect(slicedPart('Bracket 0.3mm_PETG_1h19m', kobra)).toBe('Bracket 0.3mm')
    expect(slicedPart('Lid 2_PETG', kobra)).toBe('Lid 2')
  })

  it('cuts a time that no longer matches the file when it ends the name', () => {
    expect(slicedPart('panel_Anycubic Kobra 4_PETG_0.2mm_4h11m40s', kobra)).toBe('panel')
  })

  it('keeps the whole name of a file it knows nothing about', () => {
    expect(slicedPart('panel v1a_Anycubic Kobra 4_PETG_0.2mm_1h19m31s', null)).toBe(
      'panel v1a_Anycubic Kobra 4_PETG_0.2mm_1h19m31s',
    )
    expect(slicedPart('panel v1a', kobra)).toBe('panel v1a')
  })
})

describe('groupSlicedFiles', () => {
  const sliced = (filename: string, facts: SlicedFacts | null) => ({
    ...file(filename),
    sliced: facts,
  })
  const k4 = { printerName: 'Anycubic Kobra 4', layerHeightMm: 0.2 }
  const kx = { printerName: 'Anycubic Kobra X', layerHeightMm: 0.2 }

  it('folds one part sliced for several printers and materials', () => {
    const groups = groupSlicedFiles([
      sliced('Double Swatch_Anycubic Kobra 4_PETG_0.2mm_25m8s.gcode', {
        ...k4,
        material: 'PETG',
        durationMin: 25,
      }),
      sliced('Double Swatch_Anycubic Kobra 4_PLA_0.2mm_24m7s.gcode', {
        ...k4,
        material: 'PLA',
        durationMin: 24,
      }),
      sliced('Double Swatch_Anycubic Kobra X_PLA_0.2mm_23m11s.gcode', {
        ...kx,
        material: 'PLA',
        durationMin: 23,
      }),
      sliced('Double AMS Swatch_Anycubic Kobra X_PLA_0.2mm_23m41s.gcode', {
        ...kx,
        material: 'PLA',
        durationMin: 24,
      }),
    ])
    expect(groups.map((g) => [g.part, g.variants.map((v) => v.label)])).toEqual([
      ['Double Swatch', ['Kobra 4 · PETG · 25m', 'Kobra 4 · PLA · 24m', 'Kobra X · PLA · 23m']],
      ['Double AMS Swatch_Anycubic Kobra X_PLA_0.2mm_23m41s', ['']],
    ])
  })

  it('names variants the settings cannot tell apart by their files', () => {
    const [group] = groupSlicedFiles([
      sliced('Swatch_Anycubic Kobra X_PLA_0.2_12m3s.gcode', {
        ...kx,
        material: 'PLA',
        durationMin: 12,
      }),
      sliced('Swatch_Anycubic Kobra X_PLA_0.2mm_11m36s.gcode', {
        ...kx,
        material: 'PLA',
        durationMin: 12,
      }),
    ])
    expect(group!.variants.map((v) => v.label)).toEqual([
      'Swatch_Anycubic Kobra X_PLA_0.2_12m3s',
      'Swatch_Anycubic Kobra X_PLA_0.2mm_11m36s',
    ])
  })

  it('keeps files the worker has not read as rows of their own', () => {
    const groups = groupSlicedFiles([
      sliced('panel_PLA_1h.gcode', null),
      sliced('panel_PETG_1h.gcode', null),
    ])
    expect(groups).toHaveLength(2)
  })
})
