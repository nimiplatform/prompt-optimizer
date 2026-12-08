import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { expect, it, vi } from 'vitest'
import type { NimiAppScope, NimiAppSessionSnapshot, NimiShellElement, NimiShellSlotState } from '@nimiplatform/app-shell'
import Workspace from '../../nimi/Workspace.vue'

const { readModels, saveDrafts } = vi.hoisted(() => ({
  readModels: vi.fn(async () => []), saveDrafts: vi.fn(async () => true),
}))
vi.mock('@prompt-optimizer/core', () => ({ refreshPromptOptimizerNimiModels: readModels }))
vi.mock('../../nimi/ModelSettings.vue', () => ({ default: {} }))
vi.mock('@prompt-optimizer/ui', () => ({
  runtimeAvailableKey: Symbol('runtimeAvailable'),
  PromptOptimizerApp: defineComponent({
    setup(_, { expose, slots }) {
      expose({ saveDrafts })
      return () => h('div', [slots.connection?.(), h('textarea', { 'aria-label': 'Draft' })])
    },
  }),
}))

function createMockShell(initialSnapshot: NimiAppSessionSnapshot) {
  const target = new EventTarget()
  let currentSnapshot = initialSnapshot
  const getScope = () =>
    currentSnapshot.runtime.status === 'connected'
      ? currentSnapshot.runtime.scope
      : currentSnapshot.webView?.scope ?? null
  const shell = {
    ready: true,
    get snapshot() { return currentSnapshot },
    get scope() { return getScope() },
    getSlotState: vi.fn((): NimiShellSlotState | null => ({
      slotId: 'text',
      capabilityContract: 'text.generate',
      label: 'Text Model',
      modelName: 'Local Text',
      source: 'local',
      posture: 'local-configured',
    })),
    openModelDrawer: vi.fn(),
    refreshSlots: vi.fn(async () => {}),
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as NimiShellElement

  const update = (next: NimiAppSessionSnapshot) => {
    const prevScope = getScope()
    currentSnapshot = next
    const nextScope = getScope()
    if (prevScope !== nextScope) {
      target.dispatchEvent(new CustomEvent('nimi:scope-change', {
        detail: { scope: nextScope, viewKey: next.webView?.viewKey ?? nextScope?.viewKey ?? null },
      }))
    }
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: next } }))
  }

  return { shell, update, target }
}

it('keeps the admitted workspace and saves offline edits after a connection replacement', async () => {
  readModels.mockClear()
  saveDrafts.mockClear()
  const signal = new AbortController().signal
  const scope = (viewKey: string): NimiAppScope => ({ client: {} as NimiAppScope['client'], signal, viewKey })
  const first = scope('connection-1')
  const { shell, update, target } = createMockShell({
    identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
    runtime: { status: 'connected', scope: first }, busy: 'none', issue: null, pendingRevocation: false,
    webView: { viewKey: 'web-1', scope: first },
  })
  const root = document.createElement('div')
  const app = createApp(Workspace, { shell })
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} } }))
  app.mount(root)
  try {
    await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
    expect(root.querySelector('nimi-model-pill')?.getAttribute('slot-id')).toBe('text')
    expect(root.querySelector('nimi-status-pill')?.getAttribute('variant')).toBe('compact')
    expect(root.querySelector('nimi-status-pill')?.getAttribute('align')).toBe('end')

    const draft = root.querySelector('textarea')!
    draft.value = 'Keep this draft'
    update({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'recovering' }, busy: 'none', issue: null, pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: null },
    })
    await nextTick()
    expect(root.querySelector('textarea')).toBe(draft)

    const second = scope('connection-2')
    update({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: second }, busy: 'none', issue: null, pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: second },
    })
    await vi.waitFor(() => expect(saveDrafts).toHaveBeenCalledOnce())
    expect(root.querySelector('textarea')?.value).toBe('Keep this draft')

    const readsBeforeSlotChange = readModels.mock.calls.length
    target.dispatchEvent(new CustomEvent('nimi:slot-change', {
      detail: { slotId: 'text', slot: shell.getSlotState('text') },
    }))
    await vi.waitFor(() => expect(readModels.mock.calls.length).toBeGreaterThan(readsBeforeSlotChange))

    update({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' }, busy: 'none', issue: null, pendingRevocation: false,
      webView: null,
    })
    await nextTick()
    expect(root.querySelector('textarea')).toBeNull()
  } finally { app.unmount() }
})
