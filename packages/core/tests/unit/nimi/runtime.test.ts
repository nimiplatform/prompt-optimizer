import { readFileSync } from 'node:fs'
import { load } from 'js-yaml'
import { getVideoModelSpec } from '../../../src/services/video-model/catalog'
import { describe, expect, it, vi } from 'vitest'
import type { NimiAppScope } from '@nimiplatform/app-shell'
import { installPromptOptimizerNimi, nimiConfigurations, refreshPromptOptimizerNimiModels } from '../../../src/services/nimi/session'
import { createModelManager } from '../../../src/services/model/manager'
import { createImageModelManager } from '../../../src/services/image-model/manager'
import { createImageAdapterRegistry } from '../../../src/services/image/adapters/registry'
import { createTextAdapterRegistry } from '../../../src/services/llm/adapters/registry'
import { createLLMService } from '../../../src/services/llm/service'
import { createImageService } from '../../../src/services/image/service'
import { MemoryStorageProvider } from '../../../src/services/storage/memoryStorageProvider'
import { createVideoService } from '../../../src/services/video/service'
import { PreferenceService } from '../../../src/services/preference/service'
import { EvaluationService } from '../../../src/services/evaluation/service'
import type { CompareEvaluationRequest } from '../../../src/services/evaluation/types'
import { createTemplateLanguageService } from '../../../src/services/template/languageService'
import { createTemplateManager } from '../../../src/services/template/manager'
import { createHistoryManager } from '../../../src/services/history/manager'
import { PromptService } from '../../../src/services/prompt/service'

const { ai_slots } = load(readFileSync(new URL('../../../../../nimi.app.yaml', import.meta.url), 'utf8')) as {
  ai_slots: { slot_id: string; capability_contract: string; label: string }[]
}
const slots = ai_slots.map(({ slot_id, capability_contract, label }) => ({
  slotId: slot_id, capabilityContract: capability_contract, label,
}))

function runtime(ai: object, beforeRead?: (id: string) => string | Promise<string>) {
  const controller = new AbortController()
  const scope = {
    client: {
      ai,
      aiConfig: { async get({ slotId }: { slotId: string }) {
        const { capabilityContract } = slots.find(item => item.slotId === slotId)!
        const detail = capabilityContract === 'video.generate'
          ? { oneofKind: 'video', video: { supportedDurationSeconds: [5, 8], supportedModes: ['i2v-first-frame'] } }
          : capabilityContract === 'image.generate'
          ? { oneofKind: 'image', image: { supportedAspectRatios: ['3:2'], supportsSeed: false } }
          : { oneofKind: 'text', text: { toolUse: { supportsSingleCall: true } } }
        return {
          revision: await beforeRead?.(slotId) ?? '1',
          effectiveSelections: [{
            capabilityContract,
            state: 'ready',
            resource: { oneofKind: 'local', local: { label: 'Choice ' + slotId, loadoutRef: 'local-' + slotId } },
            localLoadoutRevision: '6',
            reasons: [],
            capabilityProfile: {
              detail, silentIgnoreFields: [],
              inputRoles: [{ role: 'reference', mediaKind: 'image', maxItems: 2, carrierMode: 'artifact_only' }],
            },
          }],
        }
      } },
    }, signal: controller.signal, viewKey: 'current',
  } as unknown as NimiAppScope
  installPromptOptimizerNimi(() => scope, () => 'test-workspace')
  return controller
}

