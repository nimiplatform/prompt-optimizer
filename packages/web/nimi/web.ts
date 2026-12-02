import { createWebNimiAppSession, type NimiRemoteAppConfig } from '@nimiplatform/kit/auth/app/web'

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig

const session = createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__)
let dispose = () => session.dispose()
let active = true

// The SDK must consume the original callback URL before Vue installs hash history.
void session.start().then(async () => {
  const { mountOptimizer } = await import('./mount')
  if (active) dispose = mountOptimizer(session)
})
if (import.meta.hot) import.meta.hot.dispose(() => { active = false; dispose() })
