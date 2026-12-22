import { defineConfig } from '@playwright/test'
const target = new URL(process.env.WEB_URL ?? 'http://127.0.0.1')
if (
  process.env.WEB_URL &&
  (target.hostname !== '127.0.0.1' ||
    !target.port ||
    !['lab', 'production'].includes(process.env.WEB_MODE ?? ''))
)
  throw new Error('用 pnpm test:e2e 运行隔离测试')
export default defineConfig({
  testDir: './e2e',
  testMatch: process.env.WEB_MODE + '.spec.ts',
  timeout: 45000,
  expect: { timeout: 7500 },
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results/' + process.env.WEB_MODE,
  use: {
    baseURL: target.origin,
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
    locale: 'zh-CN',
    timezoneId: 'UTC',
    colorScheme: 'light',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium', launchOptions: { args: ['--enable-unsafe-swiftshader'] } },
    },
    { name: 'firefox', grepInvert: /静止绘制|高像素比触控画布/, use: { browserName: 'firefox' } },
    { name: 'webkit', grepInvert: /静止绘制|高像素比触控画布/, use: { browserName: 'webkit' } },
  ],
})
