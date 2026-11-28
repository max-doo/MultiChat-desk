// freeWorkbenchStore → appStore 的反向只读桥。
// 背景：freeWorkbenchStore 已 import useAppStore（热区守卫/脱钩自救），
// appStore 若反向 import freeWorkbenchStore 即成循环依赖；
// 而 free 轮询需要核对"活面板当前 modelId"与发送快照是否一致——
// loadURL 切模型不换 webContentsId，没有这层校验，豆包这类
// !isSavableSessionUrl 平台的 detach 检测永远失效（轮询拿旧平台选择器
// 打新平台页面，participant 永久卡 pending）。
// 解法：本模块零依赖，仅持有 freeWorkbenchStore 启动时注册的读接口引用。

export interface FreePaneLiveInfo {
  exists: boolean
  type?: string
  modelId?: string
}

export interface FreePaneLiveApi {
  readPane: (paneId: string) => FreePaneLiveInfo
  listPanes: () => Array<{ paneId: string; type?: string; modelId?: string }>
}

let liveApi: FreePaneLiveApi | null = null

export function registerFreePaneLiveApi(api: FreePaneLiveApi): void {
  liveApi = api
}

/** 读取活面板实时信息；桥未注册（HMR 边界/模块顺序）时返回 null，调用方应跳过校验 */
export function readFreePaneLive(paneId: string): FreePaneLiveInfo | null {
  return liveApi ? liveApi.readPane(paneId) : null
}

/** 枚举当前布局全部面板实时信息；桥未注册时返回 null */
export function listFreePanesLive(): Array<{ paneId: string; type?: string; modelId?: string }> | null {
  return liveApi ? liveApi.listPanes() : null
}
