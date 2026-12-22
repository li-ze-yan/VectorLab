import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    lib: { entry: 'src/index.tsx', formats: ['es'], fileName: () => 'index.js' },
    rolldownOptions: {
      output: { minify: true },
      external: ['react', 'react/jsx-runtime', 'motion/react', 'clsx', 'tailwind-merge'],
    },
  },
})
