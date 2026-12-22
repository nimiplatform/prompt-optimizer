import { createApp, markRaw, watchEffect } from 'vue'
import { waitForNimiShell, type NimiShellElement } from '@nimiplatform/app-shell'
import { installPromptOptimizerNimi } from '@prompt-optimizer/core'
import { installI18nOnly, installPinia, i18n, router } from '@prompt-optimizer/ui'
import Workspace from './Workspace.vue'

export function mountOptimizer(shell: NimiShellElement) {
  installPromptOptimizerNimi(() => shell.scope, () => {
    const { webView, identity, pendingRevocation } = shell.snapshot
    if (identity.status !== 'signed-in' || pendingRevocation) return null
    return webView?.viewKey ?? shell.scope?.viewKey ?? identity.viewKey ?? null
  })
  const app = createApp(Workspace, { shell: markRaw(shell) })
  installI18nOnly(app)
  installPinia(app)
  app.use(router)
  const unwatch = watchEffect(() => {
    document.documentElement.lang = i18n.global.locale.value
    document.title = i18n.global.t('common.appName')
  })
  let disposed = false
  void router.isReady().then(() => { if (!disposed) app.mount('#app') })
  return () => {
    disposed = true
    unwatch()
    app.unmount()
  }
}

export function bootstrapNimiOptimizer() {
  const controller = new AbortController()
  let unmount: (() => void) | undefined
  void waitForNimiShell({ signal: controller.signal }).then((shell) => {
    if (!controller.signal.aborted) unmount = mountOptimizer(shell)
  }).catch(() => {})
  return () => {
    controller.abort()
    unmount?.()
  }
}
