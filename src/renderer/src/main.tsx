import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './assets/index.css'
import './utils/macEditingDefaults'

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

