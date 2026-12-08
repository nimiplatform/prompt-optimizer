<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  getNimiShell,
  waitForNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiShellElement,
} from '@nimiplatform/app-shell'
import { refreshPromptOptimizerNimiModels } from '@prompt-optimizer/core'
import { PromptOptimizerApp, runtimeAvailableKey } from '@prompt-optimizer/ui'
import ModelSettings from './ModelSettings.vue'

const EMPTY_SNAPSHOT: NimiAppSessionSnapshot = {
  identity: { status: 'checking' },
  runtime: { status: 'disconnected' },
  busy: 'none',
  issue: null,
  pendingRevocation: false,
  webView: null,
}

const props = defineProps<{ shell?: NimiShellElement }>()
const { locale } = useI18n()
const copy = (en: string, zh: string) => locale.value.startsWith('zh') ? zh : en
const instance = getCurrentInstance()

const activeShell = shallowRef<NimiShellElement | null>(props.shell ?? getNimiShell())
const snapshot = shallowRef<NimiAppSessionSnapshot>(activeShell.value?.snapshot ?? EMPTY_SNAPSHOT)
const scope = shallowRef<NimiAppScope | null>(activeShell.value?.scope ?? null)
const view = computed(() =>
  snapshot.value.webView?.viewKey
  ?? (scope.value && snapshot.value.identity.status === 'signed-in' ? snapshot.value.identity.viewKey : null)
  ?? scope.value?.viewKey
  ?? null,
)
provide(runtimeAvailableKey, computed(() => Boolean(scope.value)))

const activeSlot = computed<'text' | 'image' | 'video'>(() => {
  const path = (instance?.appContext.config.globalProperties.$route as { path?: string } | undefined)?.path ?? ''
  if (path.startsWith('/image')) return 'image'
  if (path.startsWith('/video')) return 'video'
  return 'text'
})

const workspace = ref<InstanceType<typeof PromptOptimizerApp>>()
let admittedView: string | null = null
const changingView = ref(false)
const error = ref('')
const modelsRead = ref(false)
const textReady = ref(false)
let detachShell: (() => void) | undefined
const mountAbort = new AbortController()

function syncFromShell(shell: NimiShellElement) {
  snapshot.value = shell.snapshot
  scope.value = shell.scope
}

async function refreshModels() {
  const current = scope.value
  if (!current) return
  try {
    const records = await refreshPromptOptimizerNimiModels()
    if (current.signal.aborted) return
    const textSlot = activeShell.value?.getSlotState('text')
    textReady.value = Boolean(
      records?.some(record => record.effectiveSelections.some(
        slot => slot.capabilityContract === 'text.generate' && slot.state === 'ready',
      ))
      || (textSlot && textSlot.source !== 'unset' && textSlot.posture.endsWith('-configured')),
    )
    error.value = ''
    window.dispatchEvent(new Event('nimi-models-updated'))
  } catch (cause) {
    if (!current.signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!current.signal.aborted) modelsRead.value = true
  }
}

function attachShell(shell: NimiShellElement) {
  detachShell?.()
  activeShell.value = shell
  syncFromShell(shell)
  const onReady = () => {
    syncFromShell(shell)
    void refreshModels()
  }
  const onScopeChange = (event: CustomEvent<{ readonly scope: NimiAppScope | null }>) => {
    snapshot.value = shell.snapshot
    scope.value = event.detail.scope
  }
  const onStateChange = (event: CustomEvent<{ readonly snapshot: NimiAppSessionSnapshot }>) => {
    snapshot.value = event.detail.snapshot
    scope.value = shell.scope
  }
  const onSlotChange = () => {
    void refreshModels()
  }
  shell.addEventListener('nimi:ready', onReady)
  shell.addEventListener('nimi:scope-change', onScopeChange)
  shell.addEventListener('nimi:state-change', onStateChange)
  shell.addEventListener('nimi:slot-change', onSlotChange)
  detachShell = () => {
    shell.removeEventListener('nimi:ready', onReady)
    shell.removeEventListener('nimi:scope-change', onScopeChange)
    shell.removeEventListener('nimi:state-change', onStateChange)
    shell.removeEventListener('nimi:slot-change', onSlotChange)
  }
}

watch([view, () => snapshot.value.identity.status, () => snapshot.value.busy, () => snapshot.value.pendingRevocation], ([key, identityStatus, busy, pendingRevocation]) => {
  if (!key) {
    modelsRead.value = false
    if (admittedView && identityStatus === 'signed-out' && busy === 'none' && !pendingRevocation) window.location.reload()
    return
  }
  // The upstream Pinia stores and function-model preferences live for the page.
  // A different admitted account/PC must start with a fresh workspace.
  if (admittedView && admittedView !== key) {
    changingView.value = true
    window.location.reload()
    return
  }
  admittedView = key
}, { immediate: true })

watch(scope, current => {
  if (!current || changingView.value) return
  void refreshModels()
  if (workspace.value) void workspace.value.saveDrafts()
}, { immediate: true })

onMounted(() => {
  const existing = activeShell.value ?? getNimiShell()
  if (existing) {
    attachShell(existing)
  } else {
    void waitForNimiShell({ signal: mountAbort.signal }).then(shell => {
      if (!mountAbort.signal.aborted) attachShell(shell)
    }).catch(() => {})
  }
  window.addEventListener('focus', refreshModels)
})

onBeforeUnmount(() => {
  mountAbort.abort()
  detachShell?.()
  window.removeEventListener('focus', refreshModels)
})
</script>

<template>
  <PromptOptimizerApp v-if="view && modelsRead && !changingView" :key="view" ref="workspace">
    <template #connection>
      <nav class="connection" aria-label="Nimi">
        <nimi-model-pill v-if="activeSlot === 'image'" slot-id="image" />
        <nimi-model-pill v-else-if="activeSlot === 'video'" slot-id="video" />
        <nimi-model-pill v-else slot-id="text" />
        <nimi-status-pill variant="compact" align="end" />
        <button v-if="scope && !textReady" type="button" @click="activeShell?.openModelDrawer('text')">{{ copy('Set up a text model', '配置文本模型') }}</button>
        <span v-if="error" role="alert">{{ error }}</span>
        <button v-if="scope && error" type="button" @click="refreshModels">{{ copy('Refresh models', '刷新模型') }}</button>
      </nav>
    </template>
    <template #models="{ show, close, tab, configId }">
      <ModelSettings v-if="show" :shell="activeShell" :scope="scope" :tab="tab" :config-id="configId"
        @close="close" />
    </template>
  </PromptOptimizerApp>
  <main v-else class="workspace-status">
    <div class="status-card">
      <h1>Prompt Optimizer</h1>
      <p role="status" aria-live="polite">
        <template v-if="scope">{{ copy('Loading model configurations…', '正在读取模型配置…') }}</template>
        <template v-else>{{ copy('Waiting for Nimi connection…', '正在等待 Nimi 连接…') }}</template>
      </p>
    </div>
  </main>
</template>

<style scoped>
.connection { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem .75rem; padding: .25rem 1rem; font: inherit; font-size: .8rem; }
.connection button { text-decoration: underline; cursor: pointer; }
.workspace-status { min-height: 100dvh; display: grid; place-items: center; padding: 1.5rem; font-family: system-ui, sans-serif; }
.status-card { width: min(100%, 28rem); padding: clamp(1.4rem, 4vw, 2.5rem); border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 1rem; }
.status-card h1 { margin: 0 0 .8rem; line-height: 1.12; letter-spacing: -.025em; }
.status-card p { margin: .75rem 0; line-height: 1.55; }
</style>
