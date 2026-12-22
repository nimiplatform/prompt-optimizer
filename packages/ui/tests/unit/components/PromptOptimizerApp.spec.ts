import { ref, shallowRef } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createModelManager, createContextRepo, createHistoryManager, createTemplateLanguageService, createTemplateManager,
  encodeTextModelSelection, installPromptOptimizerNimi, MemoryStorageProvider, PreferenceService,
  refreshPromptOptimizerNimiModels, type IImageStorageService, type IEvaluationService,
} from '@prompt-optimizer/core'
import type { NimiAppScope } from '@nimiplatform/app-shell'
import { runtimeGateKey } from '../../../src/composables/system/useRuntimeAvailability'
import PromptOptimizerApp from '../../../src/components/app-layout/PromptOptimizerApp.vue'
import BasicSystemWorkspace from '../../../src/components/basic-mode/BasicSystemWorkspace.vue'
import { useAppInitializer } from '../../../src/composables/system/useAppInitializer'
import { useBasicUserSession } from '../../../src/stores/session/useBasicUserSession'
import { useBasicSystemSession } from '../../../src/stores/session/useBasicSystemSession'
import { resetFunctionModelManagerSingleton } from '../../../src/composables/model/useFunctionModelManager'
import { useSessionManager } from '../../../src/stores/session/useSessionManager'
import { router } from '../../../src/router'
import { createTestPinia } from '../../utils/pinia-test-helpers'

vi.mock('../../../src/composables/system/useAppInitializer', () => ({ useAppInitializer: vi.fn() }))

afterEach(resetFunctionModelManagerSingleton)

async function setup() {
  const scope = {
    signal: new AbortController().signal,
    client: { aiConfig: { get: async () => ({
      revision: '1', effectiveSelections: [{ capabilityContract: 'text.generate', state: 'ready' }],
    }) } },
  } as unknown as NimiAppScope
  installPromptOptimizerNimi(() => scope, () => 'test-workspace')
  const text = { slotId: 'text', capabilityContract: 'text.generate' } as const
  await refreshPromptOptimizerNimiModels([text, { ...text, slotId: 'review' }])
  const storage = new MemoryStorageProvider()
  const preferenceService = new PreferenceService(storage)
  const modelManager = createModelManager(storage)
  const saved = createTestPinia({ preferenceService }).pinia
  const evaluateStream = vi.fn()
  const { pinia, services } = createTestPinia({
    preferenceService, modelManager, contextRepo: createContextRepo(storage),
    evaluationService: { evaluateStream } as unknown as IEvaluationService,
    templateManager: createTemplateManager(storage, createTemplateLanguageService(preferenceService)),
    historyManager: createHistoryManager(storage, modelManager),
    imageStorageService: { listAllMetadata: async () => [] } as unknown as IImageStorageService,
  })
  vi.mocked(useAppInitializer).mockReturnValue({
    services: shallowRef(services), isInitializing: ref(false), error: ref(null), startupRepairReport: ref(null),
  })
  return { saved, pinia, services, text, evaluateStream }
}

it('keeps task assignments local and delegates only model edits to the host', async () => {
  const { pinia } = await setup()
  const configureModel = vi.fn()
  const wrapper = shallowMount(PromptOptimizerApp, {
    props: { configureModel },
    global: { plugins: [pinia, router] },
  })
  try {
    await wrapper.vm.openModelManager('function')
    expect(configureModel).not.toHaveBeenCalled()
    await wrapper.vm.openModelManager('image', 'image-compare')
    await wrapper.vm.openModelManager('text', 'review')
    expect(configureModel.mock.calls).toEqual([['image', 'image-compare'], ['text', 'review']])
  } finally {
    wrapper.unmount()
    await flushPromises()
  }
})

it('preserves restored Nimi workspace choices when the root refreshes a partial model list', async () => {
  const { saved, pinia, text } = await setup()
  const encoded = encodeTextModelSelection('text', 'text', { temperature: 0.25 })
  const original = useBasicUserSession(saved)
  original.updateOptimizeModel('review')
  original.updateTestModel(encoded)
  await original.saveSession()
  await router.replace('/basic/user')
  const wrapper = shallowMount(PromptOptimizerApp, { global: { plugins: [pinia, router] } })
  try {
    const restored = useBasicUserSession(pinia)
    await useSessionManager(pinia).restoreAllSessions()
    await flushPromises()
    expect(restored.selectedOptimizeModelKey).toBe('review')
    await refreshPromptOptimizerNimiModels([text])
    const refreshed = vi.fn()
    window.addEventListener('basic-workspace-refresh-text-models', refreshed, { once: true })
    window.dispatchEvent(new Event('nimi-models-updated'))
    await flushPromises()
    expect(refreshed).toHaveBeenCalledOnce()
    expect(restored.selectedOptimizeModelKey).toBe('review')
    expect(restored.selectedTestModelKey).toBe(encoded)
    restored.updateTestModel('')
    window.dispatchEvent(new Event('nimi-models-updated'))
    await flushPromises()
    expect(restored.selectedTestModelKey).toBe('text')
  } finally {
    wrapper.unmount()
    await flushPromises()
  }
})

