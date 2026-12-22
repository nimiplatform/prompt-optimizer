import { describe, expect, it, vi } from 'vitest'
import type { NimiAppScope } from '@nimiplatform/app-shell'
import type { NimiAIConfigEffectiveSelection } from '@nimiplatform/sdk/ai'
import { installPromptOptimizerNimi, refreshPromptOptimizerNimiModels } from '../../../src/services/nimi/session'
import { nimiImageConfigs } from '../../../src/services/nimi/image'
import { createImageModelManager } from '../../../src/services/image-model/manager'
import { createImageAdapterRegistry } from '../../../src/services/image/adapters/registry'
import { createImageService } from '../../../src/services/image/service'
import { MemoryStorageProvider } from '../../../src/services/storage/memoryStorageProvider'

const PNG_BYTES = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
const JPEG_BYTES = Uint8Array.of(255, 216, 255, 224)

const SLOTS = [{ slotId: 'image', capabilityContract: 'image.generate', label: 'Image' }] as const

function setupSelection(effectiveSelection: NimiAIConfigEffectiveSelection, returnedMime = 'image/png') {
  const bytes = returnedMime === 'image/jpeg' ? JPEG_BYTES : PNG_BYTES
  const submit = vi.fn().mockResolvedValue({
    job: {
      jobId: 'job-1',
      status: 'completed',
      artifacts: [{ artifactId: 'out-1', mimeType: returnedMime, bytes }],
    },
  })
  const scope = {
    signal: new AbortController().signal,
    viewKey: 'test',
    client: {
      ai: {
        artifacts: { uploadStream: vi.fn(), read: vi.fn() },
        scenarioJobs: { submit },
      },
      aiConfig: {
        get: async () => ({
          revision: '1',
          effectiveSelections: [effectiveSelection],
        }),
      },
    },
  } as unknown as NimiAppScope
  installPromptOptimizerNimi(() => scope, () => 'test-workspace')
  return { submit }
}

const localSdSelection: NimiAIConfigEffectiveSelection = {
  capabilityContract: 'image.generate',
  state: 'ready',
  localLoadoutRevision: '5',
  reasons: [],
  resource: {
    oneofKind: 'local',
    local: {
      loadoutRef: 'qwen-image-21-q4',
      label: 'Qwen Image 21 Local · Q4',
      capabilityContract: 'image.generate',
      implementation: { implementationId: 'sdcpp', driverId: 'stable-diffusion', driverDialect: 'sdcpp' },
      implementationSupportedFeatures: [],
      configuredFeatures: [],
      state: 'ready',
      reasons: [],
    },
  },
  capabilityProfile: {
    wireDialect: 'stable-diffusion',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'image',
      image: {
        supportedBackgrounds: [],
        supportedControlTypes: [],
        supportedOutputFormats: ['png'],
        supportedSizes: [],
        supportedAspectRatios: [],
        supportsNegativePrompt: true,
        supportsSeed: true,
        supportsStrength: true,
        supportedScales: [],
      },
    },
  },
}

const geminiCloudSelection: NimiAIConfigEffectiveSelection = {
  capabilityContract: 'image.generate',
  state: 'ready',
  reasons: [],
  resource: {
    oneofKind: 'cloud',
    cloud: {
      connector: { connectorRef: 'gemini', label: 'Gemini', provider: 'google', state: 'ready', reasons: [] },
      target: {
        connectorRef: 'gemini',
        label: 'gemini-nano-banana-3',
        capabilityContract: 'image.generate',
        target: { provider: 'google', modelId: 'gemini-nano-banana-3', wireDialect: 'gemini.images', targetSource: 'catalog' },
        supportedFeatures: [],
        state: 'ready',
        reasons: [],
      },
    },
  },
  capabilityProfile: {
    wireDialect: 'gemini.images',
    inputRoles: [],
    silentIgnoreFields: [],
    detail: {
      oneofKind: 'image',
      image: {
        supportedBackgrounds: [],
        supportedControlTypes: [],
        supportedOutputFormats: ['png', 'jpeg', 'svg'],
        supportedSizes: ['1K', '2K', '4K', '8K'],
        supportedAspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
        supportsNegativePrompt: false,
        supportsSeed: true,
        supportsStrength: false,
        supportedScales: [],
      },
    },
  },
}

