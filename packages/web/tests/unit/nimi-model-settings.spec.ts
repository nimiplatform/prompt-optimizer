import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { expect, it, vi } from 'vitest'
import type { NimiAppScope, NimiShellElement, NimiShellSlotState } from '@nimiplatform/app-shell'
import type { NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai'
import ModelSettings from '../../nimi/ModelSettings.vue'

vi.mock('naive-ui', () => ({
  NModal: defineComponent({
    name: 'NModal',
    props: ['show', 'title'],
    emits: ['update:show'],
    setup(_, { slots }) {
      return () => h('div', { 'data-testid': 'n-modal' }, [slots['header-extra']?.(), slots.default?.()])
    },
  }),
  NSelect: defineComponent({
    name: 'NSelect',
    props: ['value', 'options', 'ariaLabel'],
    emits: ['update:value'],
    setup(props, { emit }) {
      return () => h(
        'select',
        {
          'aria-label': props.ariaLabel,
          value: props.value,
          onChange: (event: Event) => emit('update:value', (event.target as HTMLSelectElement).value),
        },
        (props.options as Array<{ value: string; label: string }> ?? []).map(option =>
          h('option', { value: option.value }, option.label),
        ),
      )
    },
  }),
  NButton: defineComponent({
    name: 'NButton',
    setup(_, { slots, attrs }) {
      return () => h('button', { type: 'button', ...attrs }, slots.default?.())
    },
  }),
}))

vi.mock('@prompt-optimizer/ui', () => ({
  DocHelpButton: defineComponent({ name: 'DocHelpButton', setup: () => () => h('span', 'help') }),
  FunctionModelManagerUI: defineComponent({
    name: 'FunctionModelManagerUI',
    setup: () => () => h('div', { 'data-testid': 'function-model-manager' }),
  }),
}))

function makeSnapshot(slotId: string, label: string | null): NimiAIConfigSnapshot {
  const capabilityContract = `${slotId}.generate`
  return {
    revision: label ? '2' : '1',
    record: { slotId, revision: label ? '2' : '1' },
    config: {
      capabilities: label
        ? [{ capabilityContract, route: { oneofKind: 'local', local: {} }, requiredFeatures: [] }]
        : [],
    },
    effectiveSelections: label
      ? [{
          capabilityContract,
          state: 'ready',
          reasons: [],
          resource: { oneofKind: 'local', local: { label } },
        }]
      : [],
  } as unknown as NimiAIConfigSnapshot
}

function createHarness() {
  const target = new EventTarget()
  const labels: Record<'text' | 'image' | 'video', string | null> = {
    text: 'Text Model v1',
    image: 'Image Model v1',
    video: null,
  }
  const slotStates: Record<'text' | 'image' | 'video', NimiShellSlotState> = {
    text: { slotId: 'text', capabilityContract: 'text.generate', label: 'Text Model', modelName: 'Text Model v1', source: 'local', posture: 'local-configured' },
    image: { slotId: 'image', capabilityContract: 'image.generate', label: 'Image Model', modelName: 'Image Model v1', source: 'local', posture: 'local-configured' },
    video: { slotId: 'video', capabilityContract: 'video.generate', label: 'Video Model', modelName: '', source: 'unset', posture: 'unset' },
  }
  const get = vi.fn(async (query?: { slotId?: string }) => {
    const slotId = (query?.slotId ?? 'text') as 'text' | 'image' | 'video'
    return makeSnapshot(slotId, labels[slotId])
  })
  const overwrite = vi.fn()
  const scope: NimiAppScope = {
    client: { aiConfig: { get, overwrite } } as unknown as NimiAppScope['client'],
    signal: new AbortController().signal,
    viewKey: 'view-1',
  }
  const shell = {
    ready: true,
    scope,
    getSlotState: vi.fn((slotId: string) => slotStates[slotId as 'text' | 'image' | 'video'] ?? null),
    openModelDrawer: vi.fn(),
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as NimiShellElement

  const updateSlot = (slotId: 'text' | 'image' | 'video', nextLabel: string) => {
    labels[slotId] = nextLabel
    slotStates[slotId] = {
      slotId,
      capabilityContract: `${slotId}.generate`,
      label: slotId,
      modelName: nextLabel,
      source: 'local',
      posture: 'local-configured',
    }
    target.dispatchEvent(new CustomEvent('nimi:slot-change', {
      detail: { slotId, slot: slotStates[slotId] },
    }))
  }

  return { shell, scope, get, overwrite, updateSlot }
}

it('delegates text, image, and video slots to nimi-model-pill/openModelDrawer and updates live on tab and slot changes', async () => {
  const { shell, scope, get, overwrite, updateSlot } = createHarness()
  const root = document.createElement('div')
  const app = createApp(ModelSettings, { shell, scope, tab: 'text' })
  app.use(createI18n({
    legacy: false,
    locale: 'en',
    messages: {
      en: {
        common: { retry: 'Retry' },
        modelManager: { textModels: 'Text', imageModels: 'Image', functionModels: 'Function' },
        video: { models: 'Video' },
      },
    },
  }))
  app.mount(root)

  const selectTask = async (value: 'text' | 'image' | 'video' | 'function') => {
    const select = root.querySelector('select') as HTMLSelectElement
    select.value = value
    select.dispatchEvent(new Event('change'))
    await nextTick()
  }

  try {
    await vi.waitFor(() => expect(root.textContent).toContain('Text Model v1 · Ready'))
    expect(root.querySelector('nimi-model-pill')?.getAttribute('slot-id')).toBe('text')
    ;(root.querySelector('.shell-slot-row button') as HTMLButtonElement).click()
    expect(shell.openModelDrawer).toHaveBeenLastCalledWith('text')

    await selectTask('image')
    await vi.waitFor(() => expect(root.textContent).toContain('Image Model v1 · Ready'))
    expect(root.querySelector('nimi-model-pill')?.getAttribute('slot-id')).toBe('image')
    ;(root.querySelector('.shell-slot-row button') as HTMLButtonElement).click()
    expect(shell.openModelDrawer).toHaveBeenLastCalledWith('image')

    updateSlot('image', 'Image Model v2')
    await vi.waitFor(() => expect(root.textContent).toContain('Image Model v2 · Ready'))

    await selectTask('video')
    await vi.waitFor(() => expect(root.textContent).toContain('Unconfigured'))
    expect(root.querySelector('nimi-model-pill')?.getAttribute('slot-id')).toBe('video')
    ;(root.querySelector('.shell-slot-row button') as HTMLButtonElement).click()
    expect(shell.openModelDrawer).toHaveBeenLastCalledWith('video')

    updateSlot('video', 'Video Model v2')
    await vi.waitFor(() => expect(root.textContent).toContain('Video Model v2 · Ready'))

    await selectTask('text')
    updateSlot('text', 'Text Model v2')
    await vi.waitFor(() => expect(root.textContent).toContain('Text Model v2 · Ready'))

    await selectTask('function')
    expect(root.querySelector('[data-testid="function-model-manager"]')).toBeTruthy()
    expect(root.querySelector('nimi-model-pill')).toBeNull()

    expect(get.mock.calls.map(([arg]) => arg?.slotId)).toEqual(['text', 'image', 'image', 'video', 'video', 'text', 'text'])
    expect(overwrite).not.toHaveBeenCalled()
  } finally {
    app.unmount()
  }
})
