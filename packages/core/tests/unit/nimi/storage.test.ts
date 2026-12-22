import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { NimiAppScope } from '@nimiplatform/app-shell'
import { NimiWorkspaceStorage } from '../../../src/services/nimi/storage'
import { NimiImageStorage } from '../../../src/services/nimi/image-storage'
import { readPromptOptimizerVideoAsset, nimiVideoService } from '../../../src/services/nimi/video'
import { installPromptOptimizerNimi } from '../../../src/services/nimi/session'

function privateStorage() {
  const files = new Map<string, { body: Uint8Array; sha256: string; mediaType: string }>()
  const assets = {
    async read({ relativePath }: { relativePath: string }) {
      const asset = files.get(relativePath)
      if (!asset) throw Object.assign(new Error('not found'), { code: 'not-found' })
      return { asset, body: (async function* () { yield asset.body })() }
    },
    async write(input: { relativePath: string; body: Uint8Array; mediaType: string; expectedSha256?: string; overwrite?: boolean }) {
      const current = files.get(input.relativePath)
      if (input.expectedSha256 ? current?.sha256 !== input.expectedSha256 : !!current && !input.overwrite) {
        throw Object.assign(new Error('changed'), { code: current ? 'content-conflict' : 'already-exists' })
      }
      const row = { body: input.body, mediaType: input.mediaType, sha256: 'sha256:' + createHash('sha256').update(input.body).digest('hex') }
      files.set(input.relativePath, row)
      return row
    },
    async remove(path: string) { return { removed: files.delete(path) } },
  }
  let controller = new AbortController()
  let key = 'first'
  const connect = () => installPromptOptimizerNimi(() => ({
    client: { storage: { assets } }, signal: controller.signal, viewKey: 'session-' + Math.random(),
  }) as unknown as NimiAppScope, () => key)
  connect()
  return { files, assets, disconnect: () => controller.abort(), reconnect: (view: string) => {
    controller.abort(); controller = new AbortController(); key = view; connect()
  } }
}

