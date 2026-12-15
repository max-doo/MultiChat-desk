import { webFrame, ipcRenderer } from 'electron'
import { matchBrowserShortcut } from '../shared/utils/browserShortcuts'

/**
 * 隔离世界 Guest Preload（挂载于所有 webview 及纯净 Google 登录窗口）。
 *
 * 严格保持最小权限面：不引入 contextBridge，不向网页暴露任何 Node / IPC API。
 * 仅在 http(s) 页面脚本运行前补齐标准桌面 Chrome 的 `navigator.userAgentData`
 * 与 `window.chrome` 兼容属性，不向 `window` 挂出任何自定义全局标识。
 *
 * 页面优先快捷键通道（P0-1）：捕获阶段监听先于所有页面脚本执行，
 * 命中后等事件派发结束按 defaultPrevented 判定——网页消费了就不动作，
 * 否则经 ipcRenderer 通知主进程（主进程按 sender 的 webview 类型校验白名单，
 * AI 平台面板发出的同一消息直接丢弃）。不经 contextBridge，不暴露任何 API。
 */
if (typeof window !== 'undefined' && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
  // ── 页面优先快捷键 ──
  // isComposing 期间不拦截（输入法组合输入）；刷新类按键过滤 repeat（按住 F5 不连刷）。
  const sendIfUnprevented = (
    event: KeyboardEvent | MouseEvent,
    command: { type: string; ignoreCache?: boolean }
  ): void => {
    window.setTimeout(() => {
      if (event.defaultPrevented) return
      try {
        ipcRenderer.send('guest:browser-command', command)
      } catch {
        // 页面卸载竞态静默降级
      }
    }, 0)
  }

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing) return
      if (
        (event.key === 'F5' || event.key.toLowerCase() === 'r') &&
        event.repeat
      ) {
        return
      }
      const command = matchBrowserShortcut(
        {
          key: event.key || '',
          code: event.code || '',
          control: event.ctrlKey,
          meta: event.metaKey,
          alt: event.altKey,
          shift: event.shiftKey
        },
        'page-first'
      )
      if (!command) return
      sendIfUnprevented(event, command)
    },
    true
  )

  // 鼠标侧键（back=3 / forward=4）：同样按 defaultPrevented 判定——页面消费了（如
  // 视频站手势控制）就不触发浏览器导航。filter repeat 不适用（mouseup 无 repeat）。
  window.addEventListener(
    'mouseup',
    (event) => {
      if (event.button === 3) {
        sendIfUnprevented(event, { type: 'back' })
      } else if (event.button === 4) {
        sendIfUnprevented(event, { type: 'forward' })
      }
    },
    true
  )

  const runtimeChromeFull =
    typeof process !== 'undefined' && process.versions && typeof process.versions.chrome === 'string'
      ? process.versions.chrome
      : ''

  const patchScript = `(() => {
    try {
      const runtimeChromeFull = ${JSON.stringify(runtimeChromeFull)};
      const orig = navigator.userAgentData;
      const origBrands = orig && Array.isArray(orig.brands) ? orig.brands : [];
      const chromiumBrand = origBrands.find((b) => b && b.brand === 'Chromium');
      const uaMajorMatch = navigator.userAgent.match(/Chrome\\/(\\d+)/);
      const chromeMajor = (chromiumBrand && chromiumBrand.version)
        || (runtimeChromeFull ? runtimeChromeFull.split('.')[0] : '')
        || (uaMajorMatch ? uaMajorMatch[1] : '');

      if (chromeMajor && orig) {
        const hasGoogleChrome = (list) =>
          Array.isArray(list) && list.some((b) => b && b.brand === 'Google Chrome');
        const buildBrands = (list, version) => {
          const base = list.map((b) => ({ brand: b.brand, version: b.version }));
          if (version && !hasGoogleChrome(base)) {
            base.push({ brand: 'Google Chrome', version });
          }
          return base;
        };

        const lowBrands = buildBrands(origBrands, chromeMajor);
        const copyBrands = () => lowBrands.map((b) => ({ ...b }));
        const { platform, mobile } = orig;
        // 低熵字段始终随结果返回，即使调用方没有显式请求 brands。
        const lowEntropyValues = () => ({ brands: copyBrands(), mobile, platform });

        const alignedUad = {
          get brands() {
            return copyBrands();
          },
          get mobile() {
            return mobile;
          },
          get platform() {
            return platform;
          },
          toJSON: lowEntropyValues,
          async getHighEntropyValues(hints) {
            // 保留浏览器对 hints 的校验和权限过滤，不补造未获授权的高熵字段。
            const base = await orig.getHighEntropyValues(hints);
            const out = { ...base, ...lowEntropyValues() };
            if (Array.isArray(base.fullVersionList)) {
              const chromium = base.fullVersionList.find((b) => b.brand === 'Chromium');
              out.fullVersionList = buildBrands(base.fullVersionList, chromium?.version);
            }
            return out;
          }
        };

        if (typeof NavigatorUAData !== 'undefined') {
          try { Object.setPrototypeOf(alignedUad, NavigatorUAData.prototype); } catch {}
        }
        Object.defineProperty(Navigator.prototype, 'userAgentData', {
          configurable: true,
          enumerable: true,
          get() { return alignedUad; }
        });
      }

      const ch = window.chrome || (window.chrome = {});
      if (!ch.app) {
        Object.defineProperty(ch, 'app', {
          configurable: true,
          enumerable: true,
          value: {
            isInstalled: false,
            InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
            RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
            getDetails: function getDetails() { return null; },
            getIsInstalled: function getIsInstalled() { return false; },
            runningState: function runningState() { return 'cannot_run'; }
          }
        });
      }
      if (!ch.csi) {
        Object.defineProperty(ch, 'csi', {
          configurable: true,
          enumerable: true,
          value: function csi() {
            const now = Date.now();
            return { onloadT: now, startE: now, pageT: performance.now(), tran: 15 };
          }
        });
      }
      if (!ch.loadTimes) {
        Object.defineProperty(ch, 'loadTimes', {
          configurable: true,
          enumerable: true,
          value: function loadTimes() {
            const t = Date.now() / 1000;
            return {
              requestTime: t,
              startLoadTime: t,
              commitLoadTime: t,
              finishDocumentLoadTime: t,
              finishLoadTime: t,
              firstPaintTime: t,
              firstPaintAfterLoadTime: 0,
              navigationType: 'Other',
              wasFetchedViaSpdy: true,
              wasNpnNegotiated: true,
              npnNegotiatedProtocol: 'h2',
              wasAlternateProtocolAvailable: false,
              connectionInfo: 'h2'
            };
          }
        });
      }
    } catch {}
  })()`

  try {
    void webFrame.executeJavaScript(patchScript)
  } catch {
    // 非可脚本上下文（如特殊错误页）静默跳过
  }
}
