import { createApp, markRaw, watchEffect } from 'vue'
import { waitForNimiShell, type NimiShellElement } from '@nimiplatform/app-shell'
import { installPromptOptimizerNimi } from '@prompt-optimizer/core'
import { installI18nOnly, installPinia, i18n, router } from '@prompt-optimizer/ui'
import Workspace from './Workspace.vue'

const chineseSlotLabels: Record<string, string> = {
  text: '文本生成',
  review: '文本对比',
  image: '图像生成',
  'image-compare': '图像对比',
  video: '视频生成',
}

export function mountOptimizer(shell: NimiShellElement) {
  installPromptOptimizerNimi(() => shell.scope, () => {
    const { webView, identity } = shell.snapshot
    return webView?.viewKey ?? (identity.status === 'signed-in' ? identity.viewKey : null) ?? shell.scope?.viewKey ?? null
  })
  const app = createApp(Workspace, { shell: markRaw(shell) })
  installI18nOnly(app)
  installPinia(app)
  app.use(router)
  const unwatch = watchEffect(() => {
    const locale = i18n.global.locale.value
    document.documentElement.lang = locale
    document.title = i18n.global.t('common.appName')
    const slots = shell.bootstrap.aiSlots
    if (slots) {
      shell.setDeclaredSlots(locale.startsWith('zh')
        ? slots.map(slot => ({ ...slot, label: chineseSlotLabels[slot.slotId] ?? slot.label }))
        : slots)
    }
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
