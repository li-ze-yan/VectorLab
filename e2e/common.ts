import { type Page, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'

export async function accessible(page: Page) {
  await fits(page)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)])).toEqual([])
  const small = await page.locator('button:visible,a[href]:visible').evaluateAll((elements) =>
    elements
      .filter((el) => {
        const { width, height } = el.getBoundingClientRect()
        return width < 24 || height < 24
      })
      .map((el) => el.tagName),
  )
  expect(small).toEqual([])
  return violations.length
}
export async function ready(page: Page) {
  await page.waitForFunction(() => performance.getEntriesByName('vector:complete').length > 0)
  await expect(page.locator('#global-loading')).toBeHidden()
  await expect(page.locator('#startup-failure')).toBeHidden()
}
export async function fits(page: Page) {
  // ResizeObserver delivers the new drawing size after layout. Require both
  // rendering engines to catch up with their container before checking bounds.
  await expect
    .poll(
      () =>
        page.locator('section canvas').evaluateAll((nodes) =>
          nodes.every((el) => {
            const frame = el.closest('[role=img],[role=group]')
            return (
              !!frame &&
              Math.abs(frame.clientWidth - el.clientWidth) <= 1 &&
              Math.abs(frame.clientHeight - el.clientHeight) <= 1
            )
          }),
        ),
      { timeout: 1500, intervals: [16, 32, 64] },
    )
    .toBe(true)
  const result = await page.evaluate(() => {
    const w = document.documentElement.clientWidth
    return {
      overflow: document.documentElement.scrollWidth - w,
      clipped: [...document.querySelectorAll('button,a,h1,main p,canvas,main [role=alert]')].filter(
        (el) => {
          const rect = el.getBoundingClientRect()
          return (
            rect.width &&
            (rect.left < -1 || rect.right > w + 1 || el.scrollWidth > el.clientWidth + 1)
          )
        },
      ).length,
    }
  })
  expect(result).toEqual({ overflow: 0, clipped: 0 })
}
export function report(name: string, value: unknown) {
  writeFileSync('reports/' + name + '.json', JSON.stringify(value, null, 2) + '\n')
}
export async function timings(page: Page) {
  return page.evaluate(() => ({
    marks: performance
      .getEntriesByType('mark')
      .filter((e) => e.name.startsWith('vector:'))
      .map(({ name, startTime }) => [name, startTime]),
    paint: performance.getEntriesByType('paint').map(({ name, startTime }) => [name, startTime]),
    observed: Reflect.get(window, 'pageSample'),
    navigation: performance.getEntriesByType('navigation').map((entry) => ({
      type: (entry as PerformanceNavigationTiming).type,
      ttfb: (entry as PerformanceNavigationTiming).responseStart,
    })),
    assets: performance.getEntriesByType('resource').length,
    dpr: devicePixelRatio,
  }))
}
