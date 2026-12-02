import type { NimiAppScope } from '@nimiplatform/kit/core/app-session'
import type { NimiLocalAppAssetReadResult } from '@nimiplatform/sdk/app'
import type { IStorageProvider } from '../storage/types'
import type { ComparisonTransaction } from '../text-comparison/repository'
import { requireNimiScope, requireNimiWorkspaceKey } from './session'

function reason(error: unknown) {
  const detail = error as { reasonCode?: string; code?: string } | null
  return detail?.reasonCode ?? detail?.code
}

export async function assetBlob(source: NimiLocalAppAssetReadResult, signal: AbortSignal) {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  for await (const chunk of source.body) {
    signal.throwIfAborted()
    chunks.push(Uint8Array.from(chunk))
  }
  signal.throwIfAborted()
  return new Blob(chunks, { type: source.asset.mediaType })
}

type WorkspaceSnapshot = { values: ReadonlyMap<string, string>; sha256?: string }

export class NimiWorkspaceStorage implements IStorageProvider {
  private readonly viewKey = requireNimiWorkspaceKey()
  private writes: Promise<unknown> = Promise.resolve()
  private readonly activeReads = new WeakMap<AbortSignal, Promise<WorkspaceSnapshot>>()

  constructor(private readonly path = 'prompt-optimizer/workspace.json') {}

  assertCurrentView() {
    if (requireNimiWorkspaceKey() !== this.viewKey) throw new Error('This workspace belongs to a different Nimi session.')
  }

  scope() {
    this.assertCurrentView()
    return requireNimiScope()
  }

  private read(scope: NimiAppScope): Promise<WorkspaceSnapshot> {
    const pending = this.activeReads.get(scope.signal)
    if (pending) return pending
    const reading = this.load(scope).finally(() => this.activeReads.delete(scope.signal))
    this.activeReads.set(scope.signal, reading)
    return reading
  }

  private async load(scope: NimiAppScope): Promise<WorkspaceSnapshot> {
    let source: NimiLocalAppAssetReadResult
    try {
      source = await scope.client.storage.assets.read({ relativePath: this.path })
    } catch (error) {
      scope.signal.throwIfAborted()
      if (['not-found', 'APP_STORAGE_ENTRY_NOT_FOUND'].includes(reason(error) ?? '')) return { values: new Map() }
      throw error
    }
    const entries: unknown = JSON.parse(await (await assetBlob(source, scope.signal)).text())
    scope.signal.throwIfAborted()
    if (!Array.isArray(entries) || !entries.every(row => Array.isArray(row) && row.length === 2 &&
        typeof row[0] === 'string' && typeof row[1] === 'string')) throw new Error('Invalid Prompt Optimizer workspace record.')
    return { values: new Map(entries as [string, string][]), sha256: source.asset.sha256 }
  }

  // Keep each original multi-key update indivisible across desktop and web clients.
  // A Runtime content conflict reruns only the synchronous storage modifier.
  transact<T>(modify: (values: Map<string, string>) => T): Promise<T> {
    const scope = this.scope()
    const write = async () => {
      for (let attempt = 1; ; attempt++) {
        scope.signal.throwIfAborted()
        const snapshot = await this.read(scope)
        const values = new Map(snapshot.values)
        const sha256 = snapshot.sha256
        const before = JSON.stringify([...values])
        const result = modify(values)
        const after = JSON.stringify([...values])
        if (before === after) return result
        try {
          await scope.client.storage.assets.write({ relativePath: this.path, mediaType: 'application/json',
            body: new TextEncoder().encode(after), ...(sha256 ? { expectedSha256: sha256 } : { overwrite: false }) })
          scope.signal.throwIfAborted()
          return result
        } catch (error) {
          scope.signal.throwIfAborted()
          if (attempt >= 8 || !['APP_STORAGE_CONTENT_CONFLICT', 'content-conflict', 'APP_STORAGE_ENTRY_ALREADY_EXISTS', 'already-exists'].includes(reason(error) ?? '')) throw error
        }
      }
    }
    const pending = this.writes.then(write, write)
    this.writes = pending.catch(() => {})
    return pending
  }

  async getItem(key: string) { return (await this.read(this.scope())).values.get(key) ?? null }
  async getAllEntries() { return [...(await this.read(this.scope())).values] }
  async getAllKeys() { return [...(await this.read(this.scope())).values.keys()] }
  async getEntriesByPrefix(prefix: string) { return (await this.getAllEntries()).filter(([key]) => key.startsWith(prefix)) }
  async setItem(key: string, value: string) { await this.transact(values => values.set(key, value)) }
  async removeItem(key: string) { await this.transact(values => values.delete(key)) }
  async clearAll() { await this.transact(values => values.clear()) }
  async deleteByPrefix(prefix: string) {
    await this.transact(values => { for (const key of values.keys()) if (key.startsWith(prefix)) values.delete(key) })
  }
  async compareAndSetItem(key: string, expected: string | null, value: string | null) {
    return this.transact(values => {
      if ((values.get(key) ?? null) !== expected) return false
      if (value === null) values.delete(key)
      else values.set(key, value)
      return true
    })
  }
  async updateData<T>(key: string, modify: (value: T | null) => T) {
    await this.transact(values => values.set(key, JSON.stringify(modify(JSON.parse(values.get(key) ?? 'null')))))
  }
  async batchUpdate(operations: Parameters<IStorageProvider['batchUpdate']>[0]) {
    await this.transact(values => {
      for (const op of operations) {
        if (op.operation === 'remove') values.delete(op.key)
        else if (op.value !== undefined) values.set(op.key, op.value)
      }
    })
  }
  async withWriteTransaction<T>(modify: (store: ComparisonTransaction) => T) {
    return this.transact(values => modify({
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value) },
      removeItem: key => { values.delete(key) },
    }))
  }
  getCapabilities() { return { supportsAtomic: true, supportsBatch: true } }
}
