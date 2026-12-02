import { resolve } from 'node:path'
import { defineConfig, loadEnv, mergeConfig } from 'vite'
import { nimiWebViteConfig } from '@nimiplatform/app-tools/web'
import desktop, { projectRoot } from '../../vite.config.ts'

export default defineConfig(({ command, mode }) => mergeConfig(mergeConfig(desktop, {
  cacheDir: resolve(projectRoot, 'node_modules/.vite-nimi-web'),
  plugins: [{
    name: 'prompt-optimizer-web-entry',
    transformIndexHtml: {
      order: 'pre',
      handler: (html: string) => html.replace('src="/desktop.ts"', 'src="/web.ts"'),
    },
  }],
  optimizeDeps: { entries: ['web.ts'] },
  build: { outDir: resolve(projectRoot, 'dist-web') },
}), nimiWebViteConfig({
  root: projectRoot,
  env: { ...loadEnv(mode, projectRoot, ''), ...process.env },
  credentialMode: 'same-origin-cookie',
  serve: command === 'serve',
  release: mode === 'web-release',
})))
