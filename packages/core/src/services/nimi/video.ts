import { assetBlob } from './storage'
import { hashText } from '../../utils/portable-crypto'
import type { NimiLocalAppScenarioJobSpec } from '@nimiplatform/sdk/app'
import type { VideoModelSummary } from '../video-model/manager'
import type { VideoService } from '../video/service'
import { MAX_STORED_VIDEO_REFERENCES, type VideoModelSpec, type VideoParamDefinition, type VideoTaskStatus } from '../video/types'
import { checkVideoInputCompatibility, inferVideoCapabilityMode } from '../video/params'
import { decodeBase64, imageMime } from './media'
import { editInNimi, matchesNimiSelection, nimiConfigurations, requireNimiScope } from './session'

const videoPath = (id: string) => 'prompt-optimizer/videos/' + hashText(id)

export async function readPromptOptimizerVideoAsset(relativePath: string): Promise<Blob> {
  // Older saved runs contain a scenario artifact ID. Refreshing the original
  // job adopts its result again and replaces that ID with its durable path.
  if (!/^prompt-optimizer\/videos\/[a-f0-9]{64}\.[a-z0-9]+$/.test(relativePath)) {
    throw new Error('Refresh the saved video to reopen its result.')
  }
  const scope = requireNimiScope()
  return assetBlob(await scope.client.storage.assets.read({ relativePath }), scope.signal)
}

export function nimiVideoSpecs(): VideoModelSpec[] {
  return nimiConfigurations('video.generate').map(({ id, name, slot }) => {
    const profile = slot.capabilityProfile
    const video = profile?.detail?.video
    const modes = video?.supportedModes
    const reference = profile?.inputRoles.find(input => input.mediaKind === 'image' && input.role === 'reference')
    const params: VideoParamDefinition[] = []
    const choices = (key: string, options?: readonly (number | string)[]) => {
      if (options?.length) {
        params.push({ key, labelKey: 'video.' + key, kind: 'enum', options, defaultValue: options[0] })
      }
    }
    choices('duration', video?.supportedDurationSeconds)
    choices('ratio', video?.supportedAspectRatios)
    choices('resolution', video?.supportedResolutions)
    return {
      id, name, providerId: 'nimi',
      capabilities: {
        text2video: modes ? modes.includes('t2v') : true,
        firstFrame: Boolean(modes?.includes('i2v-first-frame')),
        firstLastFrame: Boolean(modes?.includes('i2v-first-last')),
        maxReferenceImages: modes?.includes('i2v-reference') && reference
          ? Math.min(MAX_STORED_VIDEO_REFERENCES, reference.maxItems ?? MAX_STORED_VIDEO_REFERENCES) : 0,
        supportsCancel: true,
      },
      params, pricing: { estimate: () => null },
    }
  })
}

function videoConfig(id?: string) {
  const configs = nimiConfigurations('video.generate')
  const config = id ? configs.find(entry => entry.id === id) : configs[0]
  if (!config) throw new Error('video.error.configChanged')
  return config
}
function videoSummary({ id, name, enabled, selection }: ReturnType<typeof videoConfig>): VideoModelSummary {
  return { id, name, enabled, configured: enabled, keySource: 'none', modelId: id, baseURL: '', providerId: 'nimi', nimiSelection: selection }
}

