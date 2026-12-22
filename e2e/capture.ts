import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { release } from 'node:os'
import type { Page } from '@playwright/test'

// Shared by Playwright and the independent database recovery probe.
export async function capture(
  page: Page,
  options: NonNullable<Parameters<Page['screenshot']>[0]> & { path: string },
) {
  const { path, ...settings } = options
  if (!/^reports\/(chromium|firefox|webkit)-[a-z0-9]+\.png$/.test(path))
    throw new Error('截图路径无效')
  const { text, ...measured } = await page.evaluate(async () => {
    await document.fonts.ready
    const context = document.createElement('canvas').getContext('2d')!
    context.font = '24px ' + getComputedStyle(document.body).fontFamily
    return {
      text: document.body.innerText,
      fonts: context.measureText('状态 Vector Lab').width,
      viewport: [innerWidth, innerHeight],
      theme: matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
      locale: navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dpr: devicePixelRatio,
      motion: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference',
    }
  })
  // Never log or persist the raw page text, including on failure.
  const scan = spawnSync('python3', ['-B', '-m', 'ops.check_visual', '--screen-text'], {
    input: text,
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  if (scan.status !== 0) throw new Error('截图前的界面隐私检查未通过')
  const image = await page.screenshot(settings)
  writeFileSync(path, image)
  if (path.startsWith('reports/chromium-')) {
    writeFileSync(
      path.replace(/\.png$/, '.screen.json'),
      JSON.stringify({
        ...measured,
        platform: process.platform,
        release: release(),
        arch: process.arch,
        browser: page.context().browser()!.version(),
        sha256: createHash('sha256').update(image).digest('hex'),
      }),
    )
  }
}
