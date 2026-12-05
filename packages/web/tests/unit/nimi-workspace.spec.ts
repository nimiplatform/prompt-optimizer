import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { expect, it, vi } from 'vitest'
import type { NimiAppSession, NimiAppSessionSnapshot, NimiAppScope } from '@nimiplatform/kit/core/app-session'
import Workspace from '../../nimi/Workspace.vue'

const { readModels, saveDrafts } = vi.hoisted(() => ({
  readModels: vi.fn(async () => {}), saveDrafts: vi.fn(async () => true),
}))
vi.mock('@prompt-optimizer/core', () => ({ refreshPromptOptimizerNimiModels: readModels }))
vi.mock('../../nimi/ModelSettings.vue', () => ({ default: {} }))
vi.mock('@prompt-optimizer/ui', () => ({
  runtimeAvailableKey: Symbol('runtimeAvailable'),
  PromptOptimizerApp: defineComponent({
    setup(_, { expose }) {
      expose({ saveDrafts })
      return () => h('textarea', { 'aria-label': 'Draft' })
    },
  }),
}))

it('keeps the admitted workspace and saves offline edits after a connection replacement', async () => {
  const signal = new AbortController().signal
  const scope = (viewKey: string): NimiAppScope => ({ client: {} as NimiAppScope['client'], signal, viewKey })
  const first = scope('connection-1')
  let snapshot: NimiAppSessionSnapshot = {
    identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
    runtime: { status: 'connected', scope: first }, busy: 'none', issue: null, pendingRevocation: false,
    webView: { viewKey: 'web-1', scope: first },
  }
  let notify = () => {}
  const session = {
    account: { kind: 'app-session' }, getSnapshot: () => snapshot, start: async () => {},
    subscribe(handler: () => void) { notify = handler; return () => {} },
  } as NimiAppSession
  const root = document.createElement('div')
  const app = createApp(Workspace, { session })
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} } }))
  app.mount(root)
  try {
    await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
    const draft = root.querySelector('textarea')!
    draft.value = 'Keep this draft'
    snapshot = { ...snapshot, runtime: { status: 'recovering' }, webView: { viewKey: 'web-1', scope: null } }
    notify()
    await nextTick()
    expect(root.querySelector('textarea')).toBe(draft)
    const second = scope('connection-2')
    snapshot = { ...snapshot, runtime: { status: 'connected', scope: second }, webView: { viewKey: 'web-1', scope: second } }
    notify()
    await vi.waitFor(() => expect(saveDrafts).toHaveBeenCalledOnce())
    expect(root.querySelector('textarea')?.value).toBe('Keep this draft')
    snapshot = { ...snapshot, identity: { status: 'signed-out' }, runtime: { status: 'disconnected' }, webView: null }
    notify()
    await nextTick()
    expect(root.querySelector('textarea')).toBeNull()
  } finally { app.unmount() }
})
