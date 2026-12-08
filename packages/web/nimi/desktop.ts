import { bootstrapNimiOptimizer } from './mount'

const dispose = bootstrapNimiOptimizer()
if (import.meta.hot) import.meta.hot.dispose(dispose)
