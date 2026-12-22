// The built-in prism is generated from our 2D ribbon outline, in model units.
import { writeFileSync } from 'node:fs'
const faces = [
  [
    [-121, 78],
    [-54, 78],
    [34, -78],
    [-33, -78],
  ],
  [
    [-33, -78],
    [55, 78],
    [121, 78],
    [33, -78],
  ],
  [
    [-30, 78],
    [31, 78],
    [0, 25],
  ],
]
const vertices = []
function triangle(a, b, c) {
  vertices.push(...a, ...b, ...c)
}
for (const [i, face] of faces.entries()) {
  const plane = (z) => face.map(([x, y]) => [x / 100, y / 100, z + i * 0.06])
  const front = plane(0.22),
    back = plane(-0.22)
  for (let p = 2; p < face.length; p++) {
    triangle(front[0], front[p], front[p - 1])
    triangle(back[0], back[p - 1], back[p])
  }
  for (let p = 0; p < face.length; p++) {
    const q = (p + 1) % face.length
    triangle(front[p], front[q], back[q])
    triangle(front[p], back[q], back[p])
  }
}
const bin = Buffer.alloc(vertices.length * 4)
vertices.forEach((value, i) => bin.writeFloatLE(value, i * 4))
const model = {
  asset: { version: '2.0', generator: 'Vector Lab' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  materials: [
    {
      pbrMetallicRoughness: {
        baseColorFactor: [0.031, 0.105, 0.78, 1],
        metallicFactor: 0.14,
        roughnessFactor: 0.52,
      },
    },
  ],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      type: 'VEC3',
      count: vertices.length / 3,
      min: [-1.21, -0.78, -0.22],
      max: [1.21, 0.78, 0.34],
    },
  ],
  bufferViews: [{ buffer: 0, byteLength: bin.length, target: 34962 }],
  buffers: [{ byteLength: bin.length }],
}
const raw = JSON.stringify(model)
const json = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4))
const header = Buffer.alloc(20)
header.write('glTF')
header.writeUInt32LE(2, 4)
header.writeUInt32LE(28 + json.length + bin.length, 8)
header.writeUInt32LE(json.length, 12)
header.write('JSON', 16)
const body = Buffer.alloc(8)
body.writeUInt32LE(bin.length)
body.write('BIN', 4)
writeFileSync(
  new URL('../src/graphics/ribbon.glb', import.meta.url),
  Buffer.concat([header, json, body, bin]),
)