async function analyzeRestoredSystem(optimizer: string, test: string, columnA = '', defaultTest = '') {
  const { saved, pinia, text, evaluateStream } = await setup()
  const original = useBasicSystemSession(saved)
  original.updatePrompt('Explain tides')
  original.updateOptimizeModel(optimizer)
  original.updateTestModel(defaultTest)
  original.updateTestVariant('a', { modelKey: columnA })
  original.updateTestVariant('b', { modelKey: test })
  await original.saveSession()
  await refreshPromptOptimizerNimiModels([text])
  await router.replace('/basic/system')
  const wrapper = shallowMount(PromptOptimizerApp, { global: {
    plugins: [pinia, router],
    stubs: {
      ConfigProvider: { template: '<div><slot /></div>' },
      MainLayoutUI: { components: { BasicSystemWorkspace }, template: '<BasicSystemWorkspace />' },
      BasicSystemWorkspace: false,
      OptimizeWorkspaceLayout: false, TestWorkspaceLayout: { template: '<div/>', methods: { setScrollTop: vi.fn() } },
      TestSourceLinkedCard: { template: '<div><slot /></div>' },
      InputPanelUI: false, Space: false, Button: { template: '<button><slot /></button>' },
      OptimizationControls: false,
    },
  } })
  try {
    await useSessionManager(pinia).restoreAllSessions()
    await flushPromises()
    window.dispatchEvent(new Event('nimi-models-updated'))
    await flushPromises()
    const restored = useBasicSystemSession(pinia)
    await wrapper.get('[data-testid="basic-system-analyze-button"]').trigger('click')
    await flushPromises()
    expect(restored.optimizedPrompt).toBe('Explain tides')
    return { restored, evaluateStream }
  } finally {
    wrapper.unmount()
    await flushPromises()
  }
}

it.each([
  ['', 'review', ''],
  ['text', 'review', 'text'],
  ['', '', 'text'],
])('analyzes a restored Basic/System prompt with optimizer "%s" and column B "%s"', async (optimizer, test, expected) => {
  const { restored, evaluateStream } = await analyzeRestoredSystem(optimizer, test)
  expect(restored.testVariants.find(item => item.id === 'b')?.modelKey).toBe(test || 'text')
  if (expected) {
    expect(evaluateStream.mock.calls.map(([request]) => request.evaluationModelKey)).toEqual([expected])
  } else {
    expect(evaluateStream).not.toHaveBeenCalled()
    expect(restored.selectedOptimizeModelKey).toBe('')
  }
})

it.each([
  ['review', ''],
  ['', 'review'],
])('does not bypass a restored column A "%s" or test default "%s" by filling column B', async (a, defaultTest) => {
  const { restored, evaluateStream } = await analyzeRestoredSystem('', '', a, defaultTest)
  expect(evaluateStream).not.toHaveBeenCalled()
  expect(restored.selectedOptimizeModelKey).toBe('')
  expect(restored.selectedTestModelKey).toBe(defaultTest)
  expect(restored.testVariants.map(item => item.modelKey)).toEqual([a, '', '', ''])
})

it('honors a selected column B ahead of an unavailable column A', async () => {
  const { evaluateStream } = await analyzeRestoredSystem('', 'text', 'review')
  expect(evaluateStream.mock.calls.map(([request]) => request.evaluationModelKey)).toEqual(['text'])
})

it('keeps the parameters of a valid test default when no column was set', async () => {
  const key = encodeTextModelSelection('text', 'text', { temperature: 0.25 })
  const { restored, evaluateStream } = await analyzeRestoredSystem('', '', '', key)
  expect(restored.testVariants.find(item => item.id === 'b')?.modelKey).toBe(key)
  expect(evaluateStream.mock.calls.map(([request]) => request.evaluationModelKey)).toEqual([key])
})

it('gates guest AI actions via runtimeGateKey without discarding edited drafts when cancelled', async () => {
  const { pinia, services, evaluateStream } = await setup()
  installPromptOptimizerNimi(() => null, () => null)
  const requireRuntime = vi.fn(async () => false)
  const chain = await services.historyManager.createNewChain({
    id: 'record-1',
    originalPrompt: 'Keep this guest prompt draft',
    optimizedPrompt: 'Keep this edited workspace draft',
    type: 'optimize',
    modelKey: 'text',
    templateId: 'general-optimize',
    timestamp: Date.now(),
  })
  const session = useBasicSystemSession(pinia)
  session.updatePrompt('Keep this guest prompt draft')
  session.updateOptimizedResult({
    optimizedPrompt: 'Keep this edited workspace draft',
    reasoning: 'Saved reasoning',
    chainId: chain.chainId,
    versionId: chain.currentRecord.id,
  })
  await router.replace('/basic/system')
  const wrapper = shallowMount(PromptOptimizerApp, {
    global: {
      plugins: [pinia, router],
      provide: { [runtimeGateKey]: requireRuntime },
      stubs: {
        ConfigProvider: { template: '<div><slot /></div>' },
        MainLayoutUI: { components: { BasicSystemWorkspace }, template: '<BasicSystemWorkspace />' },
        BasicSystemWorkspace: false,
        OptimizeWorkspaceLayout: false, TestWorkspaceLayout: { template: '<div/>', methods: { setScrollTop: vi.fn() } },
        TestSourceLinkedCard: { template: '<div><slot /></div>' },
        InputPanelUI: false, Space: false, Button: { template: '<button><slot /></button>' },
        OptimizationControls: false,
      },
    },
  })
  try {
    await useSessionManager(pinia).restoreAllSessions()
    await flushPromises()
    await wrapper.get('[data-testid="basic-system-analyze-button"]').trigger('click')
    await flushPromises()
    expect(requireRuntime).toHaveBeenCalledWith({
      feature: 'Evaluate prompt',
      action: 'ai',
      slotId: 'text',
    })
    expect(evaluateStream).not.toHaveBeenCalled()
    expect(session.prompt).toBe('Keep this guest prompt draft')
    expect(session.optimizedPrompt).toBe('Keep this edited workspace draft')
    expect(session.chainId).toBe(chain.chainId)
    expect(session.versionId).toBe(chain.currentRecord.id)
  } finally {
    wrapper.unmount()
    await flushPromises()
  }
})
