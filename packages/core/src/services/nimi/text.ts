import type { NimiAppScope } from '@nimiplatform/app-shell'
import type { NimiAIConfigEffectiveSelection, NimiAppAIConfigSelection } from '@nimiplatform/sdk/ai'
import type {
  NimiLocalAppFunctionTool,
  NimiLocalAppTextMessage,
  NimiLocalAppTextPart,
  NimiLocalAppTextTurnItem,
  NimiLocalAppTextTurnSpecInput,
} from '@nimiplatform/sdk/app'
import type { ITextProviderAdapter, TextModel, Message, ToolDefinition, ToolCall, LLMResponse, StreamHandlers, ImageUnderstandingRequest, VideoUnderstandingRequest } from '../llm/types'
import type { TextModelConfig } from '../model/types'
import { matchesNimiSelection, nimiConfigurations, requireNimiScope } from './session'
import { imageMime, decodeBase64 } from './media'

export const nimiProvider = { id: 'nimi', name: 'Nimi', defaultBaseURL: '', requiresApiKey: false, supportsDynamicModels: true }

const textParameters: TextModel['parameterDefinitions'] = [
  ['temperature', 'temperature', 'number'], ['topP', 'top_p', 'number'], ['topK', 'top_k', 'integer'],
  ['maxTokens', 'max_tokens', 'integer'], ['presencePenalty', 'presence_penalty', 'number'],
  ['frequencyPenalty', 'frequency_penalty', 'number'], ['seed', 'seed', 'integer'],
].map(([name, label, type]) => ({ name, type: type as 'integer' | 'number',
  labelKey: 'params.' + label + '.label', descriptionKey: 'params.' + label + '.description' }))

function model(id: string, name: string, slot?: NimiAIConfigEffectiveSelection): TextModel {
  const profile = slot?.capabilityProfile
  const text = profile?.detail?.text
  return {
    id, name, providerId: 'nimi',
    capabilities: {
      supportsTools: Boolean(text?.toolUse?.supportsSingleCall),
      supportsReasoning: Boolean(text?.reasoning),
      maxContextLength: profile?.contextWindowTokens,
    },
    parameterDefinitions: textParameters,
  }
}

export function nimiTextConfigs(): TextModelConfig[] {
  return nimiConfigurations('text.generate').map(({ id, name, enabled, slot, selection }) => ({
    id, name, enabled, providerId: 'nimi', modelId: id, providerMeta: nimiProvider,
    modelMeta: { ...model(id, name, slot), nimiSelection: selection }, connectionConfig: {},
  }))
}

function projectMessages(messages: Message[]): NimiLocalAppTextMessage[] {
  const names = new Map<string, string>()
  return messages.map(message => {
    if (message.role === 'tool') {
      const id = message.tool_call_id
      const name = id && names.get(id)
      if (!id || !name) throw new Error('Tool result has no matching call.')
      return { role: 'assistant', text: '', turnItems: [{ type: 'tool-result', toolResult: {
        toolCallId: id, toolName: name, result: message.content,
      } }] }
    }
    if (message.tool_calls?.length) {
      const items: NimiLocalAppTextTurnItem[] = message.content ? [{ type: 'output', output: { type: 'text', text: message.content } }] : []
      for (const call of message.tool_calls) {
        names.set(call.id, call.function.name)
        items.push({ type: 'output', output: { type: 'tool-call', toolCall: {
          id: call.id, name: call.function.name, arguments: JSON.parse(call.function.arguments),
        } } })
      }
      return { role: 'assistant', text: '', turnItems: items }
    }
    return { role: message.role, text: message.content }
  })
}

