import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'
import { createNimiVuePlugin, projectRoot, sharedNimiConfig } from '../../vite.config.ts'

export default defineConfig(({ mode }) => ({
  ...sharedNimiConfig,
  cacheDir: resolve(projectRoot, 'node_modules/.vite-nimi-web'),
  plugins: [
    nimiAppVitePlugin({
      root: projectRoot,
      env: { ...loadEnv(mode, projectRoot, ''), ...process.env },
      credentialMode: 'same-origin-cookie',
      release: mode === 'web-release',
    }),
    {
      name: 'prompt-optimizer-web-entry',
      transformIndexHtml: {
        order: 'pre',
        handler: (html: string) => html.replace('src="/desktop.ts"', 'src="/web.ts"'),
      },
    },
    createNimiVuePlugin(),
  ],
  optimizeDeps: { ...sharedNimiConfig.optimizeDeps, entries: ['web.ts'] },
  build: { outDir: resolve(projectRoot, 'dist-web'), emptyOutDir: true },
}))
