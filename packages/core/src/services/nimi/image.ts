import type { NimiAIConfigEffectiveSelection } from '@nimiplatform/sdk/ai'
import { renderBitmapToBlob } from '../image/input-normalizer'
import type { IImageProviderAdapter, ImageModel, ImageModelConfig } from '../image/types'
import { matchesNimiSelection, nimiConfigurations, requireNimiScope } from './session'
import { artifactBytes, bytesToBase64, decodeBase64, imageMime } from './media'
import { nimiProvider } from './text'

type NimiImageOutputFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'svg'

const IMAGE_OUTPUT_FORMATS = new Set<string>(['png', 'jpeg', 'webp', 'gif', 'svg'])

function isImageOutputFormat(value: string): value is NimiImageOutputFormat {
  return IMAGE_OUTPUT_FORMATS.has(value)
}

function parsePixelSize(value: string): { width: number; height: number } | null {
  const match = /^(\d+)\s*[xX]\s*(\d+)$/.exec(value.trim())
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null
  return { width, height }
}

function parseAspectRatio(value: string): { w: number; h: number } | null {
  const match = /^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/.exec(value.trim())
  if (!match) return null
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
  return { w, h }
}

function aspectRatioToAlignedSize(aspect: { w: number; h: number }): string {
  const align64 = (value: number) => Math.min(4096, Math.max(64, Math.round(value / 64) * 64))
  if (aspect.w >= aspect.h) {
    const width = 1024
    const height = align64((width * aspect.h) / aspect.w)
    return `${width}x${height}`
  }
  const height = 1024
  const width = align64((height * aspect.w) / aspect.h)
  return `${width}x${height}`
}

function selectClosestPixelSize(targetRatio: number, supportedSizes: readonly string[]): string | null {
  let best: { value: string; ratioDiff: number; sizeDiff: number } | null = null
  for (const raw of supportedSizes) {
    const parsed = parsePixelSize(raw)
    if (!parsed) continue
    const ratioDiff = Math.abs(Math.log(parsed.width / parsed.height / targetRatio))
    const sizeDiff = Math.abs(Math.max(parsed.width, parsed.height) - 1024)
    if (
      !best ||
      ratioDiff < best.ratioDiff - 1e-9 ||
      (Math.abs(ratioDiff - best.ratioDiff) <= 1e-9 && sizeDiff < best.sizeDiff)
    ) {
      best = { value: raw, ratioDiff, sizeDiff }
    }
  }
  return best?.value ?? null
}

function resolveRequestedSize(requestedSize: string, supportedSizes: readonly string[]): string {
  if (!requestedSize) return ''
  if (supportedSizes.length === 0 || supportedSizes.includes(requestedSize)) return requestedSize
  const parsed = parsePixelSize(requestedSize)
  if (!parsed) return ''
  return selectClosestPixelSize(parsed.width / parsed.height, supportedSizes) ?? ''
}

function getCapabilityProfile(slot?: NimiAIConfigEffectiveSelection) {
  if (!slot) return undefined
  if (slot.capabilityProfile) return slot.capabilityProfile
  const resource = slot.resource
  if (!resource) return undefined
  if (resource.oneofKind === 'local') return resource.local.capabilityProfile
  if (resource.oneofKind === 'cloud') return resource.cloud.target.capabilityProfile
  if (resource.oneofKind === 'external') return resource.external.target.capabilityProfile
  return undefined
}

