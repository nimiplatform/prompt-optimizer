import { installNimiShellRuntimeBridge, openDesktopIntent } from '@nimiplatform/kit/shell/renderer/bridge'
import { createDesktopNimiAppSession } from '@nimiplatform/kit/auth/app/desktop'
import { mountOptimizer } from './mount'

installNimiShellRuntimeBridge()
const dispose = mountOptimizer(createDesktopNimiAppSession(), async () => {
  const result = await openDesktopIntent({ intent: {
    kind: 'open-apps', appId: 'io.github.nimiplatform.prompt-optimizer', section: 'ai-models',
  } })
  if (result.status === 'rejected') throw new Error(result.actionHint || result.reasonCode)
})
if (import.meta.hot) import.meta.hot.dispose(dispose)
