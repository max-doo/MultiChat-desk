import { webFrame } from 'electron'

/**
 * 隔离世界 Guest Preload（挂载于所有 webview 及纯净 Google 登录窗口）。
 *
 * 严格保持最小权限面：不引入 contextBridge，不向网页暴露任何 Node / IPC API。
 * 仅在 http(s) 页面脚本运行前补齐标准桌面 Chrome 的 `navigator.userAgentData`
 * 与 `window.chrome` 兼容属性，不向 `window` 挂出任何自定义全局标识。
 */
if (typeof window !== 'undefined' && (window.location.protocol === 'http:' || window.location.protocol === 'https:')) {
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
        const buildBrands = (list) => {
          const base = Array.isArray(list) ? list.map((b) => ({ brand: b.brand, version: b.version })) : [];
          if (!hasGoogleChrome(base)) {
            base.push({ brand: 'Google Chrome', version: chromeMajor });
          }
          return base;
        };

        const lowBrands = buildBrands(origBrands);
        const platform = orig.platform || 'Windows';
        const mobile = Boolean(orig.mobile);

        const alignedUad = {
          get brands() {
            return lowBrands.map((b) => ({ brand: b.brand, version: b.version }));
          },
          get mobile() {
            return mobile;
          },
          get platform() {
            return platform;
          },
          toJSON() {
            return {
              brands: lowBrands.map((b) => ({ brand: b.brand, version: b.version })),
              mobile,
              platform
            };
          },
          async getHighEntropyValues(hints) {
            const list = Array.isArray(hints) ? hints : [];
            const requestSet = new Set(list);
            // 始终请求 fullVersionList / uaFullVersion 以动态提取真实的 Chromium 完整版本号
            const queryHints = Array.from(new Set([...list, 'fullVersionList', 'uaFullVersion']));
            const base = typeof orig.getHighEntropyValues === 'function'
              ? await orig.getHighEntropyValues(queryHints)
              : {};
            const rawFullList = Array.isArray(base.fullVersionList) ? base.fullVersionList : [];
            const chromiumFullEntry = rawFullList.find((b) => b && b.brand === 'Chromium');
            const fullVer = (typeof base.uaFullVersion === 'string' && base.uaFullVersion)
              || (chromiumFullEntry && chromiumFullEntry.version)
              || runtimeChromeFull
              || (chromeMajor + '.0.0.0');

            const out = { ...base };
            if (!requestSet.has('fullVersionList')) delete out.fullVersionList;
            if (!requestSet.has('uaFullVersion')) delete out.uaFullVersion;

            if (requestSet.has('brands')) {
              out.brands = buildBrands(base.brands || origBrands);
            }
            if (requestSet.has('fullVersionList')) {
              const nextFull = rawFullList.map((b) => ({ brand: b.brand, version: b.version }));
              if (!hasGoogleChrome(nextFull)) {
                nextFull.push({ brand: 'Google Chrome', version: fullVer });
              }
              out.fullVersionList = nextFull;
            }
            if (requestSet.has('uaFullVersion')) out.uaFullVersion = fullVer;
            if (requestSet.has('platform')) out.platform = platform;
            if (requestSet.has('mobile')) out.mobile = mobile;
            if (requestSet.has('platformVersion') && !out.platformVersion) out.platformVersion = '10.0.0';
            if (requestSet.has('architecture') && !out.architecture) out.architecture = 'x86';
            if (requestSet.has('bitness') && !out.bitness) out.bitness = '64';
            if (requestSet.has('wow64') && out.wow64 === undefined) out.wow64 = false;
            if (requestSet.has('model') && out.model === undefined) out.model = '';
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
