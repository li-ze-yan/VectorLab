import { defineConfig } from 'vite'
export default defineConfig({
  build: {
    lib: {
      entry: { index: 'src/index.ts', debug: 'src/debug.ts' },
      formats: ['es'],
      fileName: (_, entry) => entry + '.js',
    },
    rolldownOptions: { external: ['react', '@tanstack/react-query'] },
  },
})
