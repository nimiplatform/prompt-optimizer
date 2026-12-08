<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { NButton, NModal, NSelect } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { NimiAppScope, NimiShellElement, NimiShellSlotState } from '@nimiplatform/app-shell'
import type {
  NimiAIConfigEffectiveSelection,
  NimiAIConfigSnapshot,
  NimiPortableAppAIConfigIntent,
} from '@nimiplatform/sdk/ai'
import { DocHelpButton, FunctionModelManagerUI } from '@prompt-optimizer/ui'

type ModelSlotId = 'text' | 'image' | 'video'

const props = defineProps<{
  shell?: NimiShellElement | null
  scope: NimiAppScope | null
  tab: 'text' | 'image' | 'video' | 'function'
  configId?: string
}>()
const emit = defineEmits<{ close: [] }>()
const { locale, t } = useI18n()
const copy = (en: string, zh: string) => locale.value.startsWith('zh') ? zh : en
const titles = computed(() => [
  { value: 'text', label: t('modelManager.textModels') },
  { value: 'image', label: t('modelManager.imageModels') },
  { value: 'video', label: t('video.models') },
  { value: 'function', label: t('modelManager.functionModels') },
])
const active = ref<'text' | 'image' | 'video' | 'function'>(props.tab)
const activeSlotId = computed<ModelSlotId | null>(() => (active.value === 'function' ? null : active.value))
const slotState = shallowRef<NimiShellSlotState | null>(null)
const snapshot = shallowRef<NimiAIConfigSnapshot>()
const error = ref('')
const loading = ref(false)
const revision = ref(0)

watch(() => props.tab, (tab) => {
  active.value = tab
})

function syncSlotState() {
  const slotId = activeSlotId.value
  slotState.value = slotId ? (props.shell?.getSlotState(slotId) ?? null) : null
}

watch(() => props.shell, (shell, _, onCleanup) => {
  syncSlotState()
  if (!shell) return
  const onSlotChange = () => {
    syncSlotState()
    revision.value++
  }
  shell.addEventListener('nimi:slot-change', onSlotChange)
  onCleanup(() => {
    shell.removeEventListener('nimi:slot-change', onSlotChange)
  })
}, { immediate: true })

watch([() => props.scope, activeSlotId, revision], async ([scope, slotId], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  syncSlotState()
  snapshot.value = undefined
  error.value = ''
  if (!scope || !slotId) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const value = await scope.client.aiConfig.get({ slotId })
    if (current && !scope.signal.aborted) snapshot.value = value
  } catch (cause) {
    if (current && !scope.signal.aborted) error.value = String(cause)
  } finally {
    if (current) loading.value = false
  }
}, { immediate: true })

const capability = computed(() => (activeSlotId.value ? `${activeSlotId.value}.generate` : ''))
const currentSelection = computed<NimiAIConfigEffectiveSelection | undefined>(
  () => snapshot.value?.effectiveSelections.find(s => s.capabilityContract === capability.value),
)
const currentIntent = computed<NimiPortableAppAIConfigIntent | undefined>(
  () => snapshot.value?.config?.capabilities.find(s => s.capabilityContract === capability.value),
)
const selectionLabel = computed(() => {
  if (snapshot.value) {
    const s = currentSelection.value
    const intent = currentIntent.value
    if (!intent) return copy('Unconfigured', '未配置')
    if (!s) return copy('Configured · unavailable', '已配置，暂不可用')
    const resource = s.resource
    const label = resource?.oneofKind === 'local' ? resource.local.label
      : resource?.oneofKind === 'cloud' ? (resource.cloud.target.label || resource.cloud.target.target.modelId)
      : resource?.oneofKind === 'external' ? (resource.external.target.displayName || resource.external.target.targetRef) : ''
    let state: string
    if (s.state === 'ready') {
      state = copy('Ready', '已就绪')
    } else if (s.state === 'missing') {
      state = copy('Select an available model', '请选择可用模型')
    } else if (s.state === 'blocked' && s.reasons.includes('AI_LOCAL_CAPABILITY_MISMATCH')) {
      state = copy('Model lacks required features', '模型缺少所需能力')
    } else {
      state = copy('Configured · not ready', '已配置，暂未就绪')
    }
    return [label, state].filter(Boolean).join(' · ')
  }
  const slot = slotState.value
  if (slot) {
    if (slot.source === 'unset') return copy('Unconfigured', '未配置')
    const state = slot.posture.endsWith('-configured')
      ? copy('Ready', '已就绪')
      : copy('Configured · not ready', '已配置，暂未就绪')
    return [slot.modelName, state].filter(Boolean).join(' · ')
  }
  return loading.value ? copy('Loading…', '正在加载…') : copy('Unconfigured', '未配置')
})

function openShellDrawer() {
  const slotId = activeSlotId.value
  if (!props.shell || !slotId) return
  props.shell.openModelDrawer(slotId)
}
</script>
<template>
  <NModal :show="true" preset="card" :title="copy('Nimi model settings', 'Nimi 模型配置')" class="nimi-model-settings"
    :mask-closable="true" :closable="true" @update:show="v => { if (!v) emit('close') }">
    <template #header-extra><DocHelpButton topic="models" test-id="model-manager-help-button" /></template>
    <div class="settings-body">
      <label>{{ copy('Task', '任务') }}
        <NSelect v-model:value="active" :options="titles" :aria-label="copy('Task', '任务')" />
      </label>
      <FunctionModelManagerUI v-if="active === 'function'" />
      <template v-else-if="scope && activeSlotId">
        <div v-if="shell" class="shell-slot-row">
          <nimi-model-pill v-if="activeSlotId === 'image'" slot-id="image" />
          <nimi-model-pill v-else-if="activeSlotId === 'video'" slot-id="video" />
          <nimi-model-pill v-else slot-id="text" />
          <NButton size="small" @click="openShellDrawer">{{ copy('Open Nimi model switcher', '打开 Nimi 模型切换器') }}</NButton>
        </div>
        <p role="status">{{ copy('Current selection', '当前选择') }} · {{ selectionLabel }}</p>
      </template>
      <p v-else role="status">{{ copy('Reconnect to change models.', '重新连接后即可更改模型。') }}</p>
      <div v-if="error" role="alert">{{ error }}
        <NButton size="small" @click="error = ''; revision++">{{ t('common.retry') }}</NButton>
      </div>
    </div>
  </NModal>
</template>
<style>
.nimi-model-settings { width: min(34rem, calc(100vw - 2rem)); max-height: min(85dvh, 44rem); overflow: auto; }
</style>
<style scoped>
.settings-body, label { display: grid; gap: .5rem; }
.settings-body { gap: 1rem; }
.shell-slot-row { display: flex; align-items: center; justify-content: space-between; gap: .75rem; flex-wrap: wrap; }
</style>
