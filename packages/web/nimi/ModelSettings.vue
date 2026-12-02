<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { NButton, NInput, NModal, NSelect } from 'naive-ui'
import { useI18n } from 'vue-i18n'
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
  if (!s) return copy('Unconfigured', '未配置')
  const resource = s.resource
  const label = resource?.oneofKind === 'local' ? resource.local.label
    : resource?.oneofKind === 'cloud' ? resource.cloud.target.label
    : resource?.oneofKind === 'external' ? resource.external.target.displayName : ''
  const state = {
    ready: copy('Ready', '已就绪'), missing: copy('Missing', '缺少模型'),
    blocked: copy('Blocked', '受阻'), unavailable: copy('Unavailable', '不可用'),
  }[s.state]
  return [label, state, ...s.reasons].filter(Boolean).join(' · ')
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
          <NSelect :value="selected || snapshot?.record?.configRef" :options="records" filterable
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
