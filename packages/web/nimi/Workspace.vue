<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { NimiAppSession } from '@nimiplatform/kit/core/app-session'
import { refreshPromptOptimizerNimiModels } from '@prompt-optimizer/core'
import { PromptOptimizerApp, runtimeAvailableKey } from '@prompt-optimizer/ui'
import ModelSettings from './ModelSettings.vue'

const props = defineProps<{ session: NimiAppSession; openHomeModels?: () => Promise<void> }>()
const { locale } = useI18n()
const copy = (en: string, zh: string) => locale.value.startsWith('zh') ? zh : en
const session = props.session
const snapshot = shallowRef(session.getSnapshot())
const scope = computed(() => snapshot.value.runtime.status === 'connected' ? snapshot.value.runtime.scope : null)
const view = computed(() => snapshot.value.webView?.viewKey ??
  (scope.value && snapshot.value.identity.status === 'signed-in' ? snapshot.value.identity.viewKey : null))
provide(runtimeAvailableKey, computed(() => Boolean(scope.value)))
const workspace = ref<InstanceType<typeof PromptOptimizerApp>>()
let admittedView: string | null = null
const changingView = ref(false)
const error = ref('')
const modelsRead = ref(false)
const textReady = ref(false)
const account = session.account
let off: (() => void) | undefined

