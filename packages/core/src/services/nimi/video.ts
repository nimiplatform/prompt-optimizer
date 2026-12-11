import { assetBlob } from './storage'
import { hashText } from '../../utils/portable-crypto'
import type { NimiLocalAppScenarioJobSpec } from '@nimiplatform/sdk/app'
import type { VideoModelSummary } from '../video-model/manager'
import type { VideoService } from '../video/service'
import type { VideoModelSpec, VideoTaskStatus } from '../video/types'
import { checkVideoInputCompatibility, inferVideoCapabilityMode } from '../video/params'
import { decodeBase64, imageMime } from './media'
import { editInNimi, nimiConfigurations, requireNimiScope } from './session'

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
  return nimiConfigurations('video.generate').map(({ id, name }) => ({
    id, name, providerId: 'nimi',
    capabilities: { text2video: true, firstFrame: true, firstLastFrame: true, maxReferenceImages: 9, supportsCancel: true },
    params: [
      { key: 'duration', labelKey: 'video.duration', kind: 'int-range', min: 1, max: 60, step: 1, defaultValue: 5 },
      { key: 'ratio', labelKey: 'video.ratio', kind: 'enum', options: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'], defaultValue: '16:9' },
      { key: 'resolution', labelKey: 'video.resolution', kind: 'enum', options: ['480p', '720p', '1080p'], defaultValue: '720p' },
    ], pricing: { estimate: () => null },
  }))
}
function videoConfigs(): VideoModelSummary[] {
  return nimiConfigurations('video.generate').map(({ id, name, enabled }) => ({
    id, name, enabled, configured: enabled, keySource: 'none', modelId: id, baseURL: '', providerId: 'nimi',
  }))
}
function videoConfig(id?: string) {
  const configs = videoConfigs()
  const config = id ? configs.find(entry => entry.id === id) : configs[0]
  if (!config) throw new Error('Select a Nimi configuration for video generation.')
  return config
}

const statuses = { submitted: 'queued', queued: 'queued', running: 'running', failed: 'failed', canceled: 'cancelled', timeout: 'expired', completed: 'succeeded' } as const satisfies Record<string, VideoTaskStatus>
export const nimiVideoService: VideoService = {
  async listModels() { return videoConfigs() },
  async model(id) { return videoConfig(id) },
  async getConfig(id) { return { ...videoConfig(id), apiKey: '' } },
  async saveConfig() { editInNimi() }, async setEnabled() { editInNimi() }, async removeConfig() { editInNimi() },
  async testConnection(id) {
    const scope = requireNimiScope()
    const snapshot = await scope.client.aiConfig.get({ slotId: id })
    scope.signal.throwIfAborted()
    const slot = snapshot.effectiveSelections.find(selection => selection.capabilityContract === 'video.generate')
    if (slot?.state !== 'ready') throw new Error(slot?.reasons.join(', ') || 'Configure video generation in Nimi.')
  },
  async create(input) {
    const scope = requireNimiScope()
    const config = videoConfig(input.modelId ?? input.configId)
    if (!config.enabled) throw new Error('Configure video generation in Nimi.')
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
    }, { selection: { slotId: config.id }, ...(input.clientSubmissionId && { clientSubmissionId: input.clientSubmissionId }) })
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
