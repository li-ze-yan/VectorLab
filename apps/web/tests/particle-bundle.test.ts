import { expect, it } from 'vitest'
import { particleManifest } from '../scripts/particles'

const app = {
  fileName: 'app.js',
  isEntry: true,
  isDynamicEntry: false,
  code: 'app',
  modules: { '/src/modules/particles/index.ts': {} },
  imports: [] as string[],
  dynamicImports: ['engine.js'],
}
const engine = {
  fileName: 'engine.js',
  isEntry: false,
  isDynamicEntry: true,
  code: 'runtime',
  modules: {
    '/src/modules/particles/particle-engine.ts': {},
    '/node_modules/pixi.js/index.mjs': {},
  },
  imports: [],
  dynamicImports: [],
}

it('只允许粒子宿主动态进入，服务端没有引擎', () => {
  expect(particleManifest([app, engine], true)).toEqual({
    entry: 'engine.js',
    files: { 'engine.js': expect.stringMatching(/^[0-9a-f]{64}$/) },
  })
  expect(particleManifest([{ ...app, dynamicImports: [] }], false)).toBeUndefined()
  expect(() => particleManifest([app, engine], false)).toThrow('SSR')
})
it('预加载、其他入口复用和验证场景混入均拒绝', () => {
  expect(() => particleManifest([{ ...app, imports: ['engine.js'] }, engine], true)).toThrow(
    '动态加载',
  )
  expect(() =>
    particleManifest([{ ...app, modules: { '/src/pages.tsx': {} } }, engine], true),
  ).toThrow('动态加载')
  expect(() =>
    particleManifest(
      [app, { ...engine, modules: { ...engine.modules, '/node_modules/three/index.js': {} } }],
      true,
    ),
  ).toThrow('验证依赖')
  const shared = {
    ...engine,
    fileName: 'shared.js',
    modules: { '/node_modules/pixi.js/shared.js': {} },
  }
  expect(() =>
    particleManifest(
      [{ ...app, imports: ['shared.js'] }, { ...engine, imports: ['shared.js'] }, shared],
      true,
    ),
  ).toThrow('非文档入口')
})
