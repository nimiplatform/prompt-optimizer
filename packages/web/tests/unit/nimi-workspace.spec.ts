import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { expect, it, vi } from 'vitest'
import type { NimiAppScope, NimiAppSessionSnapshot, NimiShellElement, NimiShellSlotState } from '@nimiplatform/app-shell'
import Workspace from '../../nimi/Workspace.vue'

const { readModels, saveDrafts } = vi.hoisted(() => ({
  readModels: vi.fn(async (): Promise<'complete' | 'partial'> => 'complete'), saveDrafts: vi.fn(async () => true),
}))
vi.mock('@prompt-optimizer/core', () => ({ refreshPromptOptimizerNimiModels: readModels }))
vi.mock('@prompt-optimizer/ui', () => ({
  FunctionModelManagerUI: defineComponent({ render: () => h('section') }),
  runtimeAvailableKey: Symbol('runtimeAvailable'),
  PromptOptimizerApp: defineComponent({
    props: ['configureModel'],
    setup(props, { expose, slots }) {
      expose({ saveDrafts })
      return () => h('div', [
        slots.connection?.(), h('textarea', { 'aria-label': 'Draft' }),
        ...[
          ['text', 'review'], ['text', 'text'], ['image', 'image-compare'], ['image', 'image'], ['video', 'video'],
          ['image', 'review'], ['text', 'missing'], ['image', ''], ['text'], ['video'],
        ].map(([tab, id]) => h('button', { onClick: () => props.configureModel(tab, id) }, id ?? tab)),
      ])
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
    bootstrap: { aiSlots: [
      { slotId: 'text', capabilityContract: 'text.generate' },
      { slotId: 'review', capabilityContract: 'text.generate' },
      { slotId: 'image', capabilityContract: 'image.generate' },
      { slotId: 'image-compare', capabilityContract: 'image.generate' },
      { slotId: 'video', capabilityContract: 'video.generate' },
    ] },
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
    setDeclaredSlots: vi.fn(),
    openCenter: vi.fn(),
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
  const loading = Promise.withResolvers<'complete' | 'partial'>()
  readModels.mockClear().mockImplementationOnce(() => loading.promise)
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
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: {}, zh: {} } })
  app.use(i18n)
  app.mount(root)
  try {
    await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
    expect(root.querySelector('nimi-status-pill')).toBeNull()
    const buttons = root.querySelectorAll('button')
    for (const [index, slotId] of ['review', 'text', 'image-compare', 'image', 'video'].entries()) {
      buttons[index].click()
      expect(shell.openCenter).toHaveBeenLastCalledWith({ section: 'models', slotId })
    }
    buttons[5].click()
    buttons[6].click()
    buttons[7].click()
    await nextTick()
    expect(shell.openCenter).toHaveBeenCalledTimes(5)
    expect(root.querySelector('[role="alert"]')).toBeTruthy()
    buttons[8].click()
    expect(shell.openCenter).toHaveBeenLastCalledWith({ section: 'models' })
    buttons[9].click()
    expect(shell.openCenter).toHaveBeenLastCalledWith({ section: 'models', slotId: 'video' })
    await nextTick()

    loading.resolve('partial')
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).toBeTruthy())
    root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).toBeNull())
    const draft = root.querySelector('textarea')!
    draft.value = 'Keep this draft'
    update({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'recovering' }, busy: 'none', issue: null, pendingRevocation: false,
      webView: { viewKey: 'web-1', scope: null },
    })
    await nextTick()
    expect(root.querySelector('textarea')).toBe(draft)
    buttons[0].click()
    expect(shell.openCenter).toHaveBeenLastCalledWith({ section: 'account' })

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
    expect(readModels).toHaveBeenLastCalledWith(shell.bootstrap.aiSlots, 'text')
    expect(shell.setDeclaredSlots).toHaveBeenCalledWith(shell.bootstrap.aiSlots)
    i18n.global.locale.value = 'zh'
    await nextTick()
    const translated = expect.arrayContaining([
      expect.objectContaining({ slotId: 'text', label: '文本生成' }),
      expect.objectContaining({ slotId: 'review', label: '文本对比' }),
    ])
    expect(shell.setDeclaredSlots).toHaveBeenLastCalledWith(translated)
    expect(readModels).toHaveBeenLastCalledWith(translated, undefined)
    expect(root.querySelector('textarea')).toBe(draft)
    expect(draft.value).toBe('Keep this draft')

    update({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' }, busy: 'none', issue: null, pendingRevocation: false,
      webView: null,
    })
    await nextTick()
    expect(root.querySelector('textarea')).toBeNull()
  } finally { app.unmount() }
})
