import type { NimiAppScope } from '@nimiplatform/kit/core/app-session'
import type { NimiLocalAppScenarioArtifact } from '@nimiplatform/sdk/app'

export function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0))
}

export function imageMime(value?: string) {
  if (value === 'image/png' || value === 'image/webp' || value === 'image/jpeg' || value === 'image/gif') return value
  throw new Error('A PNG, JPEG, WebP or GIF reference image is required.')
}

export async function artifactBytes(scope: NimiAppScope, artifact: NimiLocalAppScenarioArtifact) {
  scope.signal.throwIfAborted()
  const data = artifact.bytes.length ? artifact : await scope.client.ai.artifacts.read(artifact.artifactId)
  scope.signal.throwIfAborted()
  if (!data.bytes.length) throw new Error('The Nimi artifact is empty.')
  return data
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)))
  }
  return btoa(chunks.join(''))
}
