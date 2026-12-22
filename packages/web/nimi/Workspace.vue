<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NModal } from 'naive-ui'
import { isNimiSlotReady, requireNimiRuntime, type NimiShellElement, type NimiShellEvents } from '@nimiplatform/app-shell'
import { clearPromptOptimizerNimiSession, refreshPromptOptimizerNimiModels } from '@prompt-optimizer/core'
import {
  clearNimiBackupPreferences,
  FunctionModelManagerUI,
  PromptOptimizerApp,
  runtimeAvailableKey,
  runtimeGateKey,
  type RuntimeRequirement,
} from '@prompt-optimizer/ui'

const { shell, reload = () => window.location.reload() } = defineProps<{
  shell: NimiShellElement
  reload?: () => void
}>()
const { t, locale } = useI18n()
const chineseSlotLabels: Record<string, string> = {
  text: '文本生成',
  review: '文本对比',
  image: '图像生成',
  'image-compare': '图像对比',
  video: '视频生成',
}
const modelSlots = computed(() => {
  const slots = shell.bootstrap.aiSlots ?? []
  return locale.value.startsWith('zh')
    ? slots.map(slot => ({ ...slot, label: chineseSlotLabels[slot.slotId] ?? slot.label }))
    : slots
})
const snapshot = shallowRef(shell.snapshot)
const scope = computed(() => snapshot.value.view?.scope ?? null)
const admittedView = ref<string | null>(null)
const guestMounted = ref(false)
const changingView = ref(false)
const workspaceKey = computed<string | null>(() => {
  const { identity, runtime, revoked, view } = snapshot.value
  if (changingView.value || revoked || identity.status === 'checking') return null
  if (admittedView.value) return view?.viewKey === admittedView.value ? admittedView.value : null
  if (identity.status === 'signed-in' && (runtime.status === 'connecting' || runtime.status === 'recovering')) return null
  return 'guest'
})

function ensureRuntime(requirement: RuntimeRequirement): boolean | Promise<boolean> {
  const options = {
    feature: requirement.feature,
    action: requirement.action ?? 'ai',
    slotId: requirement.slotId,
  } as const
  const activeScope = shell.scope
  if (
    activeScope
    && !activeScope.signal.aborted
    && (!options.slotId || isNimiSlotReady(shell.getSlotState(options.slotId)))
  ) {
    const syncResult = shell.requireRuntime({ ...options, silent: true })
    if (syncResult.ok) return true
  }
  if (!shell.isConnected) {
    const result = shell.requireRuntime(options)
    if (!result.ok) return false
    if (scope.value !== result.scope) sync()
    return true
  }
  return requireNimiRuntime(options).then((result) => {
    if (!result.ok) return false
    if (scope.value !== result.scope) sync()
    return true
  })
}

provide(runtimeAvailableKey, computed(() => true))
provide(runtimeGateKey, ensureRuntime)

const workspace = ref<InstanceType<typeof PromptOptimizerApp>>()
const modelError = ref(false)
const invalidSelection = ref(false)

function clearPrivateState() {
  clearPromptOptimizerNimiSession()
  clearNimiBackupPreferences()
}

function reloadWorkspace() {
  if (changingView.value) return
  changingView.value = true
  reload()
}

function sync() {
  snapshot.value = shell.snapshot
}

function configureModel(tab: 'text' | 'image' | 'video', configId?: string) {
  invalidSelection.value = false
  const slots = modelSlots.value.filter(item => item.capabilityContract === tab + '.generate')
  if (!shell.scope || shell.scope.signal.aborted) {
    const targetSlot = configId && slots.some(slot => slot.slotId === configId)
      ? configId
      : slots.length === 1 ? slots[0].slotId : undefined
    const feature = tab === 'image' ? 'Image model settings' : tab === 'video' ? 'Video model settings' : 'Text model settings'
    const options = { feature, action: 'models' as const, ...(targetSlot ? { slotId: targetSlot } : {}) }
    if (shell.isConnected) void requireNimiRuntime(options)
    else shell.requireRuntime(options)
    return
  }
  if (configId === undefined) {
    shell.openCenter(slots.length === 1 ? { section: 'models', slotId: slots[0].slotId } : { section: 'models' })
    return
  }
  if (!slots.some(slot => slot.slotId === configId)) {
    invalidSelection.value = true
    return
  }
  shell.openCenter({ section: 'models', slotId: configId })
}

