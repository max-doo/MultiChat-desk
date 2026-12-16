export type UpdateBuildMode = 'production' | 'dev-test' | 'package-test'

export interface UpdateBuildConfig {
  mode: UpdateBuildMode
  appId: 'com.multichat.app'
  repository: 'max-doo/MultiChat-desk'
  channel: 'stable'
  apiUrl: string
  latestPageUrl: string
  releaseDownloadBase: string
  releasePageBase: string
  allowedApiHosts: string[]
  allowedAssetHosts: string[]
  assetProtocol: 'https:' | 'http:'
  publicKeyPem: string | null
  allowedVersions?: string[]
}

declare const __MULTIDECK_OTA_BUILD_CONFIG__: UpdateBuildConfig | undefined

const PRODUCTION_CONFIG: UpdateBuildConfig = {
  mode: 'production',
  appId: 'com.multichat.app',
  repository: 'max-doo/MultiChat-desk',
  channel: 'stable',
  apiUrl: 'https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest',
  latestPageUrl: 'https://github.com/max-doo/MultiChat-desk/releases/latest',
  releaseDownloadBase: 'https://github.com/max-doo/MultiChat-desk/releases/download',
  releasePageBase: 'https://github.com/max-doo/MultiChat-desk/releases/tag',
  allowedApiHosts: ['api.github.com', 'github.com'],
  allowedAssetHosts: ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'],
  assetProtocol: 'https:',
  publicKeyPem: null
}

export function getUpdateBuildConfig(): UpdateBuildConfig {
  if (typeof __MULTIDECK_OTA_BUILD_CONFIG__ === 'undefined') {
    return { ...PRODUCTION_CONFIG }
  }
  return __MULTIDECK_OTA_BUILD_CONFIG__
}
