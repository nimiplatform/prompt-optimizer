<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { NButton, NSelect } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import type { NimiAppScope } from '@nimiplatform/kit/core/app-session'
import {
  createNimiLocalAIConfigCapabilityIntent, createNimiCloudAIConfigCapabilityIntent,
  createNimiExternalAIConfigCapabilityIntent, runtimeAIConfigStructToJson,
  type NimiAIConfigOptionsResult, type NimiPortableAppAIConfigIntent,
} from '@nimiplatform/kit/core/sdk-contract'

const props = defineProps<{ scope: NimiAppScope; capability: string; intent?: NimiPortableAppAIConfigIntent; disabled: boolean }>()
const emit = defineEmits<{ save: [intent: NimiPortableAppAIConfigIntent] }>()
const { locale, t } = useI18n()
const copy = (en: string, zh: string) => locale.value.startsWith('zh') ? zh : en
type Route = 'local' | 'cloud' | 'external'
const route = ref<Route>(props.intent?.route.oneofKind || 'local')
const source = ref('')
const target = ref<number | null>(null)
const sources = shallowRef<NimiAIConfigOptionsResult>()
const targets = shallowRef<NimiAIConfigOptionsResult>()
const sourceQuery = ref('')
const targetQuery = ref('')
const error = ref('')
const retry = ref(0)
const base = computed(() => ({
  capabilityContract: props.capability,
  requiredFeatures: [...(props.intent?.requiredFeatures ?? [])],
  defaults: runtimeAIConfigStructToJson(props.intent?.defaults),
}))
const routeOptions = computed(() => [
  { value: 'local', label: copy('Primary PC model', '主电脑本机模型') },
  { value: 'cloud', label: copy('Cloud connector', '云端连接器') },
  { value: 'external', label: copy('External executor', '外部执行器') },
])
watch([route, sourceQuery, retry], async ([r, search], _, invalidate) => {
  const scope = props.scope
  let current = true
  invalidate(() => { current = false })
  sources.value = undefined
  source.value = ''
  error.value = ''
  try {
    const result = await scope.client.aiConfig.listOptions({ capabilityContract: props.capability, search,
      kind: r === 'local' ? 'local-loadouts' : r === 'cloud' ? 'cloud-connectors' : 'external-executors' })
    if (current && !scope.signal.aborted) sources.value = result
  } catch (cause) { if (current && !scope.signal.aborted) error.value = String(cause) }
}, { immediate: true })
watch([source, targetQuery, retry], async ([key, search], _, invalidate) => {
  let current = true
  invalidate(() => { current = false })
  targets.value = undefined
  target.value = null
  if (!key || route.value === 'local') return
  const scope = props.scope
  try {
    const result = await scope.client.aiConfig.listOptions(route.value === 'cloud'
      ? { kind: 'cloud-targets', connectorRef: key, capabilityContract: props.capability, search }
      : { kind: 'external-targets', executorRef: key, capabilityContract: props.capability, search })
    if (current && !scope.signal.aborted) targets.value = result
  } catch (cause) { if (current && !scope.signal.aborted) error.value = String(cause) }
})
const sourceOptions = computed(() => {
  const result = sources.value
  if (result?.kind === 'cloud-connectors') return result.options.map(x => ({ value: x.connectorRef, label: x.label, disabled: x.state === 'blocked' }))
  if (result?.kind === 'external-executors') return result.options.map(x => ({ value: x.executorRef, label: x.displayName, disabled: x.state === 'blocked' }))
  return []
})
const targetOptions = computed(() => {
  const result = targets.value
  if (result?.kind === 'cloud-targets') return result.options.map((x, i) => ({ value: i, label: x.label, disabled: x.state === 'blocked' }))
  if (result?.kind === 'external-targets') return result.options.map((x, i) => ({ value: i, label: x.displayName, disabled: x.state === 'blocked' }))
  return []
})
function save() {
  if (route.value === 'local') return emit('save', createNimiLocalAIConfigCapabilityIntent(base.value))
  const index = target.value
  if (index === null) return
  if (targets.value?.kind === 'cloud-targets') {
    const option = targets.value.options[index]
    emit('save', createNimiCloudAIConfigCapabilityIntent({ ...base.value, connectorRef: option.connectorRef,
      implementation: option.implementation, providerModelTarget: option.providerModelTarget }))
  } else if (targets.value?.kind === 'external-targets') {
    const option = targets.value.options[index]
    emit('save', createNimiExternalAIConfigCapabilityIntent({ ...base.value, executorRef: option.executorRef, targetRef: option.targetRef }))
  }
}
</script>
<template>
  <label>{{ copy('Run on', '运行位置') }}
    <NSelect v-model:value="route" :disabled="disabled" :options="routeOptions" />
  </label>
  <p v-if="route === 'local'">{{ copy('Uses the model assigned to this task on your primary PC.', '使用主电脑为此任务分配的本机模型。') }}
    <span v-if="sources?.kind === 'local-loadouts'">{{ sources.options.map(x => x.label).join(' · ') }}</span>
  </p>
  <template v-else>
    <label>{{ route === 'cloud' ? copy('Connector', '连接器') : copy('Executor', '执行器') }}
      <NSelect :value="source || null" :disabled="disabled" :options="sourceOptions" filterable remote :loading="!sources && !error"
        @search="sourceQuery = $event" @update:value="value => { source = value; targetQuery = '' }" />
    </label>
    <label>{{ copy('Model', '模型') }}
      <NSelect v-model:value="target" :disabled="disabled || !source" :options="targetOptions" filterable remote
        :loading="Boolean(source) && !targets && !error" @search="targetQuery = $event" />
    </label>
    <small v-if="sources?.truncated || targets?.truncated">{{ copy('Type a name to narrow the results.', '输入名称以筛选更多结果。') }}</small>
  </template>
  <p v-if="error" role="alert">{{ error }} <NButton size="small" @click="retry++">{{ t('common.retry') }}</NButton></p>
  <NButton type="primary" :disabled="disabled || (route === 'local' ? sources?.kind !== 'local-loadouts' || !sources.options.length : target === null)" @click="save">{{ copy('Save selection', '保存选择') }}</NButton>
</template>
<style scoped>label { display: grid; gap: .5rem; }</style>
