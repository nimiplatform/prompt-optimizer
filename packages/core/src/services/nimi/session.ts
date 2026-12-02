import type { NimiAppScope } from '@nimiplatform/kit/core/app-session'
import type { NimiAIConfigSnapshot } from '@nimiplatform/sdk/ai'

declare const __PROMPT_OPTIMIZER_NIMI__: boolean
let currentScope: (() => NimiAppScope | null) | undefined
let currentWorkspaceKey: (() => string | null) | undefined
let catalog: { scope: NimiAppScope; snapshots: readonly NimiAIConfigSnapshot[] } | undefined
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
  const snapshot = await scope.client.aiConfig.get({ includeRecords: true })
  scope.signal.throwIfAborted()
  const snapshots = await Promise.all((snapshot.records ?? []).map(record =>
    record.configRef === snapshot.record?.configRef ? snapshot : scope.client.aiConfig.get({ configRef: record.configRef })))
  scope.signal.throwIfAborted()
  if (sequence !== refreshSequence) return
  catalog = { scope, snapshots }
  return snapshots
}

export function nimiConfigurations(capability: string) {
  if (!catalog || catalog.scope.signal.aborted || currentScope?.() !== catalog.scope) return []
  return catalog.snapshots.flatMap(snapshot => {
    const record = snapshot.record
    const slot = snapshot.effectiveSelections.find(selection => selection.capabilityContract === capability)
    if (!record || !slot) return []
    return [{ id: record.configRef, name: record.name, enabled: slot.state === 'ready', slot }]
  })
}

export function editInNimi(): never {
  throw new Error('Edit this model in Nimi model settings.')
}
