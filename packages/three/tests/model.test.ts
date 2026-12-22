import { afterEach, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture } from 'three'
import { loadModel, rotate, zoom } from '../src/index.js'
import { acquireModel } from '../src/resource.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('服务端显式加载引擎被拒绝。相机角度和缩放限幅保持选择', async () => {
  await expect(loadModel()).rejects.toThrow('浏览器')
  const state = { selected: true, pose: { yaw: 0, pitch: 0, zoom: 1 } }
  expect(zoom(rotate(state, Math.PI / 3, Math.PI), 12)).toEqual({
    selected: true,
    pose: { yaw: Math.PI / 3, pitch: Math.PI / 2 - 0.02, zoom: 1.7 },
  })
  expect(zoom(state, 0).pose.zoom).toBe(0.5)
  expect(state.pose.zoom).toBe(1)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixture() {
  class Bitmap {
    close = vi.fn()
  }
  vi.stubGlobal('ImageBitmap', Bitmap)
  const image = new Bitmap()
  const texture = new Texture(image as unknown as ImageBitmap)
  const geometry = new BoxGeometry()
  const material = new MeshStandardMaterial({ map: texture, normalMap: texture })
  const scene = new Group()
  scene.add(new Mesh(geometry, material), new Mesh(geometry, [material, material]))
  const releases = [
    vi.spyOn(geometry, 'dispose'),
    vi.spyOn(material, 'dispose'),
    vi.spyOn(texture, 'dispose'),
    image.close,
  ]
  const accept = vi.fn()
  const fail = vi.fn()
  const read = vi.fn<(signal: AbortSignal) => Promise<ArrayBuffer>>(async () => new ArrayBuffer(8))
  return { scene, releases, accept, fail, read }
}

it.each([true, false])('解析返回前卸载=%s，独占资源仅释放一次，过期结果不提交', async (early) => {
  const { scene, releases, accept, fail, read } = fixture()
  const pending = deferred<Group>()
  const parse = vi.fn(() => pending.promise)
  const stop = acquireModel(read, parse, accept, fail)
  await Promise.resolve()
  expect(parse).toHaveBeenCalledOnce()
  if (early) stop()
  pending.resolve(scene)
  await pending.promise
  if (!early) expect(accept).toHaveBeenCalledWith(scene)
  else expect(accept).not.toHaveBeenCalled()
  stop()
  stop()
  expect(read.mock.calls[0][0].aborted).toBe(true)
  for (const release of releases) expect(release).toHaveBeenCalledOnce()
  expect(fail).not.toHaveBeenCalled()
})

it.each(['read', 'parse'])(
  '后台定时器延迟时检查 %s 的实际期限，迟到模型只释放一次',
  async (phase) => {
    vi.useFakeTimers()
    const { scene, releases, accept, fail } = fixture()
    const expire = () => vi.setSystemTime(Date.now() + 12000)
    const read = vi.fn<(signal: AbortSignal) => Promise<ArrayBuffer>>(async () => {
      if (phase === 'read') expire()
      return new ArrayBuffer(8)
    })
    const parse = vi.fn(async () => {
      expire()
      return scene
    })
    const stop = acquireModel(read, parse, accept, fail)
    await Promise.resolve()
    await Promise.resolve()
    expect(accept).not.toHaveBeenCalled()
    expect(read.mock.calls[0][0].aborted).toBe(true)
    expect(fail).toHaveBeenCalledOnce()
    await vi.runAllTimersAsync()
    stop()
    expect(parse).toHaveBeenCalledTimes(phase === 'read' ? 0 : 1)
    for (const release of releases) expect(release).toHaveBeenCalledTimes(phase === 'read' ? 0 : 1)
    expect(fail).toHaveBeenCalledOnce()
  },
)

it.each(['timeout', 'cancel'])('读取 %s 后的返回不触发解析', async (reason) => {
  vi.useFakeTimers()
  const pending = deferred<ArrayBuffer>()
  const read = vi.fn<(signal: AbortSignal) => Promise<ArrayBuffer>>(() => pending.promise)
  const parse = vi.fn()
  const fail = vi.fn()
  const stop = acquireModel(read, parse, vi.fn(), fail)
  if (reason === 'cancel') stop()
  await vi.advanceTimersByTimeAsync(12001)
  pending.resolve(new ArrayBuffer(8))
  await vi.runAllTimersAsync()
  expect(read.mock.calls[0][0].aborted).toBe(true)
  expect(parse).not.toHaveBeenCalled()
  expect(fail).toHaveBeenCalledTimes(reason === 'timeout' ? 1 : 0)
  stop()
})
