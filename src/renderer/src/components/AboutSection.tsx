import { useCallback, useEffect, useState } from 'react'
import { AppIcon } from './icons/AppIcon'
import {
  checkForUpdateAction,
  hasUpdateCandidate,
  openDmgUpdateAction,
  openUpdateModal,
  updatePercent,
  useUpdateState
} from '../hooks/useUpdateState'
import type { UpdateState } from '../../../shared/types/update'

const RELEASES_URL = 'https://github.com/max-doo/MultiChat-desk/releases'

const secondaryActionClass =
  'flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:bg-white/5'
const primaryActionClass =
  'flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary-fill px-4 text-body font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'

function statusText(state: UpdateState): string {
  switch (state.phase) {
    case 'checking':
      return '正在检查更新…'
    case 'available':
      return '有新版本可用'
    case 'downloading': {
      const percent = updatePercent(state)
      const suffix = window.api.platform === 'darwin'
        ? ' · 下载后打开 DMG'
        : ' · 下载后等待安装'
      return `正在下载${percent === null ? '' : ` ${percent}%`}${suffix}`
    }
    case 'verifying':
      return '正在校验更新包'
    case 'readyToInstall':
    case 'preparingQuit':
      return state.problem?.reason ?? '已下载，等待安装'
    case 'installing':
      return '正在启动安装程序'
    case 'openingDmg':
      return '正在打开 DMG'
    case 'dmgReady':
      return state.problem?.reason ?? 'DMG 已下载，请手动替换应用'
    case 'error':
      return state.problem?.reason ?? '检查失败，请稍后重试'
    case 'unavailable':
      return state.problem?.reason ?? '当前无法获取可用更新'
    case 'upToDate':
      return '当前已是最新版本'
    default:
      return '后台会定期检查更新'
  }
}

function actionLabel(state: UpdateState): string {
  switch (state.phase) {
    case 'downloading':
    case 'verifying':
      return '查看进度'
    case 'readyToInstall':
    case 'preparingQuit':
      return '待安装'
    case 'installing':
      return '安装中'
    case 'openingDmg':
      return '打开中'
    case 'dmgReady':
      return '打开 DMG'
    case 'error':
    case 'unavailable':
      return '查看详情'
    default:
      return '更新'
  }
}

export default function AboutSection(): JSX.Element {
  const [currentVersion, setCurrentVersion] = useState('')
  const state = useUpdateState()

  useEffect(() => {
    void window.api.getAppVersion().then((result) => {
      if (result.success && result.data) {
        setCurrentVersion(result.data)
      }
    })
  }, [])

  const handleCheck = useCallback(async () => {
    const response = await checkForUpdateAction()
    if (!response.success) {
      console.error('[Updater] 检查更新失败:', response.error)
    }
  }, [])

  const handleOpenReleases = useCallback(() => {
    void window.api.openExternal(RELEASES_URL).catch(() => undefined)
  }, [])

  const handleOpenDetails = useCallback((trigger: HTMLElement): void => {
    if (state.phase === 'dmgReady' && state.candidate) {
      void openDmgUpdateAction(state.candidate.id)
        .then((response) => {
          if (!response.success) openUpdateModal(trigger)
        })
        .catch(() => openUpdateModal(trigger))
      return
    }
    openUpdateModal(trigger)
  }, [state.candidate, state.phase])

  const hasCandidate = hasUpdateCandidate(state)
  const isChecking = state.phase === 'checking'
  const mainActionDisabled =
    isChecking || state.phase === 'installing' || state.phase === 'openingDmg'

  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl glass-panel p-3">
      <AppIcon name="rocket_launch" size={20} className="text-primary shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2 truncate text-body font-medium text-text-primary">
          检查新版本
          {state.candidate && (
            <span className="whitespace-nowrap rounded-full border border-primary/20 bg-primary-fill/10 px-1.5 py-0.5 text-tiny font-medium text-primary">
              {state.candidate.tag}
            </span>
          )}
        </span>
        <span className={`truncate text-caption ${state.phase === 'error' ? 'text-red-500' : 'text-text-secondary'}`}>
          当前版本 v{currentVersion || state.currentVersion || '—'} · {statusText(state)}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={handleOpenReleases}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-caption text-text-secondary transition-colors hover:text-primary"
        >
          <span>GitHub Releases</span>
          <AppIcon name="open_in_new" size={12} />
        </button>
        {hasCandidate ? (
          <button
            type="button"
            disabled={mainActionDisabled}
            onClick={(event) => handleOpenDetails(event.currentTarget)}
            className={`${primaryActionClass} disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {!mainActionDisabled && (
              <AppIcon
                name={
                  state.phase === 'downloading'
                    ? 'download'
                    : state.phase === 'readyToInstall' || state.phase === 'preparingQuit'
                      ? 'schedule'
                      : 'arrow_upward'
                }
                size={14}
              />
            )}
            <span>{actionLabel(state)}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => { void handleCheck() }}
            disabled={isChecking}
            className={`${secondaryActionClass} disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <AppIcon name="refresh" size={14} />
            <span>{isChecking ? '检查中…' : state.phase === 'error' ? '重试' : '检查更新'}</span>
          </button>
        )}
      </div>
    </div>
  )
}
