import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import VideoResultCard from '../../../../src/components/video-mode/VideoResultCard.vue'
import {
  createImageAdapterRegistry, createImageModelManager, createImageService, createModelManager,
  createTextAdapterRegistry, installPromptOptimizerNimi, MemoryStorageProvider, refreshPromptOptimizerNimiModels,
  type IImageStorageService,
} from '@prompt-optimizer/core'
import { createPreferenceServiceStub, createTestPinia } from '../../../utils/pinia-test-helpers'
import { useArenaSession } from '../../../../src/stores/session/useArenaSession'
import { getVideoService, useVideoCreateSession } from '../../../../src/stores/session/useVideoCreateSession'

async function setup() {
  const slots = [
    { slotId: 'review', capabilityContract: 'text.generate' },
    { slotId: 'image-compare', capabilityContract: 'image.generate' },
    { slotId: 'video', capabilityContract: 'video.generate' },
  ] as const
  let revision = '1'
  let localLoadoutRevision = '2'
  const uploadStream = vi.fn().mockResolvedValue({ artifactId: 'ref' })
  const streamTurn = vi.fn(async () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'delta', text: 'Boat' }
      yield { type: 'completed', finishReason: 'stop' }
    },
  }))
  const submit = vi.fn().mockResolvedValue({ job: { jobId: 'created', status: 'queued' } })
  const scope = {
    signal: new AbortController().signal,
    client: {
      ai: { artifacts: { uploadStream }, text: { streamTurn }, scenarioJobs: { submit } },
      aiConfig: { get: async ({ slotId }: { slotId: string }) => ({
        revision,
        effectiveSelections: [{
          capabilityContract: slots.find(s => s.slotId === slotId)!.capabilityContract,
          state: 'ready', localLoadoutRevision,
          resource: { oneofKind: 'local', local: { loadoutRef: 'local-' + slotId, label: 'Choice ' + revision } },
          capabilityProfile: {
            inputRoles: [{ role: 'reference', mediaKind: 'image', carrierMode: 'artifact_only' }],
          },
        }],
      }) },
    },
  }
  installPromptOptimizerNimi(() => scope as unknown as ReturnType<Parameters<typeof installPromptOptimizerNimi>[0]>, () => 'test-workspace')
  await refreshPromptOptimizerNimiModels(slots)
  const refresh = async (change: string) => {
    if (change === 'slot') revision = '3'
    if (change === 'local') localLoadoutRevision = '4'
    await refreshPromptOptimizerNimiModels(slots)
  }
  const storage = new MemoryStorageProvider()
  const imageAdapterRegistry = createImageAdapterRegistry()
  const imageModelManager = createImageModelManager(storage, imageAdapterRegistry)
  const preferenceService = createPreferenceServiceStub()
  const { pinia, services } = createTestPinia({
    preferenceService, modelManager: createModelManager(storage), textAdapterRegistry: createTextAdapterRegistry(),
    imageAdapterRegistry, imageModelManager, imageService: createImageService(imageModelManager, imageAdapterRegistry),
  })
  return { pinia, services, refresh, uploadStream, streamTurn, submit }
}

describe('Nimi submissions', () => {
  it('shows the model used for an older video after the same slot changes', async () => {
    const { pinia, refresh } = await setup()
    const video = useVideoCreateSession(pinia)
    await video.restoreSession()
    const [model] = await getVideoService().listModels()
    await video.submit(video.prepareRun(model, 'a', 'Pan to the boat'))
    await refresh('slot')
    const [current] = await getVideoService().listModels()
    const card = mount(VideoResultCard, { props: {
      group: 'a', run: video.state.runs[0], headerModelName: current.name,
      extension: false, querying: false, sourceLabel: 'Current', specs: '', status: 'queued', now: Date.now(),
    } })
    expect(card.text()).toContain('Choice 1')
    expect(card.text()).not.toContain(current.name)
    card.unmount()
  })

  it.each([
    ['text', 'review', 'slot'],
    ['image', 'image-compare', 'local'],
    ['image', 'image-compare', 'before-click'],
    ['text', 'review', 'unchanged'],
  ] as const)('respects the displayed Arena %s model %s (%s)', async (kind, modelId, change) => {
    const { pinia, services, refresh, uploadStream, streamTurn, submit } = await setup()
    const arena = useArenaSession(pinia)
    await arena.restoreSession()
    await arena.refreshConfigs()
    if (change === 'before-click') await refresh('slot')
    services.imageStorageService = {
      getImage: async () => {
        await refresh(change)
        return { data: 'AQ==', metadata: { mimeType: 'image/png' } }
      },
    } as unknown as IImageStorageService
    arena.state.prompt = 'Turn the boat around'
    arena.state.images = [{ id: 'boat', _type: 'image-ref' }]
    const contestant = arena.state.contestants[0]
    Object.assign(contestant, { kind, modelId, configKey: modelId })
    await arena.run(contestant.id)
    if (change === 'unchanged') {
      expect(streamTurn).toHaveBeenCalledWith(expect.objectContaining({
        selection: { slotId: 'review', expectedRevision: '1', expectedLocalLoadoutRef: 'local-review', expectedLocalLoadoutRevision: '2' },
      }))
      expect(arena.state.results[contestant.id].status).toBe('success')
      return
    }
    expect(uploadStream).not.toHaveBeenCalled()
    expect(streamTurn).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
    expect(arena.state.results[contestant.id].status).toBe('error')
  })

  it.each(['slot', 'local', 'unchanged'])('checks the confirmed video choice after saving the draft (%s)', async change => {
    const { pinia, services, refresh, submit } = await setup()
    const video = useVideoCreateSession(pinia)
    await video.restoreSession()
    const [model] = await getVideoService().listModels()
    const draft = video.prepareRun(model, 'a', 'Pan to the boat')
    if (change === 'slot') await refresh(change)
    vi.spyOn(services.preferenceService!, 'set').mockImplementationOnce(() => refresh(change))
    await video.submit(draft)
    expect(video.state.runs[0]).not.toHaveProperty('nimiSelection')
    if (change === 'unchanged') {
      expect(submit).toHaveBeenCalledWith(expect.anything(), {
        clientSubmissionId: draft.localId,
        selection: { slotId: 'video', expectedRevision: '1', expectedLocalLoadoutRef: 'local-video', expectedLocalLoadoutRevision: '2' },
      })
      expect(video.state.runs[0].status).toBe('queued')
    } else {
      expect(submit).not.toHaveBeenCalled()
      expect(video.state.runs[0]).toMatchObject({ status: 'failed', error: 'video.error.configChanged' })
    }
  })
})
