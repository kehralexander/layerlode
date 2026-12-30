// @covers UPLOAD-001
// @contract core/model-folder
import { describe, expect, it } from 'vitest'
import { folderNameFor, modelFolderName, planUpload, uploadTarget } from './upload-plan'

/** Where each path would land, as the upload page would send it. */
function targets(paths: string[], options?: Parameters<typeof planUpload>[1]) {
  return planUpload(paths, options)
    .models.flatMap((model) => model.files.map((file) => uploadTarget(model, file.target)))
    .sort()
}

describe('planUpload', () => {
  it('gives a single file a folder of its own', () => {
    expect(targets(['benchy.stl'])).toEqual(['benchy/benchy.stl'])
  })

  it('keeps a project and its G-code together whatever they are called', () => {
    expect(targets(['plate_1.gcode', 'Benchy.3mf', 'photo.jpg'])).toEqual([
      'Benchy/Benchy.3mf',
      'Benchy/photo.jpg',
      'Benchy/plate_1.gcode',
    ])
  })

  it('names the one model as asked', () => {
    expect(targets(['a.stl', 'b.stl'], { name: 'Red/Dragon ' })).toEqual([
      'Red Dragon/a.stl',
      'Red Dragon/b.stl',
    ])
  })

  it('splits into one model per 3D file, with other files beside their namesake', () => {
    const paths = ['cube.stl', 'cube_v2.stl', 'cube_v2_PLA_1h.gcode', 'cube.png', 'other.gcode']
    expect(planUpload(paths).separateCount).toBe(3)
    expect(targets(paths, { loose: 'separate' })).toEqual([
      'cube/cube.png',
      'cube/cube.stl',
      'cube_v2/cube_v2.stl',
      'cube_v2/cube_v2_PLA_1h.gcode',
      'other/other.gcode',
    ])
  })

  it('does not take a longer word for a namesake', () => {
    expect(targets(['cube.stl', 'cubes.gcode'], { loose: 'separate' })).toEqual([
      'cube/cube.stl',
      'cubes/cubes.gcode',
    ])
  })

  it('makes G-code on its own a model, and says that is all there is', () => {
    const plan = planUpload(['benchy_0.2mm_PLA.gcode'])
    expect(plan.models).toMatchObject([{ folder: 'benchy_0.2mm_PLA', slicedOnly: true }])
  })

  it('reports what no model would hold instead of sending it', () => {
    expect(planUpload(['photo.jpg', 'setup.exe', '.hidden.stl'])).toMatchObject({
      models: [],
      unplaced: [0],
      unsupported: [1, 2],
    })
  })

  it('keeps the structure of a dropped folder, unless the root would absorb it', () => {
    expect(targets(['Dragon/stl/body.stl', 'STL/a.stl'])).toEqual([
      'Dragon/stl/body.stl',
      'STL model/a.stl',
    ])
  })

  it('leaves a ZIP for the worker to unpack', () => {
    expect(targets(['Pack.zip'])).toEqual(['Pack.zip'])
  })

  it('never sends two files to one path', () => {
    expect(targets(['Dragon/a.stl', 'Dragon.stl', 'dragon.STL'])).toEqual([
      'Dragon (1)/Dragon.stl',
      'Dragon (1)/dragon (1).stl',
      'Dragon/a.stl',
    ])
  })
})

describe('folder names', () => {
  it('drops both extensions of a sliced 3MF', () => {
    expect(folderNameFor('plate.gcode.3mf')).toBe('plate')
  })

  it('makes any typed name one the scan reads as a model', () => {
    expect(modelFolderName('../../etc')).toBe('etc')
    expect(modelFolderName('.hidden')).toBe('hidden')
    expect(modelFolderName('parts')).toBe('parts model')
    expect(modelFolderName(' / ')).toBe('model model')
    expect(new TextEncoder().encode(modelFolderName('龍'.repeat(200))).length).toBeLessThan(250)
  })
})
