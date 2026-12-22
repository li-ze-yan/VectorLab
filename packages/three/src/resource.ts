import { Mesh, Texture, type BufferGeometry, type Group, type Material } from 'three'
import type { ModelProps } from './index.js'

// 同一 GLB 内可复用几何、材质、纹理和位图。该模型由本次加载独占。
function releaseModel(model: Group) {
  const geometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  const images = new Set<ImageBitmap>()
  model.traverse((item) => {
    if (!(item instanceof Mesh)) return
    geometries.add(item.geometry)
    for (const material of Array.isArray(item.material) ? item.material : [item.material]) {
      materials.add(material)
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value)
    }
    material.dispose()
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap)
      images.add(texture.image)
    texture.dispose()
  }
  for (const image of images) image.close()
}

export function acquireModel(
  read: ModelProps['read'],
  parse: (bytes: ArrayBuffer) => Promise<Group>,
  accept: (model: Group) => void,
  fail: () => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  let content: Group | undefined
  const deadline = Date.now() + 12_000
  function expire() {
    if (signal.aborted) return
    controller.abort()
    fail()
  }
  const timeout = setTimeout(expire, 12_000)

  // 浏览器可延后后台定时器，解析本身也可能占用主线程。
  function expired() {
    if (Date.now() >= deadline) expire()
    return signal.aborted
  }

  async function load() {
    const bytes = await read(signal)
    if (expired()) return
    const scene = await parse(bytes)
    if (expired()) {
      releaseModel(scene)
      return
    }
    content = scene
    accept(scene)
  }
  void load()
    .catch(() => {
      if (!signal.aborted) fail()
    })
    .finally(() => clearTimeout(timeout))
  return () => {
    clearTimeout(timeout)
    controller.abort()
    if (content) releaseModel(content)
    content = undefined
  }
}
