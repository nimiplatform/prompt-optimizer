import { getCurrentInstance, inject, ref, type InjectionKey, type Ref } from 'vue'
import { getImageModelSelectionConfigId } from '@prompt-optimizer/core'
import { getTextModelSelectionConfigId } from '../../utils/text-model-selection'

export interface RuntimeRequirement {
  readonly feature: string
  readonly action?: 'ai' | 'storage' | 'models' | 'partners'
  readonly slotId?: string
}

export type RuntimeGate = (requirement: RuntimeRequirement) => boolean | Promise<boolean>

export const runtimeAvailableKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('runtimeAvailable')
export const runtimeGateKey: InjectionKey<RuntimeGate> = Symbol('runtimeGate')

export function useRuntimeAvailability() {
  return getCurrentInstance() ? inject(runtimeAvailableKey, () => ref(true), true) : ref(true)
}

export function useRuntimeGate(): RuntimeGate {
  return getCurrentInstance() ? inject(runtimeGateKey, () => () => true, true) : () => true
}

export function resolveNimiSlotId(
  modelKey: string | null | undefined,
  fallback: 'text' | 'image' | 'video',
): string {
  if (fallback === 'video') return 'video'
  const raw = modelKey?.trim() || ''
  if (fallback === 'image') {
    const id = getImageModelSelectionConfigId(raw) || raw
    return id === 'image-compare' ? 'image-compare' : 'image'
  }
  const id = getTextModelSelectionConfigId(raw) || raw
  return id === 'review' ? 'review' : 'text'
}