const statuses = { submitted: 'queued', queued: 'queued', running: 'running', failed: 'failed', canceled: 'cancelled', timeout: 'expired', completed: 'succeeded' } as const satisfies Record<string, VideoTaskStatus>
export const nimiVideoService: VideoService = {
  async listModels() { return nimiConfigurations('video.generate').map(videoSummary) },
  async model(id) { return videoSummary(videoConfig(id)) },
  async getConfig(id) { return { ...videoSummary(videoConfig(id)), apiKey: '' } },
  async saveConfig() { editInNimi() }, async setEnabled() { editInNimi() }, async removeConfig() { editInNimi() },
  async testConnection(id) {
    const scope = requireNimiScope()
    const snapshot = await scope.client.aiConfig.get({ slotId: id })
    scope.signal.throwIfAborted()
    const slot = snapshot.effectiveSelections.find(selection => selection.capabilityContract === 'video.generate')
    if (slot?.state !== 'ready') throw new Error('Choose an available video model with the Nimi button.')
  },
  async create(input) {
    const scope = requireNimiScope()
    const config = videoConfig(input.modelId ?? input.configId)
    if (!config.enabled || (input.nimiSelection && !matchesNimiSelection(input.nimiSelection, config.selection))) {
      throw new Error('video.error.configChanged')
    }
    const spec = nimiVideoSpecs().find(item => item.id === config.id)!
    const mode = input.capabilityMode ?? inferVideoCapabilityMode(input.references)
    const compatibility = checkVideoInputCompatibility(spec, mode, input.references)
    if (!compatibility.compatible) throw new Error(compatibility.reasonKey)
    type VideoSpec = Extract<NimiLocalAppScenarioJobSpec, { type: 'video-generate' }>
    const inputs: Array<VideoSpec['inputs'][number]> = []
    const roleMap = { first_frame: 'first_frame', last_frame: 'last_frame', reference_image: 'reference' } as const
    for (const reference of input.references) {
      const match = /^data:([^;,]+);base64,(.+)$/s.exec(reference.url)
      if (match) {
        scope.signal.throwIfAborted()
        const { artifactId } = await scope.client.ai.artifacts.uploadStream({ mimeType: imageMime(match[1]), body: decodeBase64(match[2]), signal: scope.signal })
        inputs.push({ role: roleMap[reference.role], ref: { artifactId }, mediaKind: 'image' })
      } else {
        inputs.push({ role: roleMap[reference.role], ref: { httpsUrl: reference.url }, mediaKind: 'image' })
      }
    }
    scope.signal.throwIfAborted()
    const { job } = await scope.client.ai.scenarioJobs.submit({
      type: 'video-generate', prompt: input.prompt, negativePrompt: '', inputs,
      mode: mode === 'text2video' ? 't2v' : mode === 'references' ? 'i2v-reference' : inputs.length === 2 ? 'i2v-first-last' : 'i2v-first-frame',
      options: { resolution: String(input.params.resolution ?? ''), ratio: String(input.params.ratio ?? ''),
        ...(typeof input.params.duration === 'number' && { durationSeconds: input.params.duration }) },
    }, { selection: config.selection, ...(input.clientSubmissionId && { clientSubmissionId: input.clientSubmissionId }) })
    scope.signal.throwIfAborted()
    // A submitted/queued Runtime job legitimately has not dispatched to its
    // provider yet. Its stable ID is needed for every later status lookup.
    return job.jobId
  },
  async lookupSubmission(clientSubmissionId) {
    const scope = requireNimiScope()
    const { job } = await scope.client.ai.scenarioJobs.lookupSubmission(clientSubmissionId)
    scope.signal.throwIfAborted()
    return this.query(job.jobId)
  },
  async query(id) {
    const scope = requireNimiScope()
    const { job } = await scope.client.ai.scenarioJobs.get(id)
    scope.signal.throwIfAborted()
    if (job.scenarioType !== 'video-generate') throw new Error('The selected Nimi job is not a video generation.')
    if (job.status !== 'completed') {
      const status = statuses[job.status]
      const error = status === 'failed' || status === 'expired' ? job.reasonDetail || job.reasonCode : undefined
      return { id, status, error }
    }
    const artifact = job.artifacts.find(item => item.mimeType.startsWith('video/'))
    if (!artifact) throw new Error('The completed Nimi job returned no video.')
    const adopted = await scope.client.storage.assets.adoptArtifact({ artifactId: artifact.artifactId,
      relativePath: videoPath(artifact.artifactId), overwrite: true })
    scope.signal.throwIfAborted()
    return { id, status: 'succeeded', videoAssetId: adopted.relativePath }
  },
  async cancel(id) {
    const scope = requireNimiScope()
    const { job } = await scope.client.ai.scenarioJobs.cancel(id)
    scope.signal.throwIfAborted()
    if (job.status !== 'canceled') throw new Error(job.reasonDetail || job.reasonCode || 'Nimi has not confirmed cancellation.')
  },
}