describe('Nimi image parameter compatibility', () => {
  it('omits aspectRatio, style, quality, and outputFormat on default Local SD calls and preserves explicit pixel sizes', async () => {
    const { submit } = setupSelection(localSdSelection)
    await refreshPromptOptimizerNimiModels(SLOTS)

    const [config] = nimiImageConfigs()
    expect(config.model.parameterDefinitions.map(p => p.name)).not.toContain('quality')
    expect(config.model.parameterDefinitions.find(p => p.name === 'outputFormat')?.allowedValues).toEqual(['png'])

    const registry = createImageAdapterRegistry()
    const service = createImageService(createImageModelManager(new MemoryStorageProvider(), registry), registry)

    await service.generateText2Image({ prompt: 'a misty mountain', configId: 'image' })
    expect(submit).toHaveBeenLastCalledWith(
      {
        type: 'image-generate',
        prompt: 'a misty mountain',
        negativePrompt: '',
        size: '',
        aspectRatio: '',
        quality: '',
        style: '',
      },
      {
        selection: {
          slotId: 'image',
          expectedRevision: '1',
          expectedLocalLoadoutRef: 'qwen-image-21-q4',
          expectedLocalLoadoutRevision: '5',
        },
      },
    )

    await service.generateText2Image({
      prompt: 'a misty mountain',
      configId: 'image',
      paramOverrides: { size: '768x768', negativePrompt: 'blurry' },
    })
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        size: '768x768',
        aspectRatio: '',
        negativePrompt: 'blurry',
      }),
      expect.anything(),
    )
  })

  it('translates free-form aspectRatio on Local SD to 64-aligned WxH, strips quality/style, and falls back unsupported outputFormat to png', async () => {
    const { submit } = setupSelection(localSdSelection)
    await refreshPromptOptimizerNimiModels(SLOTS)

    const registry = createImageAdapterRegistry()
    const service = createImageService(createImageModelManager(new MemoryStorageProvider(), registry), registry)

    for (const [ratio, expectedSize] of [
      ['1:1', '1024x1024'],
      ['16:9', '1024x576'],
      ['9:16', '576x1024'],
      ['4:3', '1024x768'],
      ['3:4', '768x1024'],
    ] as const) {
      const result = await service.generateText2Image({
        prompt: 'a forest path',
        configId: 'image',
        paramOverrides: {
          aspectRatio: ratio,
          quality: 'hd',
          style: 'vivid',
          outputFormat: 'webp',
          negativePrompt: 'lowres',
        },
      })
      expect(submit).toHaveBeenLastCalledWith(
        expect.objectContaining({
          aspectRatio: '',
          size: expectedSize,
          quality: '',
          style: '',
          outputFormat: 'png',
          negativePrompt: 'lowres',
        }),
        expect.anything(),
      )
      expect(result.images[0]?.mimeType).toBe('image/png')
    }
  })

  it('preserves supported cloud options, omits unsupported negativePrompt, and falls back unsupported outputFormat', async () => {
    const { submit } = setupSelection(geminiCloudSelection)
    await refreshPromptOptimizerNimiModels(SLOTS)

    const [config] = nimiImageConfigs()
    expect(config.model.parameterDefinitions.map(p => p.name)).not.toContain('negativePrompt')
    expect(config.model.parameterDefinitions.find(p => p.name === 'aspectRatio')?.allowedValues).toContain('16:9')

    const registry = createImageAdapterRegistry()
    const service = createImageService(createImageModelManager(new MemoryStorageProvider(), registry), registry)

    const fallbackResult = await service.generateText2Image({
      prompt: 'a coastal lighthouse',
      configId: 'image',
      paramOverrides: {
        aspectRatio: '16:9',
        size: '2K',
        quality: 'high',
        style: 'natural',
        negativePrompt: 'blurry, text',
        outputFormat: 'webp',
      },
    })
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        aspectRatio: '16:9',
        size: '2K',
        quality: 'high',
        style: 'natural',
        negativePrompt: '',
        outputFormat: 'png',
      }),
      { selection: { slotId: 'image', expectedRevision: '1' } },
    )
    expect(fallbackResult.images[0]?.mimeType).toBe('image/png')

    const { submit: jpegSubmit } = setupSelection(geminiCloudSelection, 'image/jpeg')
    await refreshPromptOptimizerNimiModels(SLOTS)
    const jpegResult = await service.generateText2Image({
      prompt: 'a coastal lighthouse',
      configId: 'image',
      paramOverrides: { aspectRatio: '1:1', outputFormat: 'jpeg' },
    })
    expect(jpegSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        aspectRatio: '1:1',
        outputFormat: 'jpeg',
      }),
      expect.anything(),
    )
    expect(jpegResult.images[0]?.mimeType).toBe('image/jpeg')
  })

  it('maps unsupported aspectRatio to the closest enumerated WxH size while preserving cloud quality and style', async () => {
    const openaiCloudSelection: NimiAIConfigEffectiveSelection = {
      ...geminiCloudSelection,
      capabilityProfile: {
        ...geminiCloudSelection.capabilityProfile!,
        detail: {
          oneofKind: 'image',
          image: {
            ...geminiCloudSelection.capabilityProfile!.detail!.image!,
            supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
            supportedAspectRatios: [],
            supportedOutputFormats: ['png', 'jpeg', 'webp'],
          },
        },
      },
    }
    const { submit } = setupSelection(openaiCloudSelection)
    await refreshPromptOptimizerNimiModels(SLOTS)

    const registry = createImageAdapterRegistry()
    const service = createImageService(createImageModelManager(new MemoryStorageProvider(), registry), registry)

    await service.generateText2Image({
      prompt: 'a vintage poster',
      configId: 'image',
      paramOverrides: { aspectRatio: '3:2', quality: 'high', style: 'vivid', negativePrompt: 'text' },
    })
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        aspectRatio: '',
        size: '1536x1024',
        quality: 'high',
        style: 'vivid',
        negativePrompt: '',
      }),
      expect.anything(),
    )
  })
})
