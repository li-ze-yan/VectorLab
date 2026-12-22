import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

// Browser-level page zoom, isolated from the user's profile. The local test
// extension needs no host permissions, content scripts or network access.
export async function checkZoom(base, executablePath) {
  const extension = mkdtempSync(join(tmpdir(), 'vector-zoom-'))
  let context
  try {
    writeFileSync(
      join(extension, 'manifest.json'),
      JSON.stringify({
        name: 'Local zoom check',
        version: '1.0',
        manifest_version: 3,
        background: { service_worker: 'zoom.js' },
      }),
    )
    writeFileSync(join(extension, 'zoom.js'), 'chrome.runtime.onInstalled.addListener(() => {})')
    context = await chromium.launchPersistentContext('', {
      executablePath,
      headless: true,
      ignoreDefaultArgs: ['--disable-back-forward-cache'],
      viewport: null,
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      args: [
        '--disable-extensions-except=' + extension,
        '--load-extension=' + extension,
        '--window-size=1280,900',
        '--force-device-scale-factor=1',
      ],
    })
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 10000 }))
    const page = context.pages()[0]
    await page.goto(base)
    await page.waitForFunction(() => performance.getEntriesByName('vector:complete').length)
    // 任务完成后，慢首屏仍可能在补足 Loading 的最短可见时间。
    // 先确认遮罩真实退出，再独立检查各缩放档的点击命中与键盘操作。
    await page.locator('#global-loading').waitFor({ state: 'hidden', timeout: 3500 })
    const samples = []
    for (const factor of [1, 1.25, 1.5, 2, 4, 1]) {
      const actual = await worker.evaluate(async (value) => {
        const [tab] = await chrome.tabs.query({ active: true })
        await chrome.tabs.setZoom(tab.id, value)
        return chrome.tabs.getZoom(tab.id)
      }, factor)
      assert.ok(Math.abs(actual - factor) < 0.01)
      await page.waitForFunction((value) => Math.abs(devicePixelRatio - value) < 0.01, factor, {
        timeout: 3500,
      })
      const retry = page.getByRole('button', { name: '重新检查' })
      await retry.scrollIntoViewIfNeeded()
      const metrics = await retry.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          reachable: el.contains(
            document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
          ),
        }
      })
      assert.equal(metrics.overflow, 0)
      assert.ok(metrics.reachable)
      const checked = page.waitForResponse('**/api/health/ready')
      await retry.press('Enter')
      assert.equal((await checked).status(), 200)
      await page.getByRole('heading', { name: '服务运行正常' }).waitFor()
      await retry.waitFor({ state: 'visible', timeout: 3500 })
      samples.push({ factor, ...metrics })
    }
    // Browser admission to the back/forward cache is optional. Check the
    // matching network contract on an actual cross-document history traversal.
    await page.evaluate(() => {
      window.addEventListener(
        'pageshow',
        (event) => {
          document.documentElement.dataset.fromHistory = String(event.persisted)
        },
        { once: true },
      )
    })
    await page.goto(base + '/version.txt')
    let rechecks = 0
    page.on('request', (request) => {
      if (request.url() === base + '/api/health/ready') rechecks++
    })
    await page.goBack({ waitUntil: 'commit' })
    await page.waitForFunction(() => performance.getEntriesByName('vector:complete').length)
    await page.getByRole('heading', { name: '服务运行正常' }).waitFor()
    const persisted = await page.evaluate(
      () => document.documentElement.dataset.fromHistory === 'true',
    )
    assert.equal(rechecks, persisted ? 1 : 0)
    await page.goto(base + '/docs/viewport')
    await page.locator('[data-article] h1').waitFor()
    await page.locator('#global-loading').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: /^外观/ }).click()
    const choice = page.getByRole('radio', { name: '浅色' })
    await choice.focus()
    const reading = []
    for (const factor of [1, 1.25, 1.5, 2, 4, 1]) {
      await worker.evaluate(async (value) => {
        const [tab] = await chrome.tabs.query({ active: true })
        await chrome.tabs.setZoom(tab.id, value)
      }, factor)
      await page.waitForFunction((value) => Math.abs(devicePixelRatio - value) < 0.01, factor, {
        timeout: 3500,
      })
      await page.waitForFunction(
        () => {
          const option = document.activeElement
          if (option?.getAttribute('role') !== 'radio') return false
          const box = option.getBoundingClientRect()
          return option.contains(
            document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
          )
        },
        null,
        { timeout: 3500 },
      )
      const details = await choice.evaluate((node) => ({
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        focused: node === document.activeElement,
        width: innerWidth,
        height: innerHeight,
        panels: document.querySelectorAll('[data-appearance-panel]').length,
      }))
      assert.equal(details.overflow, 0)
      assert.equal(details.panels, 1)
      assert.ok(details.focused)
      reading.push({ factor, ...details })
    }
    await page.keyboard.press('Escape')
    writeFileSync(
      'reports/zoom-page.json',
      JSON.stringify(
        {
          browser: context.browser().version(),
          samples,
          reading,
          history: { persisted, rechecks },
        },
        null,
        2,
      ) + '\n',
    )
    console.log('浏览器原生页面缩放 100%、125%、150%、200%、400% 及还原通过')
  } finally {
    await context?.close()
    rmSync(extension, { recursive: true, force: true })
  }
}
