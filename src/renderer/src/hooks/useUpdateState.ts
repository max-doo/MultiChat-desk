import { useSyncExternalStore } from 'react'
import type { UpdateResponse, UpdateState } from '../../../shared/types/update'

const INITIAL_STATE: UpdateState = {
  revision: 0,
  phase: 'idle',
  currentVersion: '',
  autoRestart: false
}

let currentState: UpdateState = INITIAL_STATE
let subscriptionStarted = false
const stateListeners = new Set<() => void>()

function acceptState(next: UpdateState): void {
  if (!next || typeof next.revision !== 'number' || typeof next.phase !== 'string') return
  if (next.revision < currentState.revision) return
  if (next.revision === currentState.revision && currentState.revision > 0) return
  currentState = next
  stateListeners.forEach((listener) => listener())
}

function ensureSubscription(): void {
  if (subscriptionStarted || typeof window === 'undefined' || !window.api?.onUpdateStateChange) return
  subscriptionStarted = true
  window.api.onUpdateStateChange(acceptState)
  void window.api.updateGetState()
    .then((response) => {
      if (response.success && response.data) acceptState(response.data)
    })
    .catch((error: unknown) => {
      console.error('[Updater] 读取更新状态失败:', error)
    })
}

function subscribeState(listener: () => void): () => void {
  ensureSubscription()
  stateListeners.add(listener)
  return () => stateListeners.delete(listener)
}

function getStateSnapshot(): UpdateState {
  return currentState
}

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribeState, getStateSnapshot, getStateSnapshot)
}

export function hasUpdateCandidate(state: UpdateState): boolean {
  return (
    Boolean(state.candidate) &&
    state.phase !== 'idle' &&
    state.phase !== 'checking' &&
    state.phase !== 'upToDate'
  )
}

export function updatePercent(state: UpdateState): number | null {
  const progress = state.progress
  if (!progress || !progress.total || progress.total <= 0) return null
  return Math.max(0, Math.min(100, Math.floor((progress.received / progress.total) * 100)))
}

export function isUpdateActivePhase(phase: UpdateState['phase']): boolean {
  return (
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'preparingQuit' ||
    phase === 'installing' ||
    phase === 'openingDmg'
  )
}

export function isUpdateProgressPhase(phase: UpdateState['phase']): boolean {
  return (
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'readyToInstall' ||
    phase === 'preparingQuit' ||
    phase === 'installing' ||
    phase === 'openingDmg' ||
    phase === 'dmgReady'
  )
}

let modalOpen = false
let modalTrigger: HTMLElement | null = null
const modalListeners = new Set<() => void>()

function emitModalState(): void {
  modalListeners.forEach((listener) => listener())
}

function subscribeModal(listener: () => void): () => void {
  modalListeners.add(listener)
  return () => modalListeners.delete(listener)
}

function getModalSnapshot(): boolean {
  return modalOpen
}

export function useUpdateModalOpen(): boolean {
  return useSyncExternalStore(subscribeModal, getModalSnapshot, getModalSnapshot)
}

export function getUpdateModalTrigger(): HTMLElement | null {
  return modalTrigger
}

export function openUpdateModal(trigger?: HTMLElement | null): void {
  if (!modalOpen) {
    const activeElement =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    modalTrigger = trigger ?? activeElement
  }
  if (modalOpen) return
  modalOpen = true
  emitModalState()
}

export function closeUpdateModal(): void {
  if (!modalOpen) return
  modalOpen = false
  emitModalState()
}

function applyResponse(response: UpdateResponse): UpdateResponse {
  if (response.data) acceptState(response.data)
  return response
}

export async function checkForUpdateAction(): Promise<UpdateResponse> {
  try {
    return applyResponse(await window.api.updateCheck())
  } catch {
    return { success: false, error: '检查更新失败，请稍后重试' }
  }
}

export async function startUpdateAction(candidateId: string): Promise<UpdateResponse> {
  try {
    return applyResponse(await window.api.updateStart(candidateId))
  } catch {
    return { success: false, error: '无法开始下载更新' }
  }
}

export async function deferUpdateAction(candidateId: string): Promise<UpdateResponse> {
  try {
    return applyResponse(await window.api.updateDefer(candidateId))
  } catch {
    return { success: false, error: '无法取消自动重启' }
  }
}

export async function installUpdateAction(candidateId: string): Promise<UpdateResponse> {
  try {
    return applyResponse(await window.api.updateInstall(candidateId))
  } catch {
    return { success: false, error: '无法开始安装更新' }
  }
}

export async function openDmgUpdateAction(candidateId: string): Promise<UpdateResponse> {
  try {
    return applyResponse(await window.api.updateOpenDmg(candidateId))
  } catch {
    return { success: false, error: '无法打开 DMG' }
  }
}

export async function revealDmgUpdateAction(candidateId: string): Promise<UpdateResponse> {
  try {
    return applyResponse(await window.api.updateRevealDmg(candidateId))
  } catch {
    return { success: false, error: '无法在访达中显示 DMG' }
  }
}

export function useUpdateReminder(): { hasUpdate: boolean } {
  const state = useUpdateState()
  return { hasUpdate: hasUpdateCandidate(state) }
}