function resolveNimiImageOptions(
  params: Record<string, unknown>,
  rawOutputFormat: NimiImageOutputFormat | undefined,
  slot?: NimiAIConfigEffectiveSelection,
) {
  const isLocalRoute = slot?.resource?.oneofKind === 'local'
  const imageProfile = getCapabilityProfile(slot)?.detail?.image
  const supportedSizes = imageProfile?.supportedSizes ?? []
  const supportedAspectRatios = imageProfile?.supportedAspectRatios ?? []
  const supportedOutputFormats = imageProfile?.supportedOutputFormats ?? []

  const rawAspect = String(params.aspectRatio ?? '').trim()
  const requestedAspect = rawAspect.toLowerCase() === 'auto' ? '' : rawAspect
  const requestedSize = String(params.size ?? '').trim()

  let aspectRatio = ''
  let size = resolveRequestedSize(requestedSize, supportedSizes)

  if (requestedAspect) {
    const aspectSupported = imageProfile ? supportedAspectRatios.includes(requestedAspect) : !isLocalRoute
    if (aspectSupported) {
      aspectRatio = requestedAspect
    } else {
      const parsedAspect = parseAspectRatio(requestedAspect)
      if (parsedAspect) {
        const closest = selectClosestPixelSize(parsedAspect.w / parsedAspect.h, supportedSizes)
        if (closest) {
          size = closest
        } else if (supportedSizes.length === 0) {
          size = aspectRatioToAlignedSize(parsedAspect)
        }
      }
    }
  }

  const negativePrompt = imageProfile?.supportsNegativePrompt === false ? '' : String(params.negativePrompt ?? '').trim()
  const quality = isLocalRoute ? '' : String(params.quality ?? '').trim()
  const style = isLocalRoute ? '' : String(params.style ?? '').trim()

  const requestedFormat = (rawOutputFormat ?? '').trim().toLowerCase()
  let outputFormat: NimiImageOutputFormat | undefined
  if (requestedFormat) {
    if (supportedOutputFormats.length > 0) {
      if (supportedOutputFormats.includes(requestedFormat) && isImageOutputFormat(requestedFormat)) {
        outputFormat = requestedFormat
      } else {
        const fallback = supportedOutputFormats.includes('png')
          ? 'png'
          : supportedOutputFormats.find(isImageOutputFormat)
        if (fallback) outputFormat = fallback
      }
    } else if (isLocalRoute && requestedFormat !== 'png') {
      outputFormat = 'png'
    } else if (isImageOutputFormat(requestedFormat)) {
      outputFormat = requestedFormat
    }
  }

  const seed = typeof params.seed === 'number' && imageProfile?.supportsSeed !== false ? params.seed : undefined
  const strength = typeof params.strength === 'number' && imageProfile?.supportsStrength !== false ? params.strength : undefined

  return { negativePrompt, size, aspectRatio, quality, style, outputFormat, seed, strength }
}

const imageParameters: ImageModel['parameterDefinitions'] = [
  ['size', 'size'], ['aspectRatio', 'aspect_ratio'], ['quality', 'quality'],
  ['negativePrompt', 'negativePrompt'], ['seed', 'seed'], ['outputFormat', 'outputFormat'],
].map(([name, label]) => ({ name, type: name === 'seed' ? 'integer' : 'string',
  labelKey: 'image.params.' + label + '.label', descriptionKey: 'image.params.' + label + '.description',
  ...(name === 'outputFormat' && { allowedValues: ['png', 'jpeg', 'webp', 'gif', 'svg'] }) }))

function model(id: string, name: string, slot?: NimiAIConfigEffectiveSelection): ImageModel {
  const isLocal = slot?.resource?.oneofKind === 'local'
  const profile = getCapabilityProfile(slot)
  const image = profile?.detail?.image
  const reference = profile?.inputRoles.find(item => item.role === 'reference' && item.mediaKind === 'image')
  const parameterDefinitions = imageParameters.filter(({ name }) => {
    if (isLocal && name === 'quality') return false
    if (!image) return true
    if (name === 'seed') return image.supportsSeed !== false
    if (name === 'negativePrompt') return image.supportsNegativePrompt !== false
    return !profile?.silentIgnoreFields.includes(name)
  }).map(parameter => {
    const options = parameter.name === 'size' ? image?.supportedSizes
      : parameter.name === 'aspectRatio' ? image?.supportedAspectRatios
      : parameter.name === 'outputFormat'
        ? (image?.supportedOutputFormats?.length ? image.supportedOutputFormats : isLocal ? ['png'] : undefined)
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
    const rawOutputFormat = params.outputFormat
    if (rawOutputFormat !== undefined && rawOutputFormat !== 'png' && rawOutputFormat !== 'jpeg' && rawOutputFormat !== 'webp' && rawOutputFormat !== 'gif' && rawOutputFormat !== 'svg') {
      throw new Error('Unsupported Nimi image output format.')
    }
    // The workspace requests a PNG by default. An explicitly selected model output
    // format takes precedence, including formats with animation or vector content.
    if (outputMimeType !== undefined && outputMimeType !== 'image/png') throw new Error('Unsupported workspace image encoding.')
    const resolved = resolveNimiImageOptions(params, rawOutputFormat, selected.slot)
    const outputFormat = resolved.outputFormat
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
      negativePrompt: resolved.negativePrompt, size: resolved.size,
      aspectRatio: resolved.aspectRatio, quality: resolved.quality, style: resolved.style,
      ...(resolved.seed !== undefined && { seed: resolved.seed }),
      ...(resolved.strength !== undefined && { strength: resolved.strength }),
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
