<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NModal } from 'naive-ui'
import type { NimiShellElement, NimiShellEvents } from '@nimiplatform/app-shell'
import { refreshPromptOptimizerNimiModels } from '@prompt-optimizer/core'
import { FunctionModelManagerUI, PromptOptimizerApp, runtimeAvailableKey } from '@prompt-optimizer/ui'

const { shell } = defineProps<{ shell: NimiShellElement }>()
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
const scope = shallowRef(shell.scope)
const view = computed(() => {
  const { identity, webView, pendingRevocation } = snapshot.value
  if (identity.status !== 'signed-in' || pendingRevocation) return null
  return webView?.viewKey ?? identity.viewKey ?? scope.value?.viewKey ?? null
})
provide(runtimeAvailableKey, computed(() => Boolean(scope.value)))

const workspace = ref<InstanceType<typeof PromptOptimizerApp>>()
let admittedView: string | null = null
const changingView = ref(false)
const modelError = ref(false)
const invalidSelection = ref(false)

function sync() {
  snapshot.value = shell.snapshot
  scope.value = shell.scope
}

function configureModel(tab: 'text' | 'image' | 'video', configId?: string) {
  invalidSelection.value = false
  if (!shell.scope || shell.scope.signal.aborted) {
    shell.openCenter({ section: 'account' })
    return
  }
  const slots = modelSlots.value.filter(item => item.capabilityContract === tab + '.generate')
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

watch(view, key => {
  if (!key) return
  // Pinia preferences belong to the admitted account and computer.
  if (admittedView && admittedView !== key) {
    changingView.value = true
    window.location.reload()
    return
  }
  admittedView = key
}, { immediate: true })

watch(() => snapshot.value.identity.status, status => {
  if (admittedView && status === 'signed-out') window.location.reload()
})
watch(modelSlots, (slots, previous) => {
  shell.setDeclaredSlots(slots)
  if (previous) void refreshModels()
}, { immediate: true })
watch(scope, current => {
  if (!current || changingView.value) return
  void refreshModels()
  if (workspace.value) void workspace.value.saveDrafts()
})

onMounted(() => {
  shell.addEventListener('nimi:state-change', sync)
  shell.addEventListener('nimi:scope-change', sync)
  shell.addEventListener('nimi:slot-change', onSlotChange)
  sync()
  void refreshModels()
})

onBeforeUnmount(() => {
  shell.removeEventListener('nimi:state-change', sync)
  shell.removeEventListener('nimi:scope-change', sync)
  shell.removeEventListener('nimi:slot-change', onSlotChange)
})
</script>

<template>
  <PromptOptimizerApp v-if="view && !changingView" :key="view" ref="workspace" :configure-model="configureModel">
    <template #connection>
      <p v-if="!scope" role="status" class="workspace-notice">
        {{ locale.startsWith('zh') ? '可继续编辑草稿，重连主电脑后再保存或运行。' : 'Keep editing your draft. Reconnect to your PC to save or run it.' }}
      </p>
      <p v-else-if="modelError" role="alert" class="workspace-notice">
        {{ locale.startsWith('zh') ? '部分模型设置加载失败。' : 'Some model settings could not be loaded.' }}
        <button type="button" @click="refreshModels()">{{ t('common.retry') }}</button>
      </p>
      <p v-else-if="invalidSelection" role="alert" class="workspace-notice">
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
