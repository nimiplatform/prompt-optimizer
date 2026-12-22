import { createApp, defineComponent, h, inject, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { describe, expect, it, vi } from 'vitest'
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellElement,
  type NimiShellRequireRuntimeOptions,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell'
import type { RuntimeGate } from '@prompt-optimizer/ui'
import Workspace from '../../nimi/Workspace.vue'

const { readModels, clearSession, clearBackup, saveDrafts, gateKey } = vi.hoisted(() => ({
  readModels: vi.fn(async (): Promise<'complete' | 'partial'> => 'complete'),
  clearSession: vi.fn(),
  clearBackup: vi.fn(),
  saveDrafts: vi.fn(async () => true),
  gateKey: Symbol('runtimeGate'),
}))
vi.mock('@prompt-optimizer/core', () => ({
  refreshPromptOptimizerNimiModels: readModels,
  clearPromptOptimizerNimiSession: clearSession,
}))
vi.mock('@prompt-optimizer/ui', () => ({
  FunctionModelManagerUI: defineComponent({ render: () => h('section') }),
  clearNimiBackupPreferences: clearBackup,
  runtimeAvailableKey: Symbol('runtimeAvailable'),
  runtimeGateKey: gateKey,
  PromptOptimizerApp: defineComponent({
    props: ['configureModel'],
    setup(props, { expose, slots }) {
      const requireRuntime = inject<RuntimeGate>(gateKey, () => true)
      expose({ saveDrafts })
      return () => h('div', [
        slots.connection?.(),
        h('textarea', { 'aria-label': 'Draft' }),
        ...[
          ['text', 'review'], ['text', 'text'], ['image', 'image-compare'], ['image', 'image'], ['video', 'video'],
          ['image', 'review'], ['text', 'missing'], ['image', ''], ['text'], ['video'],
        ].map(([tab, id]) => h('button', { onClick: () => props.configureModel(tab, id) }, id ?? tab)),
        h('button', {
          'data-testid': 'run-ai-action',
          onClick: () => void requireRuntime({ feature: 'Optimize prompt', action: 'ai', slotId: 'text' }),
        }, 'Optimize'),
      ])
    },
  }),
}))

function createScope(viewKey: string, signal: AbortSignal): NimiAppScope {
  return {
    client: {} as NimiAppScope['client'],
    features: { modelSettings: true } as NimiAppScope['features'],
    signal,
    viewKey,
  }
}

function createMockShell(initialSnapshot: NimiAppSessionSnapshot) {
  const target = new EventTarget()
  let currentSnapshot = initialSnapshot
  const getScope = () => currentSnapshot.view?.scope ?? null
  const openCenter = vi.fn()
  const requireRuntime = vi.fn((options?: NimiShellRequireRuntimeOptions): NimiRequireRuntimeResult => {
    const active = getScope()
    if (currentSnapshot.identity.status === 'signed-in' && currentSnapshot.runtime.status === 'connected' && active && !active.signal.aborted) {
      return { ok: true, scope: active }
    }
    const reason = currentSnapshot.revoked
      ? 'revoked'
      : currentSnapshot.identity.status === 'signed-out'
        ? 'signed-out'
        : 'disconnected'
    if (!options?.silent) {
      openCenter({ section: 'account', prompt: options })
    }
    return {
      ok: false,
      reason,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: !options?.silent,
      ...(options?.slotId ? { slotId: options.slotId } : {}),
    }
  })
  const shell = {
    ready: true,
    isConnected: false,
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
      ready: true,
    })),
    setDeclaredSlots: vi.fn(),
    openCenter,
    requireRuntime,
    refreshSlots: vi.fn(async () => {}),
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as NimiShellElement

  const update = (next: NimiAppSessionSnapshot, scopeEvent?: { retained: boolean; reason: NimiScopeChangeReason }) => {
    const prevScope = getScope()
    currentSnapshot = next
    const nextScope = getScope()
    if (prevScope !== nextScope || scopeEvent) {
      const retained = scopeEvent?.retained ?? Boolean(next.view)
      const reason: NimiScopeChangeReason = scopeEvent?.reason ?? (
        nextScope ? 'connected'
          : next.revoked ? 'revoked'
            : next.identity.status === 'signed-out' ? 'signed-out'
              : retained ? 'transient-disconnect' : 'manual-disconnect'
      )
      target.dispatchEvent(new CustomEvent('nimi:scope-change', {
        detail: {
          scope: nextScope,
          viewKey: next.view?.viewKey ?? null,
          retained,
          reason,
        },
      }))
    }
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: next } }))
  }

  return { shell, update, target, openCenter, requireRuntime }
}

function mountWorkspace(shell: NimiShellElement, reload = vi.fn()) {
  const root = document.createElement('div')
  const app = createApp(Workspace, { shell, reload })
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: {}, zh: {} } })
  app.use(i18n)
  app.mount(root)
  return { root, app, i18n, reload }
}

