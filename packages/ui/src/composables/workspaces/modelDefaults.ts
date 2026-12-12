import type { Ref } from 'vue'
import { isPromptOptimizerNimi } from '@prompt-optimizer/core'
import { getTextModelSelectionConfigId } from '../../utils/text-model-selection'

export function applyWorkspaceTextDefaults(
  optimizer: Ref<string>,
  test: Ref<string>,
  variants: readonly { modelKey: string }[],
  options: readonly { value: string }[],
) {
  // Evaluation follows the optimizer first. Seeding it would override a restored test choice.
  if (isPromptOptimizerNimi() && !optimizer.value && (test.value || variants.some(item => item.modelKey))) return
  const available = new Set(options.map(option => option.value))
  applyModelDefaults([optimizer, test], available, options[0]?.value || '', getTextModelSelectionConfigId)
}

/** A partial Nimi catalog must not redirect an existing choice to a different billable model. */
export function applyModelDefaults(
  selections: Ref<string>[],
  available: ReadonlySet<string>,
  fallback: string,
  configId: (key: string) => string,
) {
  const nimi = isPromptOptimizerNimi()
  for (const selection of selections) {
    const current = selection.value
    if (current && (nimi || available.has(configId(current)))) continue
    if (current !== fallback) selection.value = fallback
  }
}
