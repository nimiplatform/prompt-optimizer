<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { NButton, NInput, NModal, NSelect } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { modelConfigCapabilityPosture, runModelConfigCurrentMachineLocalAction } from '@nimiplatform/kit/features/model-config/headless'
import { DocHelpButton, FunctionModelManagerUI } from '@prompt-optimizer/ui'
import type { NimiAppScope } from '@nimiplatform/kit/core/app-session'
import type { NimiAIConfigSnapshot, NimiPortableAppAIConfigIntent } from '@nimiplatform/kit/core/sdk-contract'
import RoutePicker from './RoutePicker.vue'

const props = defineProps<{
  scope: NimiAppScope | null
  tab: 'text' | 'image' | 'video' | 'function'
  configId?: string
  openHomeModels?: () => Promise<void>
}>()
const emit = defineEmits<{ close: []; saved: [] }>()
const { locale, t } = useI18n()
const copy = (en: string, zh: string) => locale.value.startsWith('zh') ? zh : en
const titles = computed(() => [
  { value: 'text', label: t('modelManager.textModels') },
  { value: 'image', label: t('modelManager.imageModels') },
  { value: 'video', label: t('video.models') },
  { value: 'function', label: t('modelManager.functionModels') },
])
const active = ref(props.tab)
const selected = ref(props.configId || '')
const snapshot = shallowRef<NimiAIConfigSnapshot>()
const records = computed(() => (snapshot.value?.records ?? []).map(r => ({
  label: r.name + (r.isDefault ? copy(' (default)', '（默认）') : ''), value: r.configRef,
})))
watch([active, selected], () => { localNotice.value = '' })
const error = ref('')
const pending = ref(false)
const loading = ref(false)
const creating = ref(false)
const name = ref('')
const revision = ref(0)
watch(() => [props.tab, props.configId] as const, ([tab, id]) => {
  active.value = tab
  if (id) selected.value = id
})
watch([() => props.scope, selected, revision], async ([scope, configRef], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  snapshot.value = undefined
  if (!scope) return
  loading.value = true
  try {
    const value = await scope.client.aiConfig.get({ includeRecords: true, ...(configRef ? { configRef } : {}) })
    if (current && !scope.signal.aborted) snapshot.value = value
  } catch (cause) {
    if (current && !scope.signal.aborted) error.value = String(cause)
  } finally { if (current) loading.value = false }
}, { immediate: true })
const capability = computed(() => active.value + '.generate')
const currentSelection = computed(() => snapshot.value?.effectiveSelections.find(s => s.capabilityContract === capability.value))
const currentIntent = computed(() => snapshot.value?.config?.capabilities.find(s => s.capabilityContract === capability.value))
const selectionLabel = computed(() => {
  const s = currentSelection.value
  const posture = modelConfigCapabilityPosture(currentIntent.value, s ?? null)
  if (posture === 'not-configured') return copy('Unconfigured', '未配置')
  if (!s) return copy('Configured · unavailable', '已配置，暂不可用')
  const resource = s.resource
  const label = resource?.oneofKind === 'local' ? resource.local.label
    : resource?.oneofKind === 'cloud' ? resource.cloud.target.label
    : resource?.oneofKind === 'external' ? resource.external.target.displayName : ''
  let state: string
  switch (posture) {
    case 'local-configured':
    case 'cloud-configured':
    case 'external-configured':
      state = copy('Ready', '已就绪')
      break
    case 'local-selection-missing':
    case 'cloud-selection-missing':
    case 'external-selection-missing':
      state = copy('Select an available model', '请选择可用模型')
      break
    case 'local-feature-mismatch':
      state = copy('Model lacks required features', '模型缺少所需能力')
      break
    default:
      state = copy('Configured · not ready', '已配置，暂未就绪')
  }
  return [label, state].filter(Boolean).join(' · ')
})
async function save(intent?: NimiPortableAppAIConfigIntent) {
  const scope = props.scope
  const current = snapshot.value
  if (!scope || !current || pending.value) return
  pending.value = true
  error.value = ''
  try {
    const capabilities = current.config?.capabilities ?? []
    const result = await scope.client.aiConfig.overwrite(intent ? {
      expectedRevision: current.revision,
      ...(current.record ? { record: { action: 'save', configRef: current.record.configRef } } : {}),
      capabilities: [...capabilities.filter(c => c.capabilityContract !== intent.capabilityContract), intent],
    } : {
      expectedRevision: '0', record: { action: 'create', name: name.value.trim() }, capabilities,
    })
    if (scope.signal.aborted) return
    if (result.outcome === 'committed') {
      selected.value = result.record?.configRef || ''
      creating.value = false
      name.value = ''
      emit('saved')
    } else {
      error.value = copy('Configuration changed or the name is already in use. Review the current settings.', '配置已变更或名称已被使用，请核对当前设置。')
    }
    revision.value++
  } catch (cause) { if (!scope.signal.aborted) error.value = String(cause) }
  finally { pending.value = false }
}
const localNotice = ref('')
async function applyCurrentLocal() {
  const scope = props.scope
  const owner = snapshot.value
  if (!scope || !owner || pending.value) return
  const configRef = owner.record?.configRef
  pending.value = true
  error.value = localNotice.value = ''
  try {
    const result = await runModelConfigCurrentMachineLocalAction({
      capabilityContracts: [capability.value],
      capabilities: owner.config?.capabilities ?? [],
      revision: owner.revision,
      listOptions: query => scope.client.aiConfig.listOptions(query),
      onOverwrite: input => scope.client.aiConfig.overwrite({
        ...input, ...(configRef ? { record: { action: 'save', configRef } } : {}),
      }),
      isCurrent: () => !scope.signal.aborted && props.scope === scope && snapshot.value === owner,
    })
    if (scope.signal.aborted) return
    if (result.outcome === 'committed') {
      emit('saved')
      localNotice.value = copy('Local selection saved.', '已保存本机模型选择。')
    } else if (result.outcome === 'no-selection') {
      localNotice.value = copy('Choose a local model for this task in Nimi Home first.', '先在 Nimi Home 为此任务选择本机模型。')
    } else if (result.outcome === 'no-change') {
      localNotice.value = copy('Already using the current local selection.', '已使用当前本机模型。')
    } else {
      error.value = copy('Configuration changed. Review the latest selection and try again.', '配置已变更，请核对最新选择后重试。')
    }
    revision.value++
  } catch (cause) { if (!scope.signal.aborted) error.value = String(cause) }
  finally { pending.value = false }
}
async function openHome() {
  try { await props.openHomeModels?.() } catch (cause) { error.value = String(cause) }
}
</script>
<template>
  <NModal :show="true" preset="card" :title="copy('Nimi model settings', 'Nimi 模型配置')" class="nimi-model-settings"
    :mask-closable="!pending" :closable="!pending" @update:show="v => { if (!v) emit('close') }">
    <template #header-extra><DocHelpButton topic="models" test-id="model-manager-help-button" /></template>
    <div class="settings-body">
      <label>{{ copy('Task', '任务') }}
        <NSelect v-model:value="active" :options="titles" :disabled="pending" :aria-label="copy('Task', '任务')" />
      </label>
      <FunctionModelManagerUI v-if="active === 'function'" />
      <template v-else-if="scope">
        <label>{{ copy('Configuration', '模型配置') }}
          <NSelect :placeholder="copy('Choose a configuration', '选择模型配置')" :value="selected || snapshot?.record?.configRef" :options="records" filterable
            :aria-label="copy('Configuration', '模型配置')" :disabled="pending || loading" :loading="loading"
            @update:value="value => { error = ''; selected = value }" />
        </label>
        <NButton v-if="!creating" :disabled="pending || !snapshot" @click="creating = true">{{ copy('Add configuration for comparison', '添加对比用配置') }}</NButton>
        <form v-else class="new-record" @submit.prevent="save()">
          <NInput v-model:value="name" :maxlength="128" :placeholder="copy('New configuration name', '新配置名称')" />
          <NButton attr-type="submit" :disabled="pending || !name.trim()">{{ copy('Create', '创建') }}</NButton>
          <NButton :disabled="pending" @click="creating = false">{{ t('common.cancel') }}</NButton>
        </form>
        <template v-if="snapshot">
          <p>{{ copy('Current selection', '当前选择') }} · {{ selectionLabel }}</p>
          <NButton :disabled="pending || loading" @click="applyCurrentLocal">{{ copy('Use current local model', '应用当前本机模型') }}</NButton>
          <p v-if="localNotice" role="status">{{ localNotice }}</p>
          <RoutePicker :key="(snapshot.record?.configRef || '') + capability + snapshot.revision" :scope="scope" :capability="capability"
            :intent="currentIntent" :disabled="pending" @save="save" />
        </template>
        <NButton v-if="openHomeModels" @click="openHome">{{ copy('Manage models in Nimi Home', '在 Nimi Home 管理模型') }}</NButton>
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
.new-record { display: flex; gap: .5rem; }
</style>
