import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseFragment } from 'parse5'
import { sanitize } from './sanitize.ts'

const formats = { png: 'png', webp: 'webp', jpg: 'jpeg', jpeg: 'jpeg' } as const

// 只允许显式批准的内容目录中的单层、自有资源。先检查目录和文件，再读取内容。
export function resource(directory: string, path: string, alt: string) {
  const file = /^(?:\.\/)?assets\/([\w-]+\.(webp|png|jpe?g|svg))$/.exec(path)
  if (!file || !alt || !lstatSync(join(directory, 'assets')).isDirectory()) throw new Error()
  const target = join(directory, 'assets', file[1])
  if (!lstatSync(target).isFile()) throw new Error()
  if (file[2] === 'svg') {
    const clean = sanitize(readFileSync(target, 'utf8')).trim()
    const children = parseFragment(clean).childNodes
    if (children.length !== 1 || children[0].nodeName !== 'svg' || !clean.startsWith('<svg '))
      throw new Error()
    return clean.replace('<svg ', '<svg role="img" aria-label="' + alt + '" ')
  }
  const mime = formats[file[2] as keyof typeof formats]
  const value = readFileSync(target).toString('base64')
  return '<img src="data:image/' + mime + ';base64,' + value + '" alt="' + alt + '">'
}
