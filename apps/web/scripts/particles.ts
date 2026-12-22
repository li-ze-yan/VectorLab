import { createHash } from 'node:crypto'

type Chunk = {
  fileName: string
  isEntry: boolean
  isDynamicEntry: boolean
  modules: object
  imports: string[]
  dynamicImports: string[]
  code: string
}

const library = /\/node_modules\/(?:pixi\.js|@pixi\/[^/]+)\//
const engine = /\/src\/modules\/particles\/particle-engine\.ts$/
const owner = /\/src\/modules\/particles\/index\.ts$/
const contains = (chunk: Chunk, pattern: RegExp) =>
  [...Object.keys(chunk.modules), ...chunk.imports, ...chunk.dynamicImports].some((name) =>
    pattern.test(name.replaceAll('\\', '/')),
  )

// 只放行从文档宿主动态可达的 Pixi 分包。检查模块身份，不能靠改文件名绕过。
export function particleManifest(chunks: Chunk[], client: boolean) {
  const roots = chunks.filter((chunk) => contains(chunk, engine))
  const pixi = chunks.filter(
    (chunk) =>
      contains(chunk, library) ||
      [...chunk.imports, ...chunk.dynamicImports].some((name) => /^pixi\.js(?:\/|$)/.test(name)),
  )
  if (!client) {
    if (roots.length || pixi.length) throw new Error('SSR 不得加载粒子引擎')
    return
  }
  const [root] = roots
  if (roots.length !== 1 || !root.isDynamicEntry || root.isEntry || !pixi.length)
    throw new Error('文档粒子必须生成独立的按需入口')
  const entry = root.fileName
  const parents = chunks.filter((chunk) => chunk.dynamicImports.includes(entry))
  if (
    parents.length !== 1 ||
    !contains(parents[0], owner) ||
    chunks.some((c) => !pixi.includes(c) && c.imports.includes(entry))
  )
    throw new Error('粒子入口只能由文档宿主动态加载')
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const allowed = new Set([entry])
  for (const name of allowed) {
    const chunk = byName.get(name)
    if (!chunk) continue
    for (const dependency of [...chunk.imports, ...chunk.dynamicImports]) allowed.add(dependency)
  }
  const runtime = new Set([...pixi, root])
  for (const chunk of runtime) {
    if (
      !allowed.has(chunk.fileName) ||
      chunk.isEntry ||
      contains(chunk, /\/(?:node_modules\/(?:three|konva|@react-three)|src\/graphics)\//) ||
      (chunk !== root &&
        chunks.some(
          (parent) =>
            !runtime.has(parent) &&
            [...parent.imports, ...parent.dynamicImports].includes(chunk.fileName),
        ))
    )
      throw new Error('粒子运行时与非文档入口或验证依赖混用')
  }
  const files = Object.fromEntries(
    [...runtime].map((chunk) => [
      chunk.fileName,
      createHash('sha256').update(chunk.code).digest('hex'),
    ]),
  )
  return { entry, files }
}
