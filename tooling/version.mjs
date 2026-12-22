import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, globSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
const metadata = (path) => JSON.parse(readFileSync(path + '/package.json', 'utf8'))
const headings = {
  'Major Changes': '重大变更',
  'Minor Changes': '功能更新',
  'Patch Changes': '问题修复',
}
export function verifyVersions() {
  const version = metadata('apps/web').version
  if (version !== metadata('apps/api').version) throw new Error('两个应用的产品版本不一致')
  return version
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  verifyVersions()
  execFileSync(resolve(import.meta.dirname, '../node_modules/.bin/changeset'), ['version'], {
    stdio: 'inherit',
  })
  verifyVersions()
  for (const file of globSync(['apps/*/CHANGELOG.md', 'packages/*/CHANGELOG.md'])) {
    const content = readFileSync(file, 'utf8')
    writeFileSync(
      file,
      content.replace(
        /^### (Major Changes|Minor Changes|Patch Changes)$/gm,
        (_, heading) => '### ' + headings[heading],
      ),
    )
  }
  execFileSync('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], { stdio: 'inherit' })
}
