import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: {
    __LAB__: true,
    __REVISION__: JSON.stringify('a'.repeat(40)),
    __VERSION__: JSON.stringify('0.1.0'),
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.{test,spec}.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
  },
})
