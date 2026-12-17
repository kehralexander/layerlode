/**
 * Just enough solid modelling to give the screenshot library recognisable
 * shapes: boxes, lathed profiles, tori and spheres, unioned by simply
 * concatenating their triangles. Overlapping closed shells are not a valid
 * manifold, but the renderer and the parsers only need triangles.
 */

export type Vec3 = [number, number, number]
export type Tri = [Vec3, Vec3, Vec3]
export type Mesh = Tri[]

export function box(x: number, y: number, z: number, w: number, d: number, h: number): Mesh {
  const p = (i: number, j: number, k: number): Vec3 => [x + i * w, y + j * d, z + k * h]
  const quads: Vec3[][] = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], // bottom
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], // top
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], // front
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], // back
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], // left
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)], // right
  ]
  return quads.flatMap(([a, b, c, d]) => [
    [a!, b!, c!],
    [a!, c!, d!],
  ])
}

/** A solid of revolution around Z. Profile points are [radius, z], bottom to top. */
export function lathe(
  profile: [number, number][],
  segments = 48,
  centre: [number, number] = [0, 0],
): Mesh {
  const ring = (r: number, z: number, i: number): Vec3 => {
    const a = (i / segments) * Math.PI * 2
    return [centre[0] + r * Math.cos(a), centre[1] + r * Math.sin(a), z]
  }
  const mesh: Mesh = []
  const first = profile[0]!
  const last = profile[profile.length - 1]!
  for (let i = 0; i < segments; i++) {
    for (let s = 0; s < profile.length - 1; s++) {
      const [r0, z0] = profile[s]!
      const [r1, z1] = profile[s + 1]!
      const a = ring(r0, z0, i)
      const b = ring(r0, z0, i + 1)
      const c = ring(r1, z1, i + 1)
      const d = ring(r1, z1, i)
      mesh.push([a, b, c], [a, c, d])
    }
    mesh.push([
      [centre[0], centre[1], first[1]],
      ring(first[0], first[1], i + 1),
      ring(first[0], first[1], i),
    ])
    mesh.push([
      [centre[0], centre[1], last[1]],
      ring(last[0], last[1], i),
      ring(last[0], last[1], i + 1),
    ])
  }
  return mesh
}

export function cylinder(cx: number, cy: number, z: number, r: number, h: number, segments = 48) {
  return lathe(
    [
      [r, z],
      [r, z + h],
    ],
    segments,
    [cx, cy],
  )
}

export function sphere(c: Vec3, r: number, segments = 32): Mesh {
  const profile: [number, number][] = []
  for (let i = 0; i <= segments / 2; i++) {
    const a = -Math.PI / 2 + (i / (segments / 2)) * Math.PI
    profile.push([Math.max(r * Math.cos(a), 1e-3), r * Math.sin(a)])
  }
  return translate(lathe(profile, segments, [c[0], c[1]]), [0, 0, c[2]])
}

export function torus(c: Vec3, major: number, minor: number, segments = 64, sides = 24): Mesh {
  const at = (i: number, j: number): Vec3 => {
    const u = (i / segments) * Math.PI * 2
    const v = (j / sides) * Math.PI * 2
    const r = major + minor * Math.cos(v)
    return [c[0] + r * Math.cos(u), c[1] + r * Math.sin(u), c[2] + minor * Math.sin(v)]
  }
  const mesh: Mesh = []
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < sides; j++) {
      const a = at(i, j)
      const b = at(i + 1, j)
      const cc = at(i + 1, j + 1)
      const d = at(i, j + 1)
      mesh.push([a, b, cc], [a, cc, d])
    }
  }
  return mesh
}

/** An open-topped tray: a floor and four walls. */
export function tray(x: number, y: number, w: number, d: number, h: number, wall: number): Mesh {
  return [
    ...box(x, y, 0, w, d, wall),
    ...box(x, y, 0, w, wall, h),
    ...box(x, y + d - wall, 0, w, wall, h),
    ...box(x, y, 0, wall, d, h),
    ...box(x + w - wall, y, 0, wall, d, h),
  ]
}

export function translate(mesh: Mesh, [dx, dy, dz]: Vec3): Mesh {
  return mesh.map((t) => t.map(([x, y, z]) => [x + dx, y + dy, z + dz]) as Tri)
}

/** Rotates around the X axis through the origin, in degrees. */
export function rotateX(mesh: Mesh, degrees: number): Mesh {
  const a = (degrees * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return mesh.map((t) => t.map(([x, y, z]) => [x, y * c - z * s, y * s + z * c]) as Tri)
}

/** Rotates around the Y axis through the origin, in degrees. */
export function rotateY(mesh: Mesh, degrees: number): Mesh {
  const a = (degrees * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  return mesh.map((t) => t.map(([x, y, z]) => [x * c + z * s, y, -x * s + z * c]) as Tri)
}

export function scale(mesh: Mesh, [sx, sy, sz]: Vec3): Mesh {
  return mesh.map((t) => t.map(([x, y, z]) => [x * sx, y * sy, z * sz]) as Tri)
}

/** Moves the mesh so its lowest point sits on z = 0. */
export function onBed(mesh: Mesh): Mesh {
  let min = Infinity
  for (const t of mesh) for (const v of t) min = Math.min(min, v[2])
  return translate(mesh, [0, 0, -min])
}

export function binaryStl(mesh: Mesh, name = 'layerlode screenshot model'): Buffer {
  const buffer = Buffer.alloc(84 + mesh.length * 50)
  buffer.write(name.slice(0, 80), 0, 'ascii')
  buffer.writeUInt32LE(mesh.length, 80)
  let o = 84
  for (const [a, b, c] of mesh) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [
      u[1]! * v[2]! - u[2]! * v[1]!,
      u[2]! * v[0]! - u[0]! * v[2]!,
      u[0]! * v[1]! - u[1]! * v[0]!,
    ]
    const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1
    for (const value of [...n.map((x) => x / len), ...a, ...b, ...c]) {
      buffer.writeFloatLE(value, o)
      o += 4
    }
    o += 2
  }
  return buffer
}

/** A convex polygon in the XY plane, extruded upwards by `h`. */
export function prism(points: [number, number][], h: number): Mesh {
  const mesh: Mesh = []
  const n = points.length
  const at = (i: number, z: number): Vec3 => [points[i % n]![0], points[i % n]![1], z]
  for (let i = 1; i < n - 1; i++) {
    mesh.push([at(0, 0), at(i + 1, 0), at(i, 0)], [at(0, h), at(i, h), at(i + 1, h)])
  }
  for (let i = 0; i < n; i++) {
    mesh.push([at(i, 0), at(i + 1, 0), at(i + 1, h)], [at(i, 0), at(i + 1, h), at(i, h)])
  }
  return mesh
}
