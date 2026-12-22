import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { verifyVersions } from './version.mjs'

test('在隔离的工作区验证固定版本、独立升版、依赖与中文标题，无提交或发布', () => {
  const product = verifyVersions()
  const cwd = mkdtempSync(join(tmpdir(), 'version-test-'))
  try {
    const write = (name, value) =>
      writeFileSync(join(cwd, name), typeof value === 'string' ? value : JSON.stringify(value))
    cpSync('.changeset', join(cwd, '.changeset'), {
      recursive: true,
      filter: (path) => !path.endsWith('.md'),
    })
    write('package.json', { name: 'example', private: true })
    write('pnpm-workspace.yaml', 'packages: [apps/*, packages/*]\n')
    for (const part of ['apps/web', 'apps/api', 'packages/ui']) {
      const { name, version } = JSON.parse(readFileSync(part + '/package.json', 'utf8'))
      mkdirSync(join(cwd, part), { recursive: true })
      write(part + '/package.json', {
        name,
        version,
        private: part !== 'packages/ui',
        ...(part === 'apps/web' ? { dependencies: { '@vector-lab/ui': 'workspace:*' } } : {}),
      })
    }
    write(
      '.changeset/demo.md',
      '---\n"@vector-lab/web": minor\n"@vector-lab/ui": patch\n---\n\n验证中文日志。\n',
    )
    execFileSync(process.execPath, [resolve('tooling/version.mjs')], {
      cwd,
      env: { ...process.env, HUSKY: '0' },
      timeout: 25000,
    })
    const get = (part) => JSON.parse(readFileSync(join(cwd, part, 'package.json'), 'utf8')).version
    assert.notEqual(get('apps/web'), product)
    assert.equal(get('apps/web'), get('apps/api'))
    assert.notEqual(get('packages/ui'), get('apps/api'))
    const changelog = readFileSync(join(cwd, 'apps/web/CHANGELOG.md'), 'utf8')
    assert.match(changelog, /功能更新/)
    assert.match(changelog, /更新依赖/)
    assert.match(changelog, /验证中文日志/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
