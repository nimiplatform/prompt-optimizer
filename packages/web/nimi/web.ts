import { createWebNimiAppSession, type NimiRemoteAppConfig } from '@nimiplatform/kit/auth/app/web'
import { mountOptimizer } from './mount'

declare const __NIMI_APP_WEB_CONFIG__: NimiRemoteAppConfig
const dispose = mountOptimizer(createWebNimiAppSession(__NIMI_APP_WEB_CONFIG__))
if (import.meta.hot) import.meta.hot.dispose(dispose)
