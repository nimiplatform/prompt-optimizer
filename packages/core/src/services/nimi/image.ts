import type { NimiAIConfigEffectiveSelection } from '@nimiplatform/sdk/ai'
import { renderBitmapToBlob } from '../image/input-normalizer'
import type { IImageProviderAdapter, ImageModel, ImageModelConfig } from '../image/types'
import { matchesNimiSelection, nimiConfigurations, requireNimiScope } from './session'
import { artifactBytes, bytesToBase64, decodeBase64, imageMime } from './media'
import { nimiProvider } from './text'

const imageParameters: ImageModel['parameterDefinitions'] = [
  ['size', 'size'], ['aspectRatio', 'aspect_ratio'], ['quality', 'quality'],
  ['negativePrompt', 'negativePrompt'], ['seed', 'seed'], ['outputFormat', 'outputFormat'],
].map(([name, label]) => ({ name, type: name === 'seed' ? 'integer' : 'string',
  labelKey: 'image.params.' + label + '.label', descriptionKey: 'image.params.' + label + '.description',
  ...(name === 'outputFormat' && { allowedValues: ['png', 'jpeg', 'webp', 'gif', 'svg'] }) }))

function model(id: string, name: string, slot?: NimiAIConfigEffectiveSelection): ImageModel {
  const profile = slot?.capabilityProfile
  const image = profile?.detail?.image
  const reference = profile?.inputRoles.find(item => item.role === 'reference' && item.mediaKind === 'image')
  const parameterDefinitions = imageParameters.filter(({ name }) => {
    if (!image) return true
    if (name === 'seed') return image.supportsSeed
    if (name === 'negativePrompt') return image.supportsNegativePrompt
    return !profile?.silentIgnoreFields.includes(name)
  }).map(parameter => {
    const options = parameter.name === 'size' ? image?.supportedSizes
      : parameter.name === 'aspectRatio' ? image?.supportedAspectRatios
      : parameter.name === 'outputFormat' ? image?.supportedOutputFormats
      : undefined
    return options?.length ? { ...parameter, allowedValues: [...options] } : parameter
  })
  return {
    id, name, providerId: 'nimi',
    capabilities: {
      text2image: !reference?.minItems,
      image2image: Boolean(reference && reference.carrierMode !== 'https_url_only'),
      multiImage: Boolean(reference && reference.carrierMode !== 'https_url_only' && reference.maxItems !== 1),
    },
    parameterDefinitions,
  }
}
export function nimiImageConfigs(): ImageModelConfig[] {
  return nimiConfigurations('image.generate').map(({ id, name, enabled, slot, selection }) => ({
    id, name, enabled, providerId: 'nimi', modelId: id, provider: nimiProvider,
    model: { ...model(id, name, slot), nimiSelection: selection }, connectionConfig: {},
  }))
}

