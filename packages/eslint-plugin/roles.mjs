// Later groups override broader roles, in both flat config and the graph check.
import { posix, relative } from 'node:path'

const source = '*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'
const modules = 'apps/web/src/modules/**'
export const roles = {
  package: [`packages/*/**/${source}`],
  web: [`apps/web/src/**/${source}`],
  api: [`apps/api/src/**/${source}`],
  'web-entry': [
    'apps/web/src/router.tsx',
    'apps/web/src/app-context.ts',
    'apps/web/src/query-debug.tsx',
    'apps/web/src/server.ts',
    `apps/web/src/routes/**/${source}`,
  ],
  query: [`${modules}/query.ts`, `${modules}/queries.ts`, `${modules}/queries/**/${source}`],
  mutation: [`${modules}/mutations.ts`, `${modules}/mutations/**/${source}`],
  state: [
    `${modules}/store.ts`,
    `${modules}/state/**/${source}`,
    'apps/web/src/modules/grid/debug.ts',
  ],
  persistence: [`${modules}/persistence.ts`, `${modules}/persistence/**/${source}`],
  endpoint: [`${modules}/api.ts`, `${modules}/api/**/${source}`],
  transport: ['apps/web/src/transport.server.ts', 'apps/web/src/transport.ts'],
  'graphics-2d': ['apps/web/src/graphics/CanvasView.tsx'],
  'graphics-3d': ['apps/web/src/graphics/ModelView.tsx'],
  'api-entry': ['apps/api/src/app.ts', 'apps/api/src/main.ts'],
  'api-config': ['apps/api/src/config.ts'],
  database: ['apps/api/src/database.ts'],
  tool: [
    source,
    '.cz-config.cjs',
    '.changeset/changelog.cjs',
    `tooling/**/${source}`,
    `apps/*/scripts/**/${source}`,
    `apps/*/${source}`,
    'packages/*/*.config.*',
  ],
  test: [
    `e2e/**/${source}`,
    `apps/*/{test,tests}/**/${source}`,
    `packages/*/{test,tests}/**/${source}`,
    'packages/eslint-plugin/*.test.mjs',
  ],
}

export function workspacePath(file, cwd = process.cwd()) {
  return posix.normalize(
    (posix.isAbsolute(file) ? relative(cwd, file) : file).replaceAll('\\', '/'),
  )
}

export function roleFor(file, cwd) {
  const path = workspacePath(file, cwd)
  return Object.keys(roles).findLast((role) =>
    roles[role].some((pattern) => posix.matchesGlob(path, pattern)),
  )
}
