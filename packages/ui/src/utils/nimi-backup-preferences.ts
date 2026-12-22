import { NimiWorkspaceStorage } from '@prompt-optimizer/core'

export type GoogleAccessTokenEntry = { accessToken: string; expiresAt: number }

// Keep optional backup credentials separate from exportable workspace data.
export let nimiBackup: { store: NimiWorkspaceStorage; settings: string | null; tokens: Map<string, GoogleAccessTokenEntry> } | undefined

export function clearNimiBackupPreferences() {
  nimiBackup = undefined
}

export async function initializeNimiBackupPreferences() {
  const store = new NimiWorkspaceStorage('prompt-optimizer/backup-settings.json')
  const scope = store.scope()
  const settings = await store.getItem('connections')
  scope.signal.throwIfAborted()
  nimiBackup = { store, settings, tokens: new Map() }
}