function onSlotChange({ detail }: NimiShellEvents['nimi:slot-change']) {
  if (modelSlots.value.some(slot => slot.slotId === detail.slotId)) void refreshModels(detail.slotId)
}

async function refreshModels(changedSlotId?: string) {
  const current = scope.value
  if (!current || changingView.value) return
  try {
    const updated = await refreshPromptOptimizerNimiModels(modelSlots.value, changedSlotId)
    if (current !== scope.value || current.signal.aborted || !updated) return
    modelError.value = updated === 'partial'
    window.dispatchEvent(new Event('nimi-models-updated'))
  } catch {
    if (current === scope.value && !current.signal.aborted) modelError.value = true
  }
}

watch(snapshot, ({ revoked, identity, view }, previous) => {
  if (changingView.value) return
  if (revoked) {
    clearPrivateState()
    return
  }
  if (admittedView.value) {
    if (identity.status === 'signed-out' || (view && view.viewKey !== admittedView.value)) {
      clearPrivateState()
      reloadWorkspace()
    } else if (!view && previous?.view) {
      clearPromptOptimizerNimiSession()
      window.dispatchEvent(new Event('nimi-models-updated'))
    }
    return
  }
  if (view?.scope) {
    // Hydrate Pinia from account storage when leaving the guest preview.
    if (guestMounted.value) reloadWorkspace()
    else admittedView.value = view.viewKey
  } else if (workspaceKey.value === 'guest') {
    guestMounted.value = true
  }
}, { immediate: true, flush: 'sync' })

watch(modelSlots, (slots, previous) => {
  shell.setDeclaredSlots(slots)
  if (previous && scope.value) void refreshModels()
}, { immediate: true })
watch(scope, current => {
  if (!current || changingView.value) return
  void refreshModels()
  if (admittedView.value && workspace.value) void workspace.value.saveDrafts()
})

onMounted(() => {
  shell.addEventListener('nimi:state-change', sync)
  shell.addEventListener('nimi:scope-change', sync)
  shell.addEventListener('nimi:slot-change', onSlotChange)
  shell.addEventListener('nimi:revoked', sync)
  sync()
  if (scope.value) void refreshModels()
})

onBeforeUnmount(() => {
  shell.removeEventListener('nimi:state-change', sync)
  shell.removeEventListener('nimi:scope-change', sync)
  shell.removeEventListener('nimi:slot-change', onSlotChange)
  shell.removeEventListener('nimi:revoked', sync)
})
</script>

<template>
  <PromptOptimizerApp v-if="workspaceKey" :key="workspaceKey" ref="workspace" :configure-model="configureModel">
    <template #connection>
      <p v-if="scope && modelError" role="alert" class="workspace-notice">
        {{ locale.startsWith('zh') ? '部分模型设置加载失败。' : 'Some model settings could not be loaded.' }}
        <button type="button" @click="refreshModels()">{{ t('common.retry') }}</button>
      </p>
      <p v-else-if="scope && invalidSelection" role="alert" class="workspace-notice">
        {{ t('modelManager.invalidTaskModel') }}
        <button type="button" @click="invalidSelection = false; shell.openCenter({ section: 'models' })">Nimi Center</button>
      </p>
    </template>
    <template #models="{ show, tab, close }">
      <NModal v-if="tab === 'function'" :show="show" preset="card" :title="t('modelManager.taskAssignments')"
        style="width: min(36rem, calc(100vw - 2rem)); max-height: 85dvh; overflow: auto"
        @update:show="visible => { if (!visible) close() }">
        <FunctionModelManagerUI v-if="show" task-assignments />
      </NModal>
    </template>
  </PromptOptimizerApp>
</template>

<style scoped>
.workspace-notice { margin: .25rem 1rem; font-size: .875rem; }
.workspace-notice button { cursor: pointer; text-decoration: underline; }
</style>
