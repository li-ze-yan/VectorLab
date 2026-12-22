import { createHash } from 'node:crypto'
import { existsSync, globSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readWorkspace, validateEntry, workspaceGraph } from './workspace.mjs'

const applications = ['api', 'web']
function hasArtifact(entry) {
  if (typeof entry === 'string') return entry.startsWith('./dist/')
  return Object.values(entry ?? {}).some(hasArtifact)
}
function libraries(graph) {
  return graph.order.filter((key) => {
    const { dir, pkg } = graph.units.get(key)
    return dir.startsWith('packages/') && pkg.scripts?.build && hasArtifact(pkg.exports)
  })
}

function targets(graph, changed) {
  const dirty = new Set(changed)
  for (const key of graph.order) {
    if (graph.edges[key].some((dep) => dirty.has(dep))) dirty.add(key)
  }
  return {
    packages: libraries(graph).filter((key) => dirty.has(key)),
    apps: applications.filter((key) => dirty.has(key)),
  }
}

// Poll only inputs. Hash both names and bytes so replacements, deletes and
// changes made during a build are visible even on coalescing filesystems.
function fingerprint(patterns) {
  const hash = createHash('sha256')
  for (const file of globSync(patterns).sort()) {
    const stat = lstatSync(file)
    if (stat.isDirectory()) continue
    if (!stat.isFile()) throw new Error('不支持重定向的构建输入')
    hash.update(file).update('\0').update(readFileSync(file)).update('\0')
  }
  return hash.digest('hex')
}
function snapshot(graph, failedApps) {
  const inputs = new Map([
    [
      'metadata',
      fingerprint([
        'package.json',
        'packages/*/package.json',
        'apps/*/package.json',
        'pnpm-workspace.yaml',
        'pnpm-lock.yaml',
      ]),
    ],
  ])
  for (const key of [...libraries(graph), ...failedApps]) {
    const { dir } = graph.units.get(key)
    inputs.set(
      key,
      fingerprint(
        [
          'src/**/*',
          'tsconfig*.json',
          '*.config.*',
          ...(failedApps.has(key) ? ['test/**/*', 'tests/**/*'] : []),
        ].map((pattern) => join(dir, pattern)),
      ),
    )
  }
  const config = graph.units.get('typescript-config')
  if (config) inputs.set(config.key, fingerprint([join(config.dir, '*.json')]))
  return inputs
}
function discard(graph, keys) {
  for (const key of keys) {
    const { dir } = graph.units.get(key)
    const output = join(dir, 'dist')
    if (existsSync(output)) rmSync(output, { recursive: true, force: true })
  }
}

export function watchWorkspace({
  load = () => workspaceGraph(readWorkspace()),
  pause,
  run,
  resume,
  onFailure = (key) =>
    console.error('工作区增量检查失败：', key, '。受影响的开发服务已暂停，修复文件后自动重试。'),
  interval = 450,
}) {
  let graph = load()
  const pending = new Set()
  const paused = new Set()
  let previous = snapshot(graph, paused)
  let stopped = false
  let running
  async function refresh() {
    let stage = '工作区输入'
    let packages = []
    function readInputs() {
      stage = '工作区输入'
      return snapshot(graph, paused)
    }
    try {
      const next = readInputs()
      const changed = [...next.keys()].filter((key) => previous.get(key) !== next.get(key))
      if (!changed.length) return
      previous = next
      for (const key of changed) pending.add(key)
      if (pending.has('metadata')) {
        stage = '依赖图'
        const updated = load()
        for (const unit of updated.units.values()) validateEntry(unit)
        for (const key of libraries(updated)) pending.add(key)
        // 删除一条依赖后，旧消费者可能已不在新图的反向依赖中。
        for (const key of applications) pending.add(key)
        graph = updated
      }
      const affected = targets(graph, pending)
      packages = affected.packages
      for (const app of affected.apps) paused.add(app)
      if (paused.size) await pause([...paused])
      if (stopped) return
      const before = readInputs()
      for (const [key, hash] of before) if (!previous.has(key)) previous.set(key, hash)
      // No dependent process can observe a partially emitted build. Cleaning
      // first also removes files left behind by tsc after a source deletion.
      discard(graph, packages)
      for (const key of packages) {
        stage = key
        const unit = graph.units.get(key)
        await run(unit, 'build')
        if (stopped) return
        validateEntry(unit, true)
      }
      for (const key of paused) {
        stage = key
        await run(graph.units.get(key), 'typecheck')
        if (stopped) return
      }
      // Don't restart for a superseded build. The next pass will include all
      // the dependents of the edits that arrived while this pass was active.
      const after = readInputs()
      if ([...after].some(([key, hash]) => previous.has(key) && previous.get(key) !== hash)) return
      for (const key of paused) resume(key)
      paused.clear()
      pending.clear()
      previous = after
    } catch {
      if (stopped) return
      // 读取失败时没有可靠的比较依据。只报告首次失败，下次可读时重验完整输入，
      // 即使修复只是删掉非法链接，剩余内容也可能与上次成功快照完全相同。
      if (stage === '工作区输入') {
        if (!previous.size) return
        previous.clear()
      }
      if (stage === '依赖图' || stage === '工作区输入') {
        for (const key of applications) paused.add(key)
        await pause([...paused])
        pending.add('metadata')
      }
      discard(graph, packages)
      onFailure(stage)
    }
  }
  function check() {
    if (stopped) return
    if (!running)
      running = refresh()
        .catch(() => {
          if (!stopped) onFailure('清理工作区')
        })
        .finally(() => {
          running = undefined
        })
    return running
  }
  const timer = setInterval(() => void check(), interval)
  return {
    check,
    close() {
      stopped = true
      clearInterval(timer)
      return running
    },
  }
}
