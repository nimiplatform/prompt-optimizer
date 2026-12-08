import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'

export const projectRoot = import.meta.dirname
const source = (path: string) => resolve(projectRoot, 'packages', path)

export const sharedNimiConfig = {
  root: source('web/nimi'),
  base: './',
  cacheDir: resolve(projectRoot, '.vite'),
  envPrefix: 'PROMPT_OPTIMIZER_PUBLIC_',
  publicDir: false as const,
  // The result viewer loads these on first output. Prebundle before a streamed edit begins.
  optimizeDeps: { include: ['highlight.js/lib/common', 'markdown-it-cjk-friendly', 'markdown-it'] },
  css: { postcss: source('ui') },
  define: { __PROMPT_OPTIMIZER_NIMI__: 'true', 'import.meta.env.VITE_APP_PLATFORM': JSON.stringify('web') },
  resolve: {
    dedupe: ['vue', 'vue-router', 'pinia', 'vue-i18n', 'naive-ui'],
    alias: [
      { find: '@prompt-optimizer/core/bridge-protocol', replacement: source('core/src/bridge-protocol.ts') },
      { find: '@prompt-optimizer/core', replacement: source('core/src/index.ts') },
      { find: '@prompt-optimizer/ui', replacement: source('ui/src/index.ts') },
    ],
  },
  server: { watch: { ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-web/**'] } },
}

export function createNimiVuePlugin() {
  return vue({
    template: {
      compilerOptions: {
        isCustomElement: (tag: string) => tag.startsWith('nimi-'),
      },
    },
  })
}

export default defineConfig({
  ...sharedNimiConfig,
  plugins: [
    nimiAppVitePlugin({ root: projectRoot }),
    createNimiVuePlugin(),
  ],
  build: { outDir: resolve(projectRoot, 'dist/renderer'), emptyOutDir: true },
})
