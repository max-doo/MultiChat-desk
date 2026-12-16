export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'unavailable'
  | 'downloading'
  | 'verifying'
  | 'readyToInstall'
  | 'preparingQuit'
  | 'installing'
  | 'openingDmg'
  | 'dmgReady'
  | 'error'

export type UpdateProblemCode =
  | 'CHECK_FAILED'
  | 'RATE_LIMITED'
  | 'STALE_TARGET'
  | 'UNSUPPORTED'
  | 'MISSING_ASSET'
  | 'BAD_SIGNATURE'
  | 'BAD_MANIFEST'
  | 'DOWNLOAD_FAILED'
  | 'NO_SPACE'
  | 'HASH_MISMATCH'
  | 'WORK_ACTIVE'
  | 'SAVE_DECLINED'
  | 'SAVE_FAILED'
  | 'QUIT_TIMEOUT'
  | 'LAUNCH_FAILED'
  | 'VERSION_UNCHANGED'

export type UpdateTarget = 'win-x64' | 'mac-arm64' | 'mac-x64'

export interface UpdateCandidate {
  id: string
  tag: string
  version: string
  name?: string
  publishedAt?: string
  body: string
  releaseUrl: string
  stale: boolean
  target: UpdateTarget | null
  size?: number
}

export interface UpdateProgress {
  received: number
  total?: number
}

export interface UpdateProblem {
  code: UpdateProblemCode
  reason?: string
}

export interface UpdateState {
  revision: number
  phase: UpdatePhase
  currentVersion: string
  candidate?: UpdateCandidate
  progress?: UpdateProgress
  autoRestart: boolean
  problem?: UpdateProblem
  lastAttemptAt?: number
  lastSuccessAt?: number
}

export interface UpdateResponse {
  success: boolean
  data?: UpdateState
  error?: string
}

export type UpdateQuitReason = 'quit' | 'update'

export type AppQuitProblem = 'WORK_ACTIVE' | 'SAVE_DECLINED' | 'SAVE_FAILED' | 'QUIT_TIMEOUT'

export interface AppQuitRequest {
  requestId: string
  reason: UpdateQuitReason
}

export interface AppQuitResponse {
  requestId: string
  allow: boolean
  problem?: AppQuitProblem
}
