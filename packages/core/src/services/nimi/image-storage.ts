import { z } from 'zod'
import type { FullImageData, ImageStorageConfig, IImageStorageService } from '../image/types'
import { NimiWorkspaceStorage, assetBlob } from './storage'
import { bytesToBase64, decodeBase64 } from './media'

const entrySchema = z.object({
  file: z.string().uuid(), metadata: z.object({
    id: z.string(), mimeType: z.string(), width: z.number().optional(), height: z.number().optional(),
    source: z.enum(['generated', 'uploaded']), sizeBytes: z.number().nonnegative(), createdAt: z.number(), accessedAt: z.number(),
    metadata: z.object({ prompt: z.string().optional(), modelId: z.string().optional(), configId: z.string().optional() }).optional(),
  }),
})
const entry = (value: string) => entrySchema.parse(JSON.parse(value))
const entries = (values: Iterable<string>) => Array.from(values, entry)
const filePath = (file: string) => 'prompt-optimizer/images/' + file

class ImageQuotaError extends Error {}

export class NimiImageStorage implements IImageStorageService {
  private readonly index: NimiWorkspaceStorage
  constructor(private config: ImageStorageConfig) {
    this.config = { maxCacheSize: 50 * 1024 * 1024, maxCount: 100, maxAge: 7 * 86400000, quotaStrategy: 'evict', ...config }
    const collection = config.dbName === 'PromptOptimizerFavoriteImageDB' ? 'favorites' : 'workspace'
    this.index = new NimiWorkspaceStorage('prompt-optimizer/' + collection + '-images.json')
  }

  private prune(values: Map<string, string>, reject: boolean, preserve = false) {
    const records = entries(values.values()).sort((a, b) => a.metadata.accessedAt - b.metadata.accessedAt)
    let bytes = records.reduce((total, item) => total + item.metadata.sizeBytes, 0)
    const over = () => values.size > this.config.maxCount! || bytes > this.config.maxCacheSize!
    if (reject && over()) throw new ImageQuotaError('Image storage quota exceeded.')
    if (preserve) return []
    const removed: string[] = []
    for (const { file, metadata } of records) {
      const expired = this.config.maxAge && Date.now() - metadata.accessedAt > this.config.maxAge
      if (!expired && (this.config.quotaStrategy !== 'evict' || !over())) continue
      removed.push(file)
      values.delete(metadata.id)
      bytes -= metadata.sizeBytes
    }
    return removed
  }

  async saveImage(data: FullImageData, options?: { preventEviction?: boolean }) {
    const scope = this.index.scope()
    const assets = scope.client.storage.assets
    const bytes = decodeBase64(data.data)
    if (this.config.maxCacheSize !== undefined && bytes.byteLength > this.config.maxCacheSize) {
      throw new ImageQuotaError('Image storage quota exceeded.')
    }
    const file = crypto.randomUUID()
    await assets.write({ relativePath: filePath(file), body: bytes, mediaType: data.metadata.mimeType })
    scope.signal.throwIfAborted()
    let replaced: string[]
    try {
      replaced = await this.index.transact(values => {
        const previous = values.get(data.metadata.id)
        const row = { file, metadata: { ...data.metadata, sizeBytes: bytes.byteLength, accessedAt: Date.now() } }
        values.set(data.metadata.id, JSON.stringify(row))
        const reject = options?.preventEviction === true || this.config.quotaStrategy === 'reject'
        const removed = this.prune(values, reject, options?.preventEviction === true)
        if (previous) removed.push(entry(previous).file)
        return removed
      })
    } catch (error) {
      // A definite quota refusal leaves no published pointer. A lost write acknowledgement is ambiguous.
      if (error instanceof ImageQuotaError) await assets.remove(filePath(file))
      throw error
    }
    await Promise.all(replaced.map(old => assets.remove(filePath(old))))
    scope.signal.throwIfAborted()
    return data.metadata.id
  }

  private touched(id: string) {
    return this.index.transact(values => {
      const raw = values.get(id)
      if (raw === undefined) return null
      const row = entry(raw)
      row.metadata.accessedAt = Date.now()
      values.set(id, JSON.stringify(row))
      return row
    })
  }

  async getImage(id: string): Promise<FullImageData | null> {
    const scope = this.index.scope()
    const row = await this.touched(id)
    if (!row) return null
    const source = await scope.client.storage.assets.read({ relativePath: filePath(row.file) })
    const bytes = new Uint8Array(await (await assetBlob(source, scope.signal)).arrayBuffer())
    scope.signal.throwIfAborted()
    return { metadata: row.metadata, data: bytesToBase64(bytes) }
  }
  async getMetadata(id: string) { return (await this.touched(id))?.metadata ?? null }
  async listAllMetadata() { return (await this.index.getAllEntries()).map(([, raw]) => entry(raw).metadata) }
  async getStorageStats() {
    const images = await this.listAllMetadata()
    const timestamps = images.map(image => image.accessedAt)
    return { count: images.length, totalBytes: images.reduce((sum, image) => sum + image.sizeBytes, 0),
      oldestAt: images.length ? Math.min(...timestamps) : null, newestAt: images.length ? Math.max(...timestamps) : null }
  }
  private async removeMatching(select: (values: Map<string, string>) => string[]) {
    const scope = this.index.scope()
    const removed = await this.index.transact(select)
    await Promise.all(removed.map(file => scope.client.storage.assets.remove(filePath(file))))
    scope.signal.throwIfAborted()
    return removed.length
  }
  async deleteImage(id: string) { await this.deleteImages([id]) }
  async deleteImages(ids: string[]) {
    await this.removeMatching(values => ids.flatMap(id => {
      const raw = values.get(id)
      values.delete(id)
      return raw === undefined ? [] : [entry(raw).file]
    }))
  }
  async clearAll() {
    await this.removeMatching(values => {
      const files = entries(values.values()).map(row => row.file)
      values.clear()
      return files
    })
  }
  async cleanupOldImages() {
    const age = this.config.maxAge
    if (!age || age <= 0) return 0
    return this.removeMatching(values => entries(values.values()).filter(row =>
      Date.now() - row.metadata.accessedAt > age).map(row => { values.delete(row.metadata.id); return row.file }))
  }
  async enforceQuota() { await this.removeMatching(values => this.prune(values, false)) }
  getConfig() { return { ...this.config } }
  async updateConfig(config: Partial<ImageStorageConfig>) {
    this.config = { ...this.config, ...config, dbName: this.config.dbName }
    await this.enforceQuota()
  }
  async close() {}
}
