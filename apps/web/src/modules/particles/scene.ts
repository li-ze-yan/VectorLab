import { Container, Mesh, MeshGeometry, Shader, UniformGroup, WebGLRenderer } from 'pixi.js'
// Pixi 的 CSP 兼容入口用预编译函数同步 uniforms，禁止动态生成代码。
import 'pixi.js/unsafe-eval'
import vertex from './particles.vert?raw'
import fragment from './particles.frag?raw'
import { capacities, drawingSize, type Viewport } from './budget'

// 每种形态复用固定的四边形和随机种子。只在形态进入、退出或配额改变时更新索引。
function createPool() {
  const count = capacities.reduce<number>((a, b) => a + b, 0)
  const positions = new Float32Array(count * 8)
  const uvs = new Float32Array(count * 8)
  const corners = [-1, -1, 1, -1, 1, 1, -1, 1]
  const indices = new Uint32Array(count * 6)
  let n = 0,
    seed = 31613098
  const groups = capacities.map((limit, mode) => {
    const start = n * 6
    for (let i = 0; i < limit; i++, n++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const random = mode + (seed / 4294967296) * 0.9999
      positions.set(corners, 8 * n)
      for (let j = 8 * n; j < 8 * n + 8; j += 2) {
        uvs[j] = i
        uvs[j + 1] = random
      }
      const o = n * 4
      indices.set([o, o + 1, o + 2, o, o + 2, o + 3], 6 * n)
    }
    return indices.subarray(start, n * 6)
  })
  const selected = new Uint32Array(indices.length)
  const geometry = new MeshGeometry({
    positions,
    uvs,
    indices: selected,
    shrinkBuffersToFit: false,
  })
  geometry.batchMode = 'no-batch'
  let active = 0
  function select(counts: number[], weights: Float32Array) {
    // 当权重低于 4% 时，最亮粒子也达不到着色器的 0.018 透明度阈值。
    let key = 0
    for (let i = 0; i < groups.length; i++) if (weights[i] > 0.04) key |= 1 << i
    if (active === key) return
    active = key
    let length = 0
    for (let i = 0; i < groups.length; i++) {
      if (!(key & (1 << i))) continue
      const size = counts[i] * 6
      selected.set(groups[i].subarray(0, size), length)
      length += size
    }
    geometry.indices = selected.subarray(0, length)
  }
  return {
    geometry,
    select,
    invalidate: () => {
      active = 0
    },
  }
}

const scalar = () => ({ value: 0, type: 'f32' as const })
const vector = (n: 2 | 3 | 4) => ({ value: new Float32Array(n), type: `vec${n}<f32>` as const })

function prepare(renderer: WebGLRenderer) {
  const fields = new UniformGroup({
    uSize: vector(2),
    uMetric: vector(2),
    uGrid: vector(2),
    uPixel: scalar(),
    uPhase: scalar(),
    uDay: scalar(),
    uDown: scalar(),
    uScroll: scalar(),
    uLayout: vector(4),
    uForm: vector(3),
    uTouch: vector(4),
    uSlip: vector(2),
    uPulse: vector(4),
    uEcho: vector(4),
  })
  const shader = Shader.from({ gl: { vertex, fragment }, resources: { fields } })
  const pool = createPool()
  const scene = new Container()
  scene.addChild(new Mesh({ geometry: pool.geometry, shader }))
  const uniforms = fields.uniforms
  let counts: number[]
  function resize(view: Viewport, tier: number) {
    const size = drawingSize(view, tier)
    const { width, height } = view
    const short = Math.min(width, height)
    renderer.resize(size.pixelsX, size.pixelsY)
    uniforms.uSize.set([width, height])
    uniforms.uMetric.set([width / short, height / short])
    uniforms.uPixel = size.pixelsX / width
    uniforms.uGrid.set([size.columns, size.rows])
    counts = size.counts
    pool.invalidate()
  }
  function draw() {
    pool.select(counts, uniforms.uForm)
    renderer.render({ container: scene, clear: true })
  }
  function destroy() {
    scene.destroy({ children: true })
    shader.destroy(true)
    pool.geometry.destroy(true)
  }
  return { uniforms, resize, draw, destroy }
}

function disposeRenderer(renderer: WebGLRenderer) {
  // Pixi 8.24.0 即使关闭背缓冲也创建此着色器。GlBackBufferSystem.destroy
  // 仅释放纹理，遗漏的 BindGroup 会为每次挂载在 Texture.WHITE 上累积监听。
  // 只清理本渲染器所持的着色器，不清空其他实例的共享资源。升级 Pixi 时复核。
  const shader: unknown =
    renderer.backBuffer && Reflect.get(renderer.backBuffer, '_bigTriangleShader')
  if (shader instanceof Shader) shader.destroy(true)
  renderer.destroy({ removeView: true })
}

export async function createScene(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', {
    alpha: true,
    stencil: true,
    antialias: false,
    powerPreference: 'low-power',
  })
  if (!context) throw new Error('缺少 WebGL 2')
  const renderer = new WebGLRenderer()
  try {
    await renderer.init({
      canvas,
      context,
      width: 2,
      height: 2,
      resolution: 1,
      autoDensity: false,
      antialias: false,
      backgroundAlpha: 0,
      skipExtensionImports: true,
      gcActive: false,
    })
    // 资源随唯一场景同步释放，不需要 Pixi 的定期回收和独立系统 ticker。
    renderer.scheduler.destroy()
    const scene = prepare(renderer)
    return {
      ...scene,
      destroy() {
        scene.destroy()
        disposeRenderer(renderer)
      },
    }
  } catch (error) {
    try {
      disposeRenderer(renderer)
    } finally {
      if (!context.isContextLost()) context.getExtension('WEBGL_lose_context')?.loseContext()
    }
    throw error
  }
}
