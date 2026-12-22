import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath, type Plugin } from 'vite'
import metadata from './package.json' with { type: 'json' }
import { docsMarkdown } from './scripts/docs-build/plugin.ts'
import { particleManifest } from './scripts/particles.ts'

// Start has already matched routes to browser assets by the time it generates this virtual module.
// Its source filenames are for diagnostics only. Never embed the developer's absolute path.
function portableManifest(navigationTest: boolean): Plugin {
  const directory = normalizePath(fileURLToPath(new URL('./', import.meta.url)))
  return {
    name: 'vector-portable-start-manifest',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      if (!id.includes('tanstack-start-manifest:')) return
      return code.replaceAll(directory, './')
    },
    // Vite 在 generateBundle 末尾仍会重写异步分包的依赖列表，需对最终代码取摘要。
    writeBundle(options, output) {
      const chunks = Object.values(output).filter((asset) => asset.type === 'chunk')
      const particles = particleManifest(chunks, this.environment.name === 'client')
      if (particles) {
        if (!options.dir) this.error('缺少客户端构建目录')
        const folder = join(options.dir, '.vite')
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'docs-particles.json'), JSON.stringify(particles))
      }
    },
    generateBundle(_, output) {
      if (navigationTest && this.environment.name === 'client') {
        const chunks = Object.values(output).filter((asset) => asset.type === 'chunk')
        // 专用构建仅输出可公开的分包文件名，Vite 默认清单会写入本机绝对路径。
        const required = chunks.find(
          (chunk) => chunk.isDynamicEntry && chunk.facadeModuleId?.endsWith('/RequiredPage.ts'),
        )
        if (!required || !chunks.some((chunk) => chunk.dynamicImports.includes(required.fileName)))
          this.error('验收路由未生成独立的必需分包')
        this.emitFile({
          type: 'asset',
          fileName: '.vite/navigation.json',
          source: JSON.stringify({ required: required.fileName }),
        })
      }
      for (const asset of Object.values(output)) {
        if (asset.type === 'chunk' && asset.code.includes(directory))
          this.error('构建产物包含源文件绝对路径')
        if (asset.type === 'chunk') {
          const forbidden =
            /query-debug|(?:react-)?query-devtools|@vector-lab\/(?:store|query)\/debug|(?:store|query)\/dist\/debug\.js|modules\/grid\/debug\.ts|VectorPreferencePreview|VectorQueryActivity|__REDUX_DEVTOOLS_EXTENSION__/
          const inputs = [
            ...Object.keys(asset.modules),
            ...asset.imports,
            ...asset.dynamicImports,
            asset.code,
          ]
          if (
            !navigationTest &&
            inputs.some((item) =>
              /(?:^|\/)(?:@vector-lab\/|packages\/|node_modules\/)(?:konva|react-konva|three|@react-three|test-postgres)(?:\/|$)|\/src\/(?:graphics\/|lab\.tsx|navigation-lab\.|RequiredPage\.)|\.glb\b/.test(
                item,
              ),
            )
          )
            this.error('生产构建残留图形或验收夹具')
          if (inputs.some((item) => forbidden.test(item)))
            this.error('构建产物包含开发调试入口或连接')
        }
      }
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const revision =
    process.env.GIT_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const lab = command === 'serve' || mode === 'lab'
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error('需要完整的构建提交号')
  return {
    plugins: [
      docsMarkdown(),
      tailwindcss(),
      tanstackStart(),
      react(),
      portableManifest(mode === 'lab'),
    ],
    // Remove the import edge before Vite discovers model assets.
    resolve: {
      alias:
        mode === 'lab'
          ? []
          : [
              {
                find: lab ? /^\.\/navigation-lab$/ : /^\.\/lab$/,
                replacement: fileURLToPath(new URL('./src/no-lab.ts', import.meta.url)),
              },
            ],
    },
    server: { port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' },
    // 将稳定的 React 宿主与频繁变化的应用入口分别缓存。图形依赖仍由验证视图按需加载。
    environments: {
      client: {
        build: {
          rolldownOptions: {
            output: {
              codeSplitting: {
                groups: [
                  {
                    name: 'react-runtime',
                    test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
                  },
                ],
              },
            },
          },
        },
      },
    },
    build: {
      outDir: lab ? '.tanstack/lab-dist' : 'dist',
      license: { fileName: '.vite/license.json' },
    },
    define: {
      __LAB__: lab,
      __REVISION__: JSON.stringify(revision),
      __VERSION__: JSON.stringify(metadata.version),
    },
  }
})
