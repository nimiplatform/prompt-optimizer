import type { NimiAppScope, NimiShellBootstrap } from '@nimiplatform/app-shell'
import type { NimiAIConfigEffectiveSelection, NimiAIConfigSnapshot, NimiAppAIConfigSelection } from '@nimiplatform/sdk/ai'

declare const __PROMPT_OPTIMIZER_NIMI__: boolean
let currentScope: (() => NimiAppScope | null) | undefined
let currentWorkspaceKey: (() => string | null) | undefined
let catalog: { scope: NimiAppScope; entries: readonly { slotId: string; label: string; capability: string; snapshot: NimiAIConfigSnapshot }[] } | undefined
let refreshSequence = 0
let reads = new Map<string, Promise<NimiAIConfigSnapshot>>()

export function isPromptOptimizerNimi(): boolean {
  return (typeof __PROMPT_OPTIMIZER_NIMI__ !== 'undefined' && __PROMPT_OPTIMIZER_NIMI__) || !!currentScope
}

export function installPromptOptimizerNimi(getScope: () => NimiAppScope | null, getWorkspaceKey?: () => string | null): void {
  currentScope = getScope
  currentWorkspaceKey = getWorkspaceKey
  catalog = undefined
  reads.clear()
  refreshSequence++
}

export function clearPromptOptimizerNimiSession(): void {
  catalog = undefined
  reads.clear()
  refreshSequence++
}

export function hasNimiScope(): boolean {
  const scope = currentScope?.()
  return Boolean(scope && !scope.signal.aborted)
}

export function hasNimiWorkspaceSession(): boolean {
  const scope = currentScope?.()
  if (!scope || scope.signal.aborted) return false
  const key = currentWorkspaceKey ? currentWorkspaceKey() : scope.viewKey
  return Boolean(key)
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

export async function refreshPromptOptimizerNimiModels(
  slots: NonNullable<NimiShellBootstrap['aiSlots']>,
  changedSlotId?: string,
) {
  const scope = requireNimiScope()
  const sequence = ++refreshSequence
  // A newer refresh also waits for pending reads of other slots in this session.
  const previous = changedSlotId && catalog?.scope === scope ? reads : undefined
  reads = new Map(slots.map(({ slotId }) => [
    slotId,
    (slotId !== changedSlotId && previous?.get(slotId)) || scope.client.aiConfig.get({ slotId }),
  ]))
  const results = await Promise.allSettled(slots.map(async ({ slotId, label, capabilityContract }) => ({
    slotId,
    label: label ?? slotId,
    capability: capabilityContract,
    snapshot: await reads.get(slotId)!,
  })))
  if (scope.signal.aborted || sequence !== refreshSequence || currentScope?.() !== scope) return null
  const entries = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  catalog = { scope, entries }
  return entries.length === slots.length ? 'complete' : 'partial'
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
  return catalog.entries.flatMap(({ slotId, label, capability: declared, snapshot }) => {
    if (declared !== capability) return []
    const slot = snapshot.effectiveSelections.find(selection => selection.capabilityContract === capability)
    if (!slot) return []
    const resourceLabel = selectionResourceLabel(slot)
    const name = resourceLabel ? label + ' · ' + resourceLabel : label
    const selection = {
      slotId,
      ...(snapshot.revision !== '0' && { expectedRevision: snapshot.revision }),
      ...(slot.resource?.oneofKind === 'local' && slot.localLoadoutRevision && {
        expectedLocalLoadoutRef: slot.resource.local.loadoutRef,
        expectedLocalLoadoutRevision: slot.localLoadoutRevision,
      }),
    }
    return [{ id: slotId, name, enabled: slot.state === 'ready', slot, selection }]
  })
}

/** Keep the selected revisions in memory with the model shown to the user. */
export interface NimiModelSnapshot {
  readonly nimiSelection?: NimiAppAIConfigSelection
}

export function matchesNimiSelection(expected: NimiAppAIConfigSelection, current: NimiAppAIConfigSelection): boolean {
  return expected.slotId === current.slotId &&
    expected.expectedRevision === current.expectedRevision &&
    expected.expectedLocalLoadoutRef === current.expectedLocalLoadoutRef &&
    expected.expectedLocalLoadoutRevision === current.expectedLocalLoadoutRevision
}

export function editInNimi(): never {
  throw new Error('Open Nimi Center to change this model.')
}
