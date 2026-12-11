import { describe, expect, it, vi } from 'vitest'
import type { NimiAppScope } from '@nimiplatform/app-shell'
import { installPromptOptimizerNimi, refreshPromptOptimizerNimiModels } from '../../../src/services/nimi/session'
import { createModelManager } from '../../../src/services/model/manager'
import { createImageModelManager } from '../../../src/services/image-model/manager'
import { createImageAdapterRegistry } from '../../../src/services/image/adapters/registry'
import { createTextAdapterRegistry } from '../../../src/services/llm/adapters/registry'
import { createLLMService } from '../../../src/services/llm/service'
import { createImageService } from '../../../src/services/image/service'
import { MemoryStorageProvider } from '../../../src/services/storage/memoryStorageProvider'
import { createVideoService } from '../../../src/services/video/service'
import { PreferenceService } from '../../../src/services/preference/service'

const compareSlot = 'review'
function runtime(ai: object) {
  const controller = new AbortController()
  const records = [{ slotId: 'text', revision: '1' }, { slotId: compareSlot, revision: '2' }]
  const scope = {
    client: {
      ai,
      aiConfig: { async get(query: { slotId?: string } = {}) {
        const slotId = query.slotId ?? 'text'
        return {
          record: records.find(record => record.slotId === slotId),
          records,
          revision: '1',
          config: null,
          effectiveSelections: ['text.generate', 'image.generate', 'video.generate'].map(capabilityContract => ({
            capabilityContract,
            state: 'ready',
            resource: null,
            reasons: [],
          })),
        }
      } },
    }, signal: controller.signal, viewKey: 'current',
  } as unknown as NimiAppScope
  installPromptOptimizerNimi(() => scope)
  return controller
}

describe('Nimi runtime in the upstream workbench', () => {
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
    await refreshPromptOptimizerNimiModels()
    const manager = createModelManager(new MemoryStorageProvider())
    expect((await manager.getEnabledModels()).map(item => item.name)).toEqual(['text', compareSlot])
    expect(createTextAdapterRegistry().getAllProviders().map(provider => provider.id)).toEqual(['nimi'])
    const llm = createLLMService(manager)
    for (const config of ['text', compareSlot]) {
      await llm.sendMessageStreamWithTools([{ role: 'user', content: '测试' }], config,
        [{ type: 'function', function: { name: 'inspect' } }],
        { onToken: text => sequence.push(text), onToolCall: call => sequence.push(call.function.arguments),
          onComplete: result => { sequence.push(result!.content) }, onError: error => { throw error } })
    }
    expect(sequence).toEqual(['你好', 'terminal', '{"text":"你"}', '你好', '你好', 'terminal', '{"text":"你"}', '你好'])
    expect(streamTurn.mock.calls.map(([input]: any[]) => input.selection.slotId)).toEqual(['text', compareSlot])
  })

  it('cancels a live stream and prevents completion after losing the session', async () => {
    const cancel = vi.fn(async () => {})
    const controller = runtime({ text: { async streamTurn() { return {
      cancel, async *[Symbol.asyncIterator]() { yield { type: 'delta', text: 'A' }; yield { type: 'completed', finishReason: 'stop' } },
    } } } })
    await refreshPromptOptimizerNimiModels()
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
    await refreshPromptOptimizerNimiModels()
    const registry = createImageAdapterRegistry()
    const manager = createImageModelManager(new MemoryStorageProvider(), registry)
    const service = createImageService(manager, registry)
    const b64 = btoa(String.fromCharCode(...data))
    const result = await service.generateMultiImage({ prompt: 'combine', configId: compareSlot, paramOverrides: { outputMimeType: 'image/png' },
      inputImages: [{ b64, mimeType: 'image/png' }, { b64, mimeType: 'image/png' }] })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      inputs: [
        { role: 'reference', ref: { artifactId: 'first' }, mediaKind: 'image' },
        { role: 'reference', ref: { artifactId: 'second' }, mediaKind: 'image' },
      ],
    }), { selection: { slotId: compareSlot } })
    expect(result.images[0]).toEqual({ b64, mimeType: 'image/png' })
  })

  it('submits a configured video job with frame roles and queries its status without a provider key', async () => {
    const submit = vi.fn().mockResolvedValue({ job: { jobId: 'clip', status: 'queued', submissionOutcome: 'not-dispatched', reasonCode: 'action-executed' } })
    const lookupSubmission = vi.fn().mockResolvedValue({ job: { jobId: 'clip' } })
    runtime({ artifacts: { uploadStream: async () => ({ artifactId: 'frame' }) },
      scenarioJobs: { submit, lookupSubmission, get: async () => ({ job: { scenarioType: 'video-generate', status: 'running', reasonCode: 'action-executed' } }) } })
    await refreshPromptOptimizerNimiModels()
    const service = createVideoService(new PreferenceService(new MemoryStorageProvider()))
    const id = await service.create({ clientSubmissionId: 'local-run', model: compareSlot, modelId: compareSlot, prompt: 'move', params: { duration: 5 },
      references: [{ role: 'first_frame', url: 'data:image/png;base64,AQ==' }] })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'video-generate',
      mode: 'i2v-first-frame',
      inputs: [{ role: 'first_frame', ref: { artifactId: 'frame' }, mediaKind: 'image' }],
      options: expect.objectContaining({ durationSeconds: 5 }),
    }), { selection: { slotId: compareSlot }, clientSubmissionId: 'local-run' })
    expect(id).toBe('clip')
    expect(await service.query(id)).toMatchObject({ status: 'running', error: undefined })
    expect((await service.lookupSubmission!('local-run')).id).toBe(id)
    expect(lookupSubmission).toHaveBeenCalledWith('local-run')
    expect(submit).toHaveBeenCalledTimes(1)
  })
})
