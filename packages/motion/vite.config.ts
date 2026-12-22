import { defineConfig } from 'vite'
export default defineConfig({
  build: {
    lib: {
      entry: { index: 'src/index.ts', presets: 'src/presets.ts', react: 'src/react.ts' },
      formats: ['es'],
      fileName: (_, entry) => entry + '.js',
    },
    rolldownOptions: { external: ['react', 'motion', 'motion/react'], output: { minify: true } },
  },
})
