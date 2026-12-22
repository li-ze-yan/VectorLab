import js from '@eslint/js'
import layered, { checkLayeredExports, isLoader, roleFor, roles } from '@vector-lab/eslint-plugin'
import exceptions from './exceptions.mjs'
import ts from 'typescript-eslint'
import imports from 'eslint-plugin-import-x'
import boundaries from 'eslint-plugin-boundaries'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import unused from 'eslint-plugin-unused-imports'
import hooks from 'eslint-plugin-react-hooks'
import a11y from 'eslint-plugin-jsx-a11y'
import tailwind from 'eslint-plugin-better-tailwindcss'
import query from '@tanstack/eslint-plugin-query'
import router from '@tanstack/eslint-plugin-router'

export { checkLayeredExports, isLoader, roleFor, roles, exceptions }

const files = ['**/*.{ts,tsx,mts,cts}']
const scripts = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'
const ui = ['apps/web/src/' + scripts, 'packages/ui/src/' + scripts]
const forbid = (...groups) => [
  'error',
  {
    patterns: [
      { group: ['@vector-lab/*/*', ...groups], message: '只允许按依赖方向使用包的公开入口。' },
    ],
  },
]
const policy = (from, types) => ({
  from: { element: { type: from } },
  disallow: { to: { element: { types } } },
})
const elements = {
  web: 'apps/web',
  api: 'apps/api',
  ui: 'packages/ui',
  client: 'packages/api-client',
}
export default [
  {
    ignores: [
      '**/.*/**',
      '!.changeset/',
      '!.changeset/changelog.cjs',
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'reports/**',
      'test-results/**',
      'playwright-report/**',
      'apps/api/src/generated/prisma/**',
      'apps/web/src/routeTree.gen.ts',
      'packages/api-client/src/generated/**',
      '**/*.min.js',
    ],
  },
  { ...js.configs.recommended, rules: { ...js.configs.recommended.rules, 'no-undef': 'off' } },
  ...ts.configs.recommended.map((config) => ({ ...config, files })),
  {
    files: ['**/*.jsx'],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  {
    files: [scripts],
    linterOptions: { noInlineConfig: true },
    plugins: { 'unused-imports': unused, 'import-x': imports, boundaries, layered },
    settings: {
      'import-x/resolver-next': [
        createTypeScriptImportResolver({
          project: ['apps/*/tsconfig.json', 'packages/*/tsconfig.json'],
          noWarnOnMultipleProjects: true,
        }),
      ],
      'import/resolver': { node: { extensions: ['.js', '.mjs', '.ts', '.tsx'] } },
      'boundaries/elements': Object.entries(elements).map(([type, pattern]) => ({ type, pattern })),
    },
    rules: {
      'layered/layered-access': ['error', { exceptions }],
      'unused-imports/no-unused-imports': 'error',
      'import-x/no-unresolved': ['error', { commonjs: true, ignore: ['[?]', '^virtual:'] }],
      'import-x/no-duplicates': 'error',
      'import-x/no-cycle': 'error',
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          policies: [
            policy('api', ['web', 'ui', 'client']),
            policy('web', ['api']),
            policy('ui', ['api', 'client', 'web']),
            policy('client', ['api', 'ui', 'web']),
          ],
        },
      ],
    },
  },
  {
    // 服务入口在 pnpm generate 后接受检查。成品由生产和专用构建分别生成并实际启动验证。
    files: ['apps/web/serve.mjs'],
    rules: {
      'import-x/no-unresolved': [
        'error',
        { ignore: ['^\\./(?:dist|\\.tanstack/lab-dist)/server/server\\.js$'] },
      ],
    },
  },
  {
    files: ['apps/api/src/' + scripts, 'packages/api-client/src/' + scripts],
    rules: {
      'no-restricted-imports': forbid(
        '@vector-lab/web',
        '@vector-lab/ui',
        'react',
        'react-dom',
        'react/*',
        'motion',
        'motion/*',
      ),
    },
  },
  {
    files: ui,
    plugins: {
      'react-hooks': hooks,
      'jsx-a11y': a11y,
      'better-tailwindcss': tailwind,
      '@tanstack/query': query,
      '@tanstack/router': router,
    },
    settings: {
      'better-tailwindcss': {
        entryPoint: 'apps/web/src/styles.css',
        callees: ['cn', 'clsx', 'twMerge'],
      },
    },
    rules: {
      ...a11y.flatConfigs.recommended.rules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      '@tanstack/query/stable-query-client': 'error',
      '@tanstack/query/exhaustive-deps': 'error',
      '@tanstack/query/no-unstable-deps': 'error',
      '@tanstack/query/no-void-query-fn': 'error',
      '@tanstack/router/create-route-property-order': 'error',
      '@tanstack/router/route-param-names': 'error',
      'better-tailwindcss/no-concatenated-classes': 'error',
      'better-tailwindcss/no-conflicting-classes': 'error',
      'better-tailwindcss/no-unknown-classes': 'error',
      'better-tailwindcss/no-restricted-classes': [
        'error',
        {
          restrict: [
            '(?:^|:)!?(?:animate|transition|duration|ease|delay)(?:-|$)',
            '(?:^|:)\\[(?:animation|transition)',
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'JSXOpeningElement[name.type="JSXIdentifier"] > JSXAttribute[name.name="style"]',
          message: '界面样式使用 Tailwind，动态属性由 Motion 驱动。',
        },
        { selector: 'JSXOpeningElement[name.name="style"]', message: '组件不能内嵌样式表。' },
      ],
      'no-restricted-imports': forbid(
        '@prisma/*',
        '@nestjs/*',
        '@vector-lab/api',
        'pg',
        'gsap',
        'framer-motion',
        'styled-components',
        '@emotion/*',
        '**/*.css',
        '**/*.css?*',
        '!../styles.css?url',
        '!@vector-lab/query/debug',
        '!@vector-lab/motion/presets',
        '!@vector-lab/motion/react',
        '!@vector-lab/store/debug',
        '**/*.scss',
        '**/*.less',
        '**/*.sass',
      ),
    },
  },
  {
    files: ['packages/ui/src/' + scripts],
    rules: {
      'no-restricted-imports': forbid(
        '@vector-lab/*',
        '!@vector-lab/motion',
        '@vector-lab/motion/*',
        '!@vector-lab/motion/presets',
        '!@vector-lab/motion/react',
        '@nestjs/*',
        '@prisma/*',
        'pg',
        'gsap',
        'framer-motion',
        '@emotion/*',
        'styled-components',
        '**/*.css',
        '**/*.scss',
      ),
    },
  },
]
