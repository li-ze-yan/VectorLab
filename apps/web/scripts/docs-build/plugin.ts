import { basename, dirname, join } from 'node:path'
import { normalizePath, type Plugin } from 'vite'
import { compileDocs } from './compile.ts'

// Vite 的两个静态 glob 分别请求轻量目录和独立文章。不把编译器或原始 Markdown 送入运行时。
export function docsMarkdown(): Plugin {
  let directory = ''
  let articles: ReturnType<typeof compileDocs> | undefined
  let lab = false
  return {
    name: 'vector-public-markdown',
    enforce: 'pre',
    configResolved(config) {
      directory = normalizePath(join(config.root, 'content'))
      lab = config.mode === 'lab'
    },
    buildStart() {
      // 在构建级监听目录。Vite 会把 load 中登记的路径当作客户端模块依赖解析。
      this.addWatchFile(directory)
      articles = compileDocs(directory)
    },
    hotUpdate({ file, modules }) {
      const path = normalizePath(file)
      if (!path.startsWith(directory + '/')) return
      articles = undefined
      if (!path.startsWith(directory + '/assets/')) return

      // 图片内联在正文中，也影响目录摘要。让 Vite 同步刷新两个环境已加载的文档模块。
      const affected = [...modules]
      for (const [source, nodes] of this.environment.moduleGraph.fileToModulesMap) {
        if (source.endsWith('.md') && dirname(source) === directory) affected.push(...nodes)
      }
      return affected
    },
    load(id) {
      const [path, query] = id.split('?')
      if (!path.endsWith('.md') || normalizePath(dirname(path)) !== directory) return
      articles ??= compileDocs(directory)
      const page = articles.get(basename(path))
      if (!page) this.error('文档不在公开清单内')
      const { html, ...outline } = page
      if (query === 'outline') return 'export default ' + JSON.stringify(outline)
      return (
        'export const revision = __REVISION__; export default ' +
        JSON.stringify({ ...outline, html })
      )
    },
    generateBundle(_, bundle) {
      if (!lab || this.environment.name !== 'client') return
      const chunks = Object.values(bundle).filter((item) => item.type === 'chunk')
      const directoryChunk = chunks.find((chunk) =>
        Object.keys(chunk.modules).some((id) => id.endsWith('/src/docs/routes.tsx')),
      )
      if (!directoryChunk || directoryChunk.isDynamicEntry) this.error('目录入口须跟随站点路由交付')
      const required: Record<string, string> = {}
      for (const [file, article] of articles ?? []) {
        const path = directory + '/' + file
        const found = chunks.find((chunk) => Object.hasOwn(chunk.modules, path))
        if (
          !found?.isDynamicEntry ||
          !chunks.some((chunk) => chunk.dynamicImports.includes(found.fileName))
        )
          this.error('文章必须独立按需加载')
        required[article.slug] = found.fileName
      }
      this.emitFile({
        type: 'asset',
        fileName: '.vite/docs-navigation.json',
        source: JSON.stringify({ directory: directoryChunk.fileName, required }),
      })
    },
  }
}