describe('Nimi Workspace host shell', () => {
  it('honors an already revoked session at mount with no pending operation', async () => {
    readModels.mockClear()
    const { shell, update } = createMockShell({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' }, busy: 'none', issue: null,
      pendingRevocation: false, revoked: true, webView: null, view: null,
    })
    const { root, app, reload } = mountWorkspace(shell)
    try {
      expect(root.querySelector('textarea')).toBeNull()
      expect(readModels).not.toHaveBeenCalled()
      update({ ...shell.snapshot, revoked: false })
      await nextTick()
      expect(root.querySelector('textarea')).toBeTruthy()
      expect(reload).not.toHaveBeenCalled()
    } finally { app.unmount() }
  })

  it('keeps the admitted workspace and saves offline edits after a connection replacement', async () => {
    const loading = Promise.withResolvers<'complete' | 'partial'>()
    readModels.mockClear().mockImplementationOnce(() => loading.promise)
    clearSession.mockClear()
    clearBackup.mockClear()
    saveDrafts.mockClear()
    const signal = new AbortController().signal
    const first = createScope('connection-1', signal)
    const { shell, update, target, openCenter, requireRuntime } = createMockShell({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: first }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
      view: { viewKey: 'web-1', scope: first },
    })
    const { root, app, i18n, reload } = mountWorkspace(shell)
    try {
      await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
      expect(root.querySelector('nimi-status-pill')).toBeNull()
      expect(root.querySelector('[role="status"]')).toBeNull()
      const buttons = root.querySelectorAll('button')
      for (const [index, slotId] of ['review', 'text', 'image-compare', 'image', 'video'].entries()) {
        buttons[index].click()
        expect(openCenter).toHaveBeenLastCalledWith({ section: 'models', slotId })
      }
      buttons[5].click()
      buttons[6].click()
      buttons[7].click()
      await nextTick()
      expect(openCenter).toHaveBeenCalledTimes(5)
      expect(root.querySelector('[role="alert"]')).toBeTruthy()
      buttons[8].click()
      expect(openCenter).toHaveBeenLastCalledWith({ section: 'models' })
      buttons[9].click()
      expect(openCenter).toHaveBeenLastCalledWith({ section: 'models', slotId: 'video' })
      await nextTick()

      loading.resolve('partial')
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).toBeTruthy())
      root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
      await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).toBeNull())
      const draft = root.querySelector('textarea')!
      draft.value = 'Keep this draft'
      update({
        identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
        runtime: { status: 'recovering' }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
        view: { viewKey: 'web-1', scope: null },
      }, { retained: true, reason: 'transient-disconnect' })
      await nextTick()
      // Transient disconnect retains edits without rendering a duplicate App-side connection bar.
      expect(root.querySelector('textarea')).toBe(draft)
      expect(root.querySelector('[role="status"]')).toBeNull()
      buttons[0].click()
      expect(requireRuntime).toHaveBeenLastCalledWith({
        feature: 'Text model settings',
        action: 'models',
        slotId: 'review',
      })
      expect(openCenter).toHaveBeenLastCalledWith(expect.objectContaining({ section: 'account' }))

      const second = createScope('connection-2', signal)
      update({
        identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
        runtime: { status: 'connected', scope: second }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
        view: { viewKey: 'web-1', scope: second },
      }, { retained: true, reason: 'connected' })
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
        runtime: { status: 'disconnected', reason: 'signed-out' }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
        view: null,
      }, { retained: false, reason: 'signed-out' })
      await nextTick()
      expect(clearSession).toHaveBeenCalled()
      expect(clearBackup).toHaveBeenCalled()
      expect(reload).toHaveBeenCalledOnce()
      expect(root.querySelector('textarea')).toBeNull()
    } finally { app.unmount() }
  })

  it('opens directly in guest preview, keeps passive startup silent, and gates AI actions on demand', async () => {
    readModels.mockClear()
    clearSession.mockClear()
    clearBackup.mockClear()
    const { shell, openCenter, requireRuntime } = createMockShell({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
      view: null,
    })
    const { root, app } = mountWorkspace(shell)
    try {
      await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
      expect(root.querySelector('[role="status"]')).toBeNull()
      expect(root.querySelector('[role="alert"]')).toBeNull()
      expect(readModels).not.toHaveBeenCalled()
      expect(openCenter).not.toHaveBeenCalled()
      expect(requireRuntime).not.toHaveBeenCalled()

      const draft = root.querySelector('textarea')!
      draft.value = 'Draft prompt edited before signing in'

      // Triggering an AI action invokes on-demand requireNimiRuntime without losing edits on cancel.
      root.querySelector<HTMLButtonElement>('[data-testid="run-ai-action"]')!.click()
      await nextTick()
      expect(requireRuntime).toHaveBeenCalledWith({
        feature: 'Optimize prompt',
        action: 'ai',
        slotId: 'text',
      })
      expect(openCenter).toHaveBeenCalledWith(expect.objectContaining({ section: 'account' }))
      expect(root.querySelector('textarea')).toBe(draft)
      expect(draft.value).toBe('Draft prompt edited before signing in')
      expect(root.querySelector('[role="alert"]')).toBeNull()
    } finally { app.unmount() }
  })

  it('unmounts private state without prematurely reloading on pendingRevocation or unexpectedSignOut, and clears revoked on explicit sign-out', async () => {
    readModels.mockClear()
    clearSession.mockClear()
    clearBackup.mockClear()
    const signal = new AbortController().signal
    const first = createScope('connection-1', signal)
    const { shell, update, target } = createMockShell({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: first }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
      view: { viewKey: 'web-1', scope: first },
    })
    const { root, app, reload } = mountWorkspace(shell)
    try {
      await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())

      // (a) pendingRevocation & unexpectedSignOut must NOT reload and blow away <nimi-shell>'s revocation notice.
      update({
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected' }, busy: 'none',
        issue: { area: 'runtime', message: 'Revoked', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
        pendingRevocation: true, revoked: true, webView: null,
        view: null,
      }, { retained: false, reason: 'revoked' })
      target.dispatchEvent(new CustomEvent('nimi:revoked', { detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' } }))
      await nextTick()
      expect(clearSession).toHaveBeenCalled()
      expect(clearBackup).toHaveBeenCalled()
      expect(root.querySelector('textarea')).toBeNull()
      expect(reload).not.toHaveBeenCalled()

      // Even after pendingRevocation clears during unexpectedSignOut (no runtime.reason === 'signed-out'), stay un-reloaded.
      update({
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected' }, busy: 'none',
        issue: { area: 'identity', message: 'Session ended', reasonCode: 'SESSION_EXPIRED' },
        pendingRevocation: false, revoked: true, webView: null,
        view: null,
      })
      await nextTick()
      expect(root.querySelector('textarea')).toBeNull()
      expect(reload).not.toHaveBeenCalled()

      // (b) Explicit sign-out after nimi:revoked clears the revoked latch and reloads cleanly.
      clearSession.mockClear()
      clearBackup.mockClear()
      update({
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected', reason: 'signed-out' }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
        view: null,
      })
      await nextTick()
      expect(clearSession).toHaveBeenCalled()
      expect(clearBackup).toHaveBeenCalled()
      expect(reload).toHaveBeenCalledOnce()
      expect(root.querySelector('textarea')).toBeNull()
    } finally { app.unmount() }
  })

  it('clears the revoked latch when the same viewKey re-authorizes cleanly', async () => {
    readModels.mockClear()
    clearSession.mockClear()
    clearBackup.mockClear()
    const signal = new AbortController().signal
    const first = createScope('connection-1', signal)
    const { shell, update, target } = createMockShell({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: first }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
      view: { viewKey: 'web-1', scope: first },
    })
    const { root, app, reload } = mountWorkspace(shell)
    try {
      await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
      update({
        identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
        runtime: { status: 'disconnected' }, busy: 'none', issue: null, pendingRevocation: true, revoked: true, webView: null,
        view: null,
      }, { retained: false, reason: 'revoked' })
      target.dispatchEvent(new CustomEvent('nimi:revoked', { detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' } }))
      await nextTick()
      expect(root.querySelector('textarea')).toBeNull()
      expect(reload).not.toHaveBeenCalled()

      // (c) Fresh re-authorization with the same viewKey clears revoked and remounts the workspace.
      const reauthorized = createScope('connection-2', signal)
      const readsBefore = readModels.mock.calls.length
      update({
        identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
        runtime: { status: 'connected', scope: reauthorized }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
        view: { viewKey: 'web-1', scope: reauthorized },
      }, { retained: false, reason: 'connected' })
      await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())
      await vi.waitFor(() => expect(readModels.mock.calls.length).toBeGreaterThan(readsBefore))
      expect(reload).not.toHaveBeenCalled()
    } finally { app.unmount() }
  })

  it('clears private state and reloads on cross-account or cross-computer viewKey switch', async () => {
    readModels.mockClear()
    clearSession.mockClear()
    clearBackup.mockClear()
    const signal = new AbortController().signal
    const first = createScope('connection-1', signal)
    const { shell, update } = createMockShell({
      identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: first }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
      view: { viewKey: 'web-1', scope: first },
    })
    const { root, app, reload } = mountWorkspace(shell)
    try {
      await vi.waitFor(() => expect(root.querySelector('textarea')).toBeTruthy())

      // (d) Switching from web-1 -> web-2 clears private caches and reloads cleanly.
      const second = createScope('connection-2', signal)
      update({
        identity: { status: 'signed-in', user: null, signal, viewKey: 'identity-2' },
        runtime: { status: 'connected', scope: second }, busy: 'none', issue: null, pendingRevocation: false, revoked: false, webView: null,
        view: { viewKey: 'web-2', scope: second },
      }, { retained: false, reason: 'connected' })
      await nextTick()
      expect(clearSession).toHaveBeenCalled()
      expect(clearBackup).toHaveBeenCalled()
      expect(reload).toHaveBeenCalledOnce()
      expect(root.querySelector('textarea')).toBeNull()
    } finally { app.unmount() }
  })
})