function textSpec(config: TextModelConfig, messages: readonly NimiLocalAppTextMessage[], tools?: ToolDefinition[]): NimiLocalAppTextTurnSpecInput {
  const parameters = config.paramOverrides ?? {}
  const aliases: Record<string, string> = { top_p: 'topP', top_k: 'topK', max_tokens: 'maxTokens', presence_penalty: 'presencePenalty', frequency_penalty: 'frequencyPenalty' }
  const values: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(parameters)) {
    const name = aliases[key] ?? key
    if (!['temperature', 'topP', 'topK', 'maxTokens', 'presencePenalty', 'frequencyPenalty', 'stop', 'seed'].includes(name)) {
      throw new Error('Unsupported Nimi text parameter: ' + key)
    }
    values[name] = value
  }
  return {
    ...values,
    messages,
    ...(tools?.length && { tools: tools.map(({ function: fn }): NimiLocalAppFunctionTool => ({
      type: 'function', name: fn.name, ...(fn.description && { description: fn.description }),
      inputSchema: (fn.parameters ?? { type: 'object', properties: {} }) as NimiLocalAppFunctionTool['inputSchema'],
    })) }),
  }
}

function slotSelection(config: TextModelConfig) {
  const selected = nimiConfigurations('text.generate').find(item => item.id === config.modelMeta.id)
  if (!selected?.enabled) throw new Error('Choose an available text model with the Nimi button.')
  if (!config.modelMeta.nimiSelection || !matchesNimiSelection(config.modelMeta.nimiSelection, selected.selection)) {
    throw new Error('The text model changed. Review your selection and try again.')
  }
  return selected.selection
}

function toolCall(id: string, name: string, args: unknown): ToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

function checkFinish(reason: string): void {
  if (reason === 'content-filter' || reason === 'length') throw new Error('Nimi stopped before the response was complete (' + reason + ').')
}

function usage(value: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedInputTokens?: number } | undefined) {
  return value ? { inputTokens: value.promptTokens ?? null, outputTokens: value.completionTokens ?? null,
    cachedInputTokens: value.cachedInputTokens ?? null, totalTokens: value.totalTokens ?? null } : undefined
}

async function execute(scope: NimiAppScope, spec: NimiLocalAppTextTurnSpecInput, selection: NimiAppAIConfigSelection): Promise<LLMResponse> {
  scope.signal.throwIfAborted()
  const { output } = await scope.client.ai.scenario.execute(
    { type: 'text-generate', ...spec },
    { signal: scope.signal, selection },
  )
  scope.signal.throwIfAborted()
  if (output.type !== 'text-generate') throw new Error('Nimi returned a different result type.')
  checkFinish(output.finishReason)
  const response: LLMResponse = { content: '', metadata: { finishReason: output.finishReason, usage: usage(output.usage) } }
  for (const item of output.items) {
    if (item.type === 'text') response.content += item.text
    if (item.type === 'reasoning-summary') response.reasoning = (response.reasoning ?? '') + item.text
    if (item.type === 'tool-call') (response.toolCalls ??= []).push(toolCall(item.toolCall.id, item.toolCall.name, item.toolCall.arguments))
  }
  return response
}

async function stream(
  scope: NimiAppScope,
  spec: NimiLocalAppTextTurnSpecInput,
  selection: NimiAppAIConfigSelection,
  callbacks: StreamHandlers,
) {
  const signal = callbacks.signal ? AbortSignal.any([scope.signal, callbacks.signal]) : scope.signal
  signal.throwIfAborted()
  const events = await scope.client.ai.text.streamTurn({
    ...spec,
    selection,
  })
  const cancel = () => { void events.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) { await events.cancel(); signal.throwIfAborted() }
    const response: LLMResponse = { content: '' }
    for await (const event of events) {
      signal.throwIfAborted()
      if (event.type === 'delta') { response.content += event.text; callbacks.onToken(event.text) }
      if (event.type === 'reasoning-summary') {
        response.reasoning = (response.reasoning ?? '') + event.text
        callbacks.onReasoningToken?.(event.text)
      }
      if (event.type === 'tool-call') {
        const call = toolCall(event.toolCall.id, event.toolCall.name, event.toolCall.arguments)
        ;(response.toolCalls ??= []).push(call)
      }
      if (event.type === 'failed') throw new Error([event.reasonCode, event.actionHint].filter(Boolean).join(' · '))
      if (event.type === 'completed') {
        checkFinish(event.finishReason)
        response.metadata = { finishReason: event.finishReason, usage: usage(event.usage) }
      }
    }
    signal.throwIfAborted()
    if (!response.metadata) throw new Error('Nimi stream ended without a completed response.')
    for (const call of response.toolCalls ?? []) callbacks.onToolCall?.(call)
    await callbacks.onComplete(response)
  } finally { signal.removeEventListener('abort', cancel) }
}

