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

/** The test columns and their saved default form a single evaluation choice. */
export function applyTextColumnDefaults(
  columns: Ref<string>[],
  options: readonly { value: string }[],
  savedDefault: string,
) {
  const fallback = options[0]?.value
  if (!fallback) return
  const available = new Set(options.map(option => option.value))
  const canUseDefault = savedDefault && available.has(getTextModelSelectionConfigId(savedDefault))
  // A newly filled column can take priority over a restored choice.
  if (isPromptOptimizerNimi() && (columns.some(column => column.value) || (savedDefault && !canUseDefault))) return
  const seed = canUseDefault ? savedDefault : fallback
  applyModelDefaults(columns, available, seed, getTextModelSelectionConfigId)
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
