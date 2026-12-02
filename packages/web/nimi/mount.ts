import { createApp, markRaw, watchEffect } from 'vue'
import type { NimiAppSession } from '@nimiplatform/kit/core/app-session'
import { installPromptOptimizerNimi } from '@prompt-optimizer/core'
import { installI18nOnly, installPinia, i18n, router } from '@prompt-optimizer/ui'
import Workspace from './Workspace.vue'

export function mountOptimizer(session: NimiAppSession, openHomeModels?: () => Promise<void>) {
  installPromptOptimizerNimi(() => {
    const { runtime } = session.getSnapshot()
    return runtime.status === 'connected' ? runtime.scope : null
  }, () => {
    const { webView, identity } = session.getSnapshot()
    return webView?.viewKey ?? (identity.status === 'signed-in' ? identity.viewKey : null)
  })
  const app = createApp(Workspace, { session: markRaw(session), openHomeModels })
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
    session.dispose()
  }
}