describe('Nimi runtime in the upstream workbench', () => {
  it.each(['prompt', 'message', 'iterate'])('keeps the selected model while reading a %s template', async kind => {
    let revision = '1'
    const streamTurn = vi.fn()
    const execute = vi.fn()
    runtime({ text: { streamTurn }, scenario: { execute } }, () => revision)
    await refreshPromptOptimizerNimiModels(slots)
    const storage = new MemoryStorageProvider()
    const models = createModelManager(storage)
    const templates = createTemplateManager(storage, createTemplateLanguageService(new PreferenceService(storage)))
    const prompt = new PromptService(models, createLLMService(models), templates, createHistoryManager(storage, models))
    const callbacks = { onToken: vi.fn(), onComplete: vi.fn(), onError: vi.fn() }
    vi.spyOn(templates, 'getTemplate').mockImplementation(async () => {
      revision = String(Number(revision) + 1)
      await refreshPromptOptimizerNimiModels(slots)
      return {
        id: 'custom', name: 'Custom', content: [{ role: 'user', content: 'Rewrite {{originalPrompt}}' }],
        metadata: { version: '1', lastModified: 0, templateType: 'optimize' },
      }
    })
    const options = { modelKey: 'review', templateId: 'custom' }
    const rewrite = { ...options, optimizationMode: 'system' as const, targetPrompt: 'Write a headline' }
    const message = { ...options, selectedMessageId: 'a', messages: [{ id: 'a', role: 'user' as const, content: 'Write' }] }
    const iteration = ['Write', 'Write a headline', 'Shorter', options.modelKey] as const
    const ordinary = kind === 'prompt' ? prompt.optimizePrompt(rewrite) : kind === 'message'
      ? prompt.optimizeMessage(message) : prompt.iteratePrompt(...iteration, options.templateId)
    await expect(ordinary).rejects.toThrow(/model changed/i)
    const streamed = kind === 'prompt' ? prompt.optimizePromptStream(rewrite, callbacks) : kind === 'message'
      ? prompt.optimizeMessageStream(message, callbacks) : prompt.iteratePromptStream(...iteration, callbacks, options.templateId)
    await expect(streamed).rejects.toThrow(/model changed/i)
    expect(streamTurn).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it.each(['stream', 'ordinary'])('stops %s comparison if the selected model changes during judging', async mode => {
    let revision = '1'
    const execute = vi.fn(async () => {
      revision = '2'
      await refreshPromptOptimizerNimiModels(slots)
      return { output: { type: 'text-generate', finishReason: 'stop', items: [
        { type: 'text', text: JSON.stringify({ verdict: 'mixed', analysis: 'The examples differ.' }) },
      ] } }
    })
    const streamTurn = vi.fn()
    runtime({ scenario: { execute }, text: { streamTurn } }, () => revision)
    await refreshPromptOptimizerNimiModels(slots)
    const storage = new MemoryStorageProvider()
    const models = createModelManager(storage)
    const templates = createTemplateManager(storage, createTemplateLanguageService(new PreferenceService(storage)))
    const service = new EvaluationService(createLLMService(models), models, templates)
    const request: CompareEvaluationRequest = {
      type: 'compare', evaluationModelKey: 'review', mode: { functionMode: 'basic', subMode: 'system' },
      target: { workspacePrompt: 'Write a headline.' },
      testCases: [{ id: 'case', label: 'Story', input: { kind: 'text', label: 'Story', content: 'A boat' } }],
      snapshots: ['a', 'b', 'c'].map(id => ({
        id, label: id, testCaseId: 'case', output: 'Headline ' + id,
        promptRef: id === 'b' ? { kind: 'version', version: 1, label: 'v1' } : { kind: 'workspace', label: 'Current' },
        promptText: id === 'b' ? 'Write a title.' : 'Write a headline.', modelKey: id === 'c' ? 'review' : 'text',
      })),
      compareHints: { mode: 'structured', snapshotRoles: { a: 'target', b: 'baseline', c: 'reference' },
        hasSharedTestCases: true, hasSamePromptSnapshots: false, hasCrossModelComparison: false },
    }
    if (mode === 'stream') {
      const onError = vi.fn()
      await service.evaluateStream(request, { onToken: vi.fn(), onComplete: vi.fn(), onError })
      expect(streamTurn).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/model changed/i) }))
    } else {
      await expect(service.evaluate(request)).rejects.toThrow(/model changed/i)
    }
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('selects independent AIConfig slots for two columns and completes tool callbacks only after terminal evidence', async () => {
    const sequence: string[] = []
    const streamTurn = vi.fn(async () => ({
      cancel: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '你好' }
        yield { type: 'tool-call', toolCall: { id: '1', name: 'inspect', arguments: { text: '你' } } }
        sequence.push('terminal')
        yield { type: 'completed', finishReason: 'tool-calls', usage: { completionTokens: 4 } }
      },
    }))
    runtime({ text: { streamTurn } })
    await refreshPromptOptimizerNimiModels(slots)
    const manager = createModelManager(new MemoryStorageProvider())
    expect((await manager.getEnabledModels()).map(item => item.id)).toEqual(['text', 'review'])
    expect(createTextAdapterRegistry().getAllProviders().map(provider => provider.id)).toEqual(['nimi'])
    const llm = createLLMService(manager)
    for (const config of ['text', 'review']) {
      await llm.sendMessageStreamWithTools([{ role: 'user', content: '测试' }], config,
        [{ type: 'function', function: { name: 'inspect' } }],
        { onToken: text => sequence.push(text), onToolCall: call => sequence.push(call.function.arguments),
          onComplete: result => { sequence.push(result!.content) }, onError: error => { throw error } })
    }
    expect(sequence).toEqual(['你好', 'terminal', '{"text":"你"}', '你好', '你好', 'terminal', '{"text":"你"}', '你好'])
    expect(streamTurn.mock.calls.map(([input]: any[]) => input.selection)).toEqual(['text', 'review'].map(slotId => ({
      slotId, expectedRevision: '1', expectedLocalLoadoutRef: 'local-' + slotId, expectedLocalLoadoutRevision: '6',
    })))
  })

  it('merges updates to independent columns and ignores a late revision of the same slot', async () => {
    const reads: string[] = []
    let finish!: (value: string) => void
    const pending = new Promise<string>(resolve => { finish = resolve })
    let updating = false
    runtime({}, id => {
      if (!updating) return '1'
      reads.push(id)
      return reads.length === 1 ? pending : String(reads.length + 1)
    })
    await refreshPromptOptimizerNimiModels(slots)
    updating = true
    const stale = refreshPromptOptimizerNimiModels(slots, 'review')
    const image = refreshPromptOptimizerNimiModels(slots, 'image-compare')
    const current = refreshPromptOptimizerNimiModels(slots, 'review')
    expect(await current).toBe('complete')
    finish('2')
    expect(await image).toBeNull()
    expect(await stale).toBeNull()
    expect(reads).toEqual(['review', 'image-compare', 'review'])
    expect(nimiConfigurations('text.generate').map(item => item.selection.expectedRevision)).toEqual(['1', '4'])
    expect(nimiConfigurations('image.generate').map(item => item.selection.expectedRevision)).toEqual(['1', '3'])
  })

  it('keeps the main rewrite available and drops stale options when a comparison cannot be refreshed', async () => {
    let offline = false
    runtime({}, slotId => {
      if (offline && slotId === 'review') throw new Error('Comparison unavailable')
      return '1'
    })
    await refreshPromptOptimizerNimiModels(slots)
    const manager = createModelManager(new MemoryStorageProvider())
    expect((await manager.getEnabledModels()).map(item => item.id)).toEqual(['text', 'review'])
    offline = true
    expect(await refreshPromptOptimizerNimiModels(slots)).toBe('partial')
    expect((await manager.getEnabledModels()).map(item => item.id)).toEqual(['text'])
  })

  it('cancels a live stream and prevents completion after losing the session', async () => {
    const cancel = vi.fn(async () => {})
    const controller = runtime({ text: { async streamTurn() { return {
      cancel, async *[Symbol.asyncIterator]() { yield { type: 'delta', text: 'A' }; yield { type: 'completed', finishReason: 'stop' } },
    } } } })
    await refreshPromptOptimizerNimiModels(slots)
    const onComplete = vi.fn()
    const manager = createModelManager(new MemoryStorageProvider())
    await expect(createLLMService(manager).sendMessageStream([{ role: 'user', content: 'Hi' }], 'text',
      { onToken: () => controller.abort(), onComplete, onError: () => {} })).rejects.toThrow()
    expect(cancel).toHaveBeenCalled()
    expect(onComplete).not.toHaveBeenCalled()
    expect(await manager.getAllModels()).toEqual([])
  })

  it('uses input artifact IDs in order and loads actual output bytes when generation completes', async () => {
    const data = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
    const upload = vi.fn().mockResolvedValueOnce({ artifactId: 'first' }).mockResolvedValueOnce({ artifactId: 'second' })
    const submit = vi.fn().mockResolvedValue({ job: { jobId: 'job-1', status: 'completed', artifacts: [
      { artifactId: 'output', mimeType: 'image/png', bytes: new Uint8Array() },
    ] } })
    runtime({ artifacts: { uploadStream: upload, read: async () => ({ bytes: data, mimeType: 'image/png' }) }, scenarioJobs: { submit } })
    await refreshPromptOptimizerNimiModels(slots)
    const registry = createImageAdapterRegistry()
    const manager = createImageModelManager(new MemoryStorageProvider(), registry)
    const service = createImageService(manager, registry)
    const b64 = btoa(String.fromCharCode(...data))
    const refs = Array.from({ length: 3 }, () => ({ b64, mimeType: 'image/png' }))
    await expect(service.generateMultiImage({ prompt: 'combine', configId: 'image-compare', inputImages: refs })).rejects.toThrow()
    expect(upload).not.toHaveBeenCalled()
    const result = await service.generateMultiImage({ prompt: 'combine', configId: 'image-compare', paramOverrides: { outputMimeType: 'image/png' },
      inputImages: [{ b64, mimeType: 'image/png' }, { b64, mimeType: 'image/png' }] })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      inputs: [
        { role: 'reference', ref: { artifactId: 'first' }, mediaKind: 'image' },
        { role: 'reference', ref: { artifactId: 'second' }, mediaKind: 'image' },
      ],
    }), { selection: { slotId: 'image-compare', expectedRevision: '1', expectedLocalLoadoutRef: 'local-image-compare', expectedLocalLoadoutRevision: '6' } })
    expect(result.images[0]).toEqual({ b64, mimeType: 'image/png' })
  })

  it('submits a configured video job with frame roles and queries its status without a provider key', async () => {
    const submit = vi.fn().mockResolvedValue({ job: { jobId: 'clip', status: 'queued', submissionOutcome: 'not-dispatched', reasonCode: 'action-executed' } })
    const lookupSubmission = vi.fn().mockResolvedValue({ job: { jobId: 'clip' } })
    let revision = '1'
    runtime({ artifacts: { uploadStream: async () => {
      revision = '2'
      await refreshPromptOptimizerNimiModels(slots)
      return { artifactId: 'frame' }
    } },
      scenarioJobs: { submit, lookupSubmission, get: async () => ({ job: { scenarioType: 'video-generate', status: 'running', reasonCode: 'action-executed' } }) } }, () => revision)
    await refreshPromptOptimizerNimiModels(slots)
    const service = createVideoService(new PreferenceService(new MemoryStorageProvider()))
    const spec = getVideoModelSpec('video', 'nimi')
    expect(spec?.capabilities).toMatchObject({ text2video: false, firstFrame: true, firstLastFrame: false, maxReferenceImages: 0 })
    expect(spec?.params).toEqual([expect.objectContaining({ key: 'duration', options: [5, 8] })])
    const id = await service.create({ clientSubmissionId: 'local-run', model: 'video', modelId: 'video', prompt: 'move', params: { duration: 5 },
      references: [{ role: 'first_frame', url: 'data:image/png;base64,AQ==' }] })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'video-generate',
      mode: 'i2v-first-frame',
      inputs: [{ role: 'first_frame', ref: { artifactId: 'frame' }, mediaKind: 'image' }],
      options: expect.objectContaining({ durationSeconds: 5 }),
    }), { selection: { slotId: 'video', expectedRevision: '1', expectedLocalLoadoutRef: 'local-video', expectedLocalLoadoutRevision: '6' }, clientSubmissionId: 'local-run' })
    expect(id).toBe('clip')
    expect(await service.query(id)).toMatchObject({ status: 'running', error: undefined })
    expect((await service.lookupSubmission!('local-run')).id).toBe(id)
    expect(lookupSubmission).toHaveBeenCalledWith('local-run')
    expect(submit).toHaveBeenCalledTimes(1)
  })
})