describe('Runtime private storage', () => {
  it('preserves independent concurrent writes and accepts exactly one conditional change across clients', async () => {
    privateStorage()
    const a = new NimiWorkspaceStorage(), b = new NimiWorkspaceStorage()
    await Promise.all([a.setItem('draft', '待修改'), b.setItem('title', '读书会')])
    expect(await a.getItem('title')).toBe('读书会')
    const updated = await Promise.all([a.compareAndSetItem('draft', '待修改', '甲'), b.compareAndSetItem('draft', '待修改', '乙')])
    expect(updated.sort()).toEqual([false, true])
    await a.batchUpdate([{ key: 'draft', operation: 'remove' }, { key: 'pref:new', operation: 'set', value: '新' }])
    expect(await b.getEntriesByPrefix('pref:')).toEqual([['pref:new', '新']])
    expect(await b.getItem('draft')).toBeNull()
  })
  it('serves concurrent template preferences from one live read, then observes a separate writer', async () => {
    const { assets } = privateStorage()
    const db = new NimiWorkspaceStorage()
    await db.batchUpdate([
      { key: 'language', operation: 'set', value: 'zh' },
      { key: 'template', operation: 'set', value: 'original' },
    ])
    const reads = vi.spyOn(assets, 'read')
    const keys = Array.from({ length: 80 }, (_, index) => index % 2 ? 'language' : 'template')
    const results = await Promise.all(keys.map(key => db.getItem(key)))
    expect(reads).toHaveBeenCalledTimes(1)
    expect(results).toEqual(keys.map(key => key === 'language' ? 'zh' : 'original'))

    await new NimiWorkspaceStorage().setItem('template', 'revised')
    expect(await db.getItem('template')).toBe('revised')
  })
  it('releases a failed read and retries only when the caller requests another snapshot', async () => {
    const { assets } = privateStorage()
    const db = new NimiWorkspaceStorage()
    const reads = vi.spyOn(assets, 'read')
    reads.mockRejectedValueOnce(new Error('resource-exhausted'))
    const failed = await Promise.allSettled([db.getItem('draft'), db.getAllKeys()])
    expect(failed.map(call => call.status)).toEqual(['rejected', 'rejected'])
    expect(reads).toHaveBeenCalledTimes(1)
    expect(await db.getItem('draft')).toBeNull()
    expect(reads).toHaveBeenCalledTimes(2)
  })
  it('resumes in the same workspace and prevents an old view from writing to a different account', async () => {
    const runtime = privateStorage()
    const db = new NimiWorkspaceStorage()
    await db.setItem('draft', '保留')
    runtime.disconnect()
    await expect(db.setItem('draft', '中断')).rejects.toThrow()
    runtime.reconnect('first')
    expect(await db.getItem('draft')).toBe('保留')
    runtime.reconnect('second')
    await expect(db.setItem('draft', '错误账号')).rejects.toThrow('different Nimi session')
  })
  it('stores media bytes separately, preserves an image on quota refusal and removes its managed payload on delete', async () => {
    const { files } = privateStorage()
    const storage = new NimiImageStorage({ dbName: 'PromptOptimizerFavoriteImageDB', quotaStrategy: 'reject', maxCount: 1 })
    const metadata = { id: 'illustration', createdAt: 42, accessedAt: 42, mimeType: 'image/png', source: 'generated' as const, sizeBytes: 3 }
    await storage.saveImage({ metadata, data: 'AQID' })
    await expect(storage.saveImage({ metadata: { ...metadata, id: 'other' }, data: 'BAUG' })).rejects.toThrow('quota')
    expect((await storage.getImage('illustration'))?.data).toBe('AQID')
    expect([...files.keys()].filter(path => path.startsWith('prompt-optimizer/images/'))).toHaveLength(1)
    await storage.deleteImage('illustration')
    expect(await storage.getImage('illustration')).toBeNull()
    expect([...files.keys()].filter(path => path.startsWith('prompt-optimizer/images/'))).toHaveLength(0)
  })
})

it('reopens a terminal video at the MIME-derived path returned by adoption', async () => {
  const bytes = Uint8Array.of(4, 255, 6)
  const artifactId = 'result/' + 'x'.repeat(280)
  let publishedPath: string | undefined
  const client = {
    ai: { scenarioJobs: { get: async () => ({ job: { status: 'completed', scenarioType: 'video-generate',
      artifacts: [{ artifactId, mimeType: 'video/mp4' }] } }) } },
    storage: { assets: {
      async adoptArtifact(input: { artifactId: string; relativePath: string }) {
        expect(input.artifactId).toBe(artifactId)
        expect(input.relativePath).toMatch(/^prompt-optimizer\/videos\/[a-f0-9]{64}$/)
        publishedPath = input.relativePath + '.mp4'
        return { relativePath: publishedPath, mediaType: 'video/mp4' }
      },
      async read({ relativePath }: { relativePath: string }) {
        expect(relativePath).toBe(publishedPath)
        return { asset: { mediaType: 'video/mp4' }, body: (async function* () { yield bytes })() }
      },
    } },
  }
  installPromptOptimizerNimi(() => ({ client, viewKey: 'video', signal: new AbortController().signal }) as unknown as NimiAppScope, () => 'test-workspace')
  const result = await nimiVideoService.query('job')
  expect(result.videoAssetId).toBe(publishedPath)
  await expect(readPromptOptimizerVideoAsset(artifactId)).rejects.toThrow('Refresh')
  await expect(readPromptOptimizerVideoAsset('prompt-optimizer/backup-settings.json')).rejects.toThrow('Refresh')
  const clip = await readPromptOptimizerVideoAsset(result.videoAssetId!)
  expect(clip.type).toBe('video/mp4')
  expect(new Uint8Array(await clip.arrayBuffer())).toEqual(bytes)
})
