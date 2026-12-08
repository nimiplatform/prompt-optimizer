import type { NimiAppScope } from '@nimiplatform/app-shell'
import type { NimiAIConfigEffectiveSelection, NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai'

declare const __PROMPT_OPTIMIZER_NIMI__: boolean
let currentScope: (() => NimiAppScope | null) | undefined
let currentWorkspaceKey: (() => string | null) | undefined
let catalog: { scope: NimiAppScope; entries: readonly { slotId: string; snapshot: NimiAIConfigSnapshot }[] } | undefined
let refreshSequence = 0

export function isPromptOptimizerNimi(): boolean {
  return (typeof __PROMPT_OPTIMIZER_NIMI__ !== 'undefined' && __PROMPT_OPTIMIZER_NIMI__) || !!currentScope
}

export function installPromptOptimizerNimi(getScope: () => NimiAppScope | null, getWorkspaceKey?: () => string | null): void {
  currentScope = getScope
  currentWorkspaceKey = getWorkspaceKey
  catalog = undefined
}

export function requireNimiWorkspaceKey(): string {
  const key = currentWorkspaceKey ? currentWorkspaceKey() : requireNimiScope().viewKey
  if (!key) throw new Error('Sign in to Nimi to open this workspace.')
  return key
}

export function requireNimiScope(): NimiAppScope {
  const scope = currentScope?.()
  if (!scope) throw new Error('Connect to Nimi Home to run this task.')
  scope.signal.throwIfAborted()
  return scope
}

export async function refreshPromptOptimizerNimiModels(): Promise<readonly NimiAIConfigSnapshot[] | undefined> {
  const scope = requireNimiScope()
  const sequence = ++refreshSequence
  const root = await scope.client.aiConfig.get({ includeRecords: true })
  scope.signal.throwIfAborted()
  const rootSlotId = root.record?.slotId
  const slotIds = [...new Set([
    ...(root.records ?? []).map(record => record.slotId),
    ...(rootSlotId ? [rootSlotId] : []),
  ])]
  const entries = slotIds.length
    ? await Promise.all(slotIds.map(async slotId => ({
        slotId,
        snapshot: slotId === rootSlotId ? root : await scope.client.aiConfig.get({ slotId }),
      })))
    : root.effectiveSelections.length
      ? [{ slotId: 'main', snapshot: root }]
      : []
  scope.signal.throwIfAborted()
  if (sequence !== refreshSequence) return
  catalog = { scope, entries }
  return entries.map(entry => entry.snapshot)
}

function selectionResourceLabel(selection: NimiAIConfigEffectiveSelection): string {
  const resource = selection.resource
  if (!resource) return ''
  if (resource.oneofKind === 'local') return resource.local.label || resource.local.loadoutRef
  if (resource.oneofKind === 'cloud') return resource.cloud.target.label || resource.cloud.target.target.modelId
  if (resource.oneofKind === 'external') {
    return resource.external.target.displayName || resource.external.target.modelName || resource.external.target.targetRef
  }
  return ''
}

export function nimiConfigurations(capability: string) {
  if (!catalog || catalog.scope.signal.aborted || currentScope?.() !== catalog.scope) return []
  return catalog.entries.flatMap(({ slotId, snapshot }) => {
    const slot = snapshot.effectiveSelections.find(selection => selection.capabilityContract === capability)
    if (!slot) return []
    const resourceLabel = selectionResourceLabel(slot)
    const name = resourceLabel ? `${slotId} · ${resourceLabel}` : slotId
    return [{ id: slotId, name, enabled: slot.state === 'ready', slot }]
  })
}

export function editInNimi(): never {
  throw new Error('Edit this model in Nimi model settings.')
}