export const nimiImageAdapter: IImageProviderAdapter = {
  getProvider: () => nimiProvider,
  getModels: () => nimiImageConfigs().map(config => config.model),
  async getModelsAsync() { return this.getModels() },
  buildDefaultModel: id => model(id, id),
  async generate(request, config) {
    const scope = requireNimiScope()
    const refs = request.inputImages?.length ? request.inputImages : request.inputImage ? [request.inputImage] : []
    const selected = nimiConfigurations('image.generate').find(item => item.id === config.modelId)
    if (!selected?.enabled) throw new Error('Choose an available image model with the Nimi button.')
    if (!config.model.nimiSelection || !matchesNimiSelection(config.model.nimiSelection, selected.selection)) {
      throw new Error('The image model changed. Review your selection and try again.')
    }
    const role = selected.slot.capabilityProfile?.inputRoles.find(item => item.role === 'reference' && item.mediaKind === 'image')
    if (refs.length && (!role || role.carrierMode === 'https_url_only')) throw new Error('This model cannot accept uploaded reference images.')
    if (role?.maxItems !== undefined && refs.length > role.maxItems) throw new Error('Maximum reference images for this model: ' + role.maxItems)
    const { outputMimeType, ...params } = { ...config.paramOverrides, ...request.paramOverrides }
    const allowed = new Set([...imageParameters.map(parameter => parameter.name), 'strength', 'style'])
    for (const name of Object.keys(params)) {
      if (!allowed.has(name)) throw new Error('Unsupported Nimi image parameter: ' + name)
    }
    const outputFormat = params.outputFormat
    if (outputFormat !== undefined && outputFormat !== 'png' && outputFormat !== 'jpeg' && outputFormat !== 'webp' && outputFormat !== 'gif' && outputFormat !== 'svg') {
      throw new Error('Unsupported Nimi image output format.')
    }
    // The workspace requests a PNG by default. An explicitly selected model output
    // format takes precedence, including formats with animation or vector content.
    if (outputMimeType !== undefined && outputMimeType !== 'image/png') throw new Error('Unsupported workspace image encoding.')
    const artifactIds: string[] = []
    for (const reference of refs) {
      scope.signal.throwIfAborted()
      const { artifactId } = await scope.client.ai.artifacts.uploadStream({
        mimeType: imageMime(reference.mimeType), body: decodeBase64(reference.b64),
        signal: scope.signal,
      })
      artifactIds.push(artifactId)
    }
    scope.signal.throwIfAborted()
    const { job: submitted } = await scope.client.ai.scenarioJobs.submit({
      type: 'image-generate', prompt: request.prompt,
      ...(request.count !== undefined && { n: request.count }),
      negativePrompt: String(params.negativePrompt ?? ''), size: String(params.size ?? ''),
      aspectRatio: String(params.aspectRatio ?? ''), quality: String(params.quality ?? ''), style: String(params.style ?? ''),
      ...(typeof params.seed === 'number' && { seed: params.seed }),
      ...(typeof params.strength === 'number' && { strength: params.strength }),
      ...(outputFormat && { outputFormat }),
      ...(artifactIds.length > 0 && {
        inputs: artifactIds.map(artifactId => ({
          role: 'reference' as const,
          ref: { artifactId },
          mediaKind: 'image' as const,
        })),
      }),
    }, { selection: selected.selection })
    scope.signal.throwIfAborted()
    let job = submitted
    if (['submitted', 'queued', 'running'].includes(job.status)) {
      const events = await scope.client.ai.scenarioJobs.subscribe(job.jobId)
      const cancel = () => { void events.cancel().catch(() => {}) }
      scope.signal.addEventListener('abort', cancel, { once: true })
      try {
        scope.signal.throwIfAborted()
        for await (const event of events) {
          scope.signal.throwIfAborted()
          if (!['submitted', 'queued', 'running'].includes(event.job.status)) break
        }
      } finally {
        scope.signal.removeEventListener('abort', cancel)
        await events.cancel()
      }
      scope.signal.throwIfAborted()
      job = (await scope.client.ai.scenarioJobs.get(job.jobId)).job
    }
    if (job.status !== 'completed') throw new Error(job.reasonDetail || job.reasonCode || job.status)
    const images = await Promise.all(job.artifacts.filter(artifact => artifact.mimeType.startsWith('image/')).map(async artifact => {
      const data = await artifactBytes(scope, artifact)
      if (outputFormat && data.mimeType !== 'image/' + (outputFormat === 'svg' ? 'svg+xml' : outputFormat)) {
        throw new Error('Nimi returned ' + data.mimeType + ' for the requested ' + outputFormat + ' image.')
      }
      if (!outputFormat && outputMimeType === 'image/png' && data.mimeType !== outputMimeType) {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data.bytes)], { type: data.mimeType }))
        try {
          const png = await renderBitmapToBlob(bitmap, bitmap.width, bitmap.height, outputMimeType)
          if (!png || png.type !== outputMimeType) throw new Error('Could not encode the generated image as PNG.')
          return { b64: bytesToBase64(new Uint8Array(await png.arrayBuffer())), mimeType: png.type }
        } finally { bitmap.close() }
      }
      return { b64: bytesToBase64(data.bytes), mimeType: data.mimeType }
    }))
    scope.signal.throwIfAborted()
    if (!images.length) throw new Error('The completed Nimi job returned no image.')
    return { images }
  },
}