async function imageInput(scope: NimiAppScope, request: ImageUnderstandingRequest, config: TextModelConfig, signal: AbortSignal): Promise<NimiLocalAppTextTurnSpecInput> {
  const parts: NimiLocalAppTextPart[] = [{ type: 'text', text: request.userPrompt }]
  for (const image of request.images) {
    signal.throwIfAborted()
    const mediaType = imageMime(image.mimeType)
    const { artifactId } = await scope.client.ai.artifacts.uploadStream({ mimeType: mediaType, body: decodeBase64(image.b64), signal })
    parts.push({ type: 'artifact-ref', mediaType, artifactId })
  }
  signal.throwIfAborted()
  const messages: NimiLocalAppTextMessage[] = []
  if (request.systemPrompt) messages.push({ role: 'system', text: request.systemPrompt })
  messages.push({ role: 'user', text: '', parts })
  return {
    ...textSpec({ ...config, paramOverrides: { ...config.paramOverrides, ...request.paramOverrides } }, messages),
    ...(request.responseMimeType === 'application/json' && { responseFormat: { type: 'json-object' as const } }),
  }
}

async function understandVideo(request: VideoUnderstandingRequest, config: TextModelConfig) {
  const scope = requireNimiScope()
  const selection = slotSelection(config)
  let bytes: Uint8Array
  if (request.video.kind === 'inline') {
    if (request.video.mimeType !== 'video/mp4') throw new Error('Nimi video understanding requires an MP4 file.')
    bytes = decodeBase64(request.video.data)
  } else {
    const url = new URL(request.video.url)
    if (url.protocol !== 'https:') throw new Error('Use an HTTPS video URL.')
    const result = await fetch(url, { credentials: 'omit', signal: scope.signal })
    if (!result.ok) throw new Error('Could not read the video (' + result.status + ').')
    const blob = await result.blob()
    if (blob.type.split(';')[0] !== 'video/mp4') throw new Error('Nimi video understanding requires an MP4 file.')
    bytes = new Uint8Array(await blob.arrayBuffer())
  }
  scope.signal.throwIfAborted()
  const { artifactId } = await scope.client.ai.artifacts.uploadStream({ body: bytes, mimeType: 'video/mp4', signal: scope.signal })
  return execute(scope, textSpec(config, [{ role: 'user', text: '', parts: [
    { type: 'text', text: request.prompt }, { type: 'artifact-ref', artifactId, mediaType: 'video/mp4' },
  ] }]), selection)
}

export const nimiTextAdapter: ITextProviderAdapter = {
  getProvider: () => nimiProvider,
  getModels: () => nimiTextConfigs().map(config => config.modelMeta),
  async getModelsAsync() { return this.getModels() },
  buildDefaultModel: id => model(id, id),
  sendMessage: (messages, config) => execute(requireNimiScope(), textSpec(config, projectMessages(messages)), slotSelection(config)),
  sendMessageStream: (messages, config, callbacks) => stream(requireNimiScope(), textSpec(config, projectMessages(messages)), slotSelection(config), callbacks),
  sendMessageStreamWithTools: (messages, config, tools, callbacks) => stream(requireNimiScope(), textSpec(config, projectMessages(messages), tools), slotSelection(config), callbacks),
  sendVideoUnderstanding: understandVideo,
  async sendImageUnderstanding(request, config) {
    const scope = requireNimiScope()
    const selection = slotSelection(config)
    return execute(scope, await imageInput(scope, request, config, scope.signal), selection)
  },
  async sendImageUnderstandingStream(request, config, callbacks) {
    const scope = requireNimiScope()
    const signal = callbacks.signal ? AbortSignal.any([scope.signal, callbacks.signal]) : scope.signal
    const selection = slotSelection(config)
    await stream(scope, await imageInput(scope, request, config, signal), selection, callbacks)
  },
}
