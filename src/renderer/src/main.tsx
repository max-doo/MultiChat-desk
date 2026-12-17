import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './assets/index.css'
import './utils/macEditingDefaults'
import { initializeAppearance } from './store/appearanceStore'

initializeAppearance()

// dev-only：Worker UI playground 挂载（#dev-worker-ui hash 触发），不进生产路径。
const DevWorkerUiPlayground = import.meta.env.DEV
  ? React.lazy(() => import('./components/workbench/agent/__dev__/WorkerUiPlayground'))
  : null

window.addEventListener('error', (event) => {
  console.error('Global Error:', event.error || event.message)
})
window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled Promise Rejection:', event.reason)
})

// 平台类用于按平台收敛 CSS；native-drag 只在主窗口类页面启用原生 app-region
// 拖动——#quick / #diagnostics / #toolbar 辅助窗口仍走 JS IPC 拖动（面板内
// DOM 拖拽依赖 pointer 事件，而原生 drag 区域在 Windows 上按非客户区命中、
// 事件不进渲染进程）。
const windowHash = window.location.hash
const isAuxWindow = windowHash === '#quick' || windowHash === '#toolbar' || windowHash === '#diagnostics'
if (window.api?.platform) {
  document.body.classList.add(`platform-${window.api.platform}`)
}
if (!isAuxWindow && window.api?.platform === 'win32') {
  document.body.classList.add('native-drag')
}

const showWorkerUiPlayground = import.meta.env.DEV && window.location.hash === '#dev-worker-ui'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {showWorkerUiPlayground && DevWorkerUiPlayground ? (
      <React.Suspense fallback={null}>
        <DevWorkerUiPlayground />
      </React.Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>
)