async function refreshModels() {
  const current = scope.value
  if (!current) return
  try {
    const records = await refreshPromptOptimizerNimiModels()
    if (current.signal.aborted || !records) return
    textReady.value = records.some(record => record.effectiveSelections.some(
      slot => slot.capabilityContract === 'text.generate' && slot.state === 'ready',
    ))
    error.value = ''
    window.dispatchEvent(new Event('nimi-models-updated'))
  } catch (cause) {
    if (!current.signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (!current.signal.aborted) modelsRead.value = true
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
  off = session.subscribe(() => { snapshot.value = session.getSnapshot() })
  if (account.kind === 'home-managed') void session.start()
  window.addEventListener('focus', refreshModels)
})
onBeforeUnmount(() => { off?.(); window.removeEventListener('focus', refreshModels) })
const signedIn = computed(() => snapshot.value.identity.status === 'signed-in')
const currentUser = computed(() => snapshot.value.identity.status === 'signed-in' && snapshot.value.identity.user?.displayName)
const connecting = computed(() => snapshot.value.runtime.status === 'connecting' || snapshot.value.runtime.status === 'recovering')
</script>

<template>
  <PromptOptimizerApp v-if="view && modelsRead && !changingView" :key="view" ref="workspace">
    <template #connection>
      <nav class="connection" aria-label="Nimi">
        <span role="status">{{ scope ? copy('Connected to Nimi', '已连接 Nimi') : connecting ? copy('Reconnecting · You can edit your draft', '正在重连，可继续编辑草稿') : copy('Offline · Reconnect to save or run', '连接已断开，重连后可保存并运行') }}</span>
        <button v-if="!scope && !connecting" type="button" @click="session.connectRuntime()">{{ copy('Reconnect', '重新连接') }}</button>
        <button v-if="scope && !textReady" type="button" @click="workspace?.openModelManager('text')">{{ copy('Set up a text model', '配置文本模型') }}</button>
        <details v-if="account.kind === 'app-session'" class="account-menu">
          <summary>{{ copy('Connection', '连接设置') }}</summary>
          <div>
            <strong v-if="currentUser">{{ currentUser }}</strong>
            <button v-if="scope" type="button" @click="session.disconnectRuntime()">{{ copy('Disconnect', '断开连接') }}</button>
            <button type="button" @click="account.signOut()">{{ copy('Sign out', '退出登录') }}</button>
          </div>
        </details>
        <span v-if="error" role="alert">{{ error }}</span>
        <button v-if="scope && error" type="button" @click="refreshModels">{{ copy('Refresh models', '刷新模型') }}</button>
      </nav>
    </template>
    <template #models="{ show, close, tab, configId }">
      <ModelSettings v-if="show" :scope="scope" :tab="tab" :config-id="configId" :open-home-models="openHomeModels"
        @close="close" @saved="refreshModels" />
    </template>
  </PromptOptimizerApp>
  <main v-else class="admission">
    <div class="admission-card">
      <h1>Prompt Optimizer</h1>
      <p role="status" aria-live="polite">
        <template v-if="scope">{{ copy('Loading model configurations…', '正在读取模型配置…') }}</template>
        <template v-else-if="snapshot.identity.status === 'checking'">{{ copy('Checking Nimi sign-in…', '正在检查 Nimi 登录状态…') }}</template>
        <template v-else-if="connecting">{{ copy('Connecting to your primary PC. Check Nimi Home for an approval request.', '正在连接主电脑。请在 Nimi Home 查看连接请求。') }}</template>
        <template v-else-if="signedIn">{{ copy('Connect to your primary PC to open your workspace.', '连接主电脑以打开工作区。') }}</template>
        <template v-else>{{ copy('Sign in to Nimi to open your workspace.', '登录 Nimi 以打开工作区。') }}</template>
      </p>
      <p v-if="snapshot.issue" role="alert">{{ snapshot.issue.reasonCode === 'RUNTIME_CLIENT_LOGIN_CANCELLED'
        ? copy('Sign-in canceled.', '已取消登录。')
        : snapshot.issue.area === 'runtime'
          ? copy('Your primary PC could not be reached. Check Nimi Home and retry.', '暂时无法连接主电脑，请检查 Nimi Home 后重试。')
          : copy('Sign-in did not finish. Try signing in again.', '登录未完成，请重新登录。') }}</p>
      <template v-if="snapshot.identity.status !== 'checking' && !scope">
        <button v-if="account.kind === 'home-managed'" @click="account.openAccountOwner()">{{ copy('Open Nimi Home', '打开 Nimi Home') }}</button>
        <button v-if="account.kind === 'home-managed'" @click="session.recheck()">{{ copy('Check connection', '检查连接') }}</button>
        <button v-if="account.kind === 'app-session' && !signedIn && !snapshot.pendingRevocation" :disabled="snapshot.busy !== 'none'" @click="account.signIn()">{{ copy('Sign in to Nimi', '登录 Nimi') }}</button>
        <button v-if="account.kind === 'app-session' && signedIn && !connecting" @click="session.connectRuntime()">{{ copy('Connect to primary PC', '连接主电脑') }}</button>
        <button v-if="account.kind === 'app-session' && snapshot.pendingRevocation" @click="account.signOut()">{{ copy('Finish signing out', '完成退出登录') }}</button>
        <button v-if="snapshot.busy === 'sign-in'" @click="session.cancelSignIn()">{{ copy('Cancel sign-in', '取消登录') }}</button>
        <button v-if="account.kind === 'app-session' && signedIn" @click="account.signOut()">{{ copy('Sign out', '退出登录') }}</button>
      </template>
    </div>
  </main>
</template>

<style scoped>
.connection { display: flex; align-items: center; flex-wrap: wrap; gap: .4rem 1rem; padding: .25rem 1rem; font: inherit; font-size: .8rem; }
.account-menu { position: relative; }
.account-menu summary { cursor: pointer; }
.account-menu > div { position: absolute; z-index: 6; right: 0; display: grid; gap: .5rem; padding: .8rem; white-space: nowrap; background: Canvas; color: CanvasText; border: 1px solid GrayText; border-radius: .5rem; }
.connection button { text-decoration: underline; cursor: pointer; }
.admission { min-height: 100dvh; display: grid; place-items: center; padding: 1.5rem; color-scheme: light dark; color: CanvasText; background: Canvas; font-family: system-ui, sans-serif; }
.admission-card { width: min(100%, 28rem); padding: clamp(1.4rem, 4vw, 2.5rem); border: 1px solid color-mix(in srgb, CanvasText 22%, Canvas); border-radius: 1rem; }
.admission h1 { margin: 0 0 .8rem; line-height: 1.12; letter-spacing: -.025em; }
.admission p { margin: .75rem 0; line-height: 1.55; }
.admission button { margin: .5rem .4rem 0 0; padding: .55rem .95rem; border: 1px solid color-mix(in srgb, CanvasText 40%, Canvas); color: CanvasText; background: Canvas; border-radius: .45rem; cursor: pointer; }
.admission button:first-of-type { background: CanvasText; color: Canvas; }
</style>
