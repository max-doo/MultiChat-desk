> Created: 2026-12-02 13:59 (+08:00)，14:23 按独立评审意见修订，14:29 增补标题主导与有界 favicon 缓存，14:55 按第二轮独立评审修正元数据归属、SPA 意图与缓存边界，15:10 完成最终独立复核并收口表述

# 浏览器面板历史记录与自动淘汰方案

## 背景与目标

自由工作台的 web 面板和知识库侧栏的浏览器槽位共用同一套 webview 栈，已经具备多标签、后退/前进、书签、页面缩放和休眠恢复能力。但后退/前进只依赖当前 webview 的临时导航栈：关闭标签、关闭面板或重启应用后，用户无法找回之前浏览过的页面，也没有跨标签、跨入口统一的访问历史。

本方案补充一套面向“回到曾经打开的页面”的浏览器历史：

- 记录自由工作台 web 面板和知识库侧栏浏览器中由用户触发的 http/https 页面访问；
- 支持按标题、域名或 URL 搜索，按日期分组浏览，一键在当前标签或新标签中重新打开；
- 历史行以页面标题为主，域名和访问时间为辅，URL 只用于打开与搜索，不让链接串替代页面标题；
- 复用标签页已经采集到的 favicon，通过独立、去重、有界并随历史回收的图标缓存展示；
- 历史跨标签、跨面板、跨重启保留；
- 通过时间淘汰和条数上限控制文件增长与隐私暴露面；
- 提供手动删除单条、清空全部和调整保留时长的入口。

这里的“历史”不是当前标签的后退/前进栈，也不替代浏览器原生的 WebContents 导航历史。它是应用自己的全局页面访问历史。

## 现状与边界

两个浏览器入口最终都由 `src/renderer/src/components/free/web/FreeWebTabView.tsx` 承载。这个组件已经在 `did-navigate`、`did-navigate-in-page`、`page-title-updated` 和 `dom-ready` 后同步真实 URL 与标题，并主动排除 `about:blank`、`chrome-error://` 和 `data:text/html` 页面。历史采集应复用这个唯一落点，而不是分别修改两个外层面板。

现有 `FreeWebTab` 和 `KbBrowserTabSnapshot` 已经保存 `favicon?: string`，由 `page-favicon-updated` 和 DOM `<link rel="icon">` 采集；书签也内联保存同一来源。Electron 没有开放读取 Chromium 内部 Favicons 数据库的 API，所以历史不能直接查询浏览器自带的图标库；可以复用的是这条采集链和已经拿到的 `source`，不是数据库本身。本方案把该 source 写入历史自己的有界缓存，避免每条历史各存一份。

主进程已有 `BrowserBookmarkService` 管理 `dirname(store.path)/browser/bookmarks.json`，通过 `bookmarks:*` IPC 向渲染层提供书签数据。浏览器历史采用同样的分层：主进程持有文件、查询和淘汰逻辑，渲染层只上报页面变化并展示结果。

本方案覆盖：

- 自由工作台 web 面板；
- 知识库侧栏浏览器槽位；
- 两个入口共享的全局历史列表；
- 设置页的保留时长和清空入口。

本方案不覆盖：

- AI 平台 webview 的会话历史；
- Chrome/Edge 系统浏览器历史的导入或双向同步；
- 当前标签的后退/前进栈；
- 无痕模式；
- 跨机备份中的浏览器历史迁移；
- Agent browser-use 自动操作过程的历史回放。

## 业界浏览器的做法

Chrome 和基于 Chromium 的 Edge 把历史正文与 favicon 分开存储。历史库的 `urls` 表保存页面 URL、标题和最近访问时间，访问流水在 `visits` 表；favicon 另用一套数据库，由 `icon_mapping` 把页面地址映射到图标，`favicons` 保存图标声明地址与类型，`favicon_bitmaps` 保存按尺寸拆分的 PNG 数据。历史过期清理时，Chromium 会通过 `RetainDataForPageUrls()` 同步丢弃不再被保留页面引用的图标映射和位图。Chrome 的历史页面默认只展示最近 90 天，这与本方案默认 90 天一致。

Firefox 同样拆分存储。`places.sqlite` 的 `moz_places` 保存 URL、标题和最近访问信息，`moz_historyvisits` 保存访问流水；图标放在独立的 `favicons.sqlite`，由 `moz_icons` 保存图标，`moz_icons_to_pages` 保存图标与页面的映射，并用 `expire_ms` 标记关联过期，再由 Places 的清理流程回收孤儿记录。

这些实现规模不同，但共同原则一致：

- 历史记录只保存页面元数据，不把图标位图逐条复制进历史行；
- 图标与页面通过映射关联，同一图标可以复用，避免按访问次数重复写入；
- 图标缓存跟随历史保留策略回收，并额外设置容量或过期安全阀；
- 历史标题和 URL 是主数据，favicon 只是可丢失的展示增强，缺失时必须能回退。

本项目没有 SQLite 的查询和容量需求，不为单一历史面板引入数据库。采用相同原则的轻量实现：历史文件保存 `url + title + lastVisitedAt`，favicon 放在独立的 `browser/favicons.json`，按 origin 建映射、按规范化 source 哈希去重，并用引用回收、条数上限和字节预算限制增长。图标缓存损坏或超限只会让历史行回退到本地字标，不影响历史本身。

## 总体设计

历史链路分为四层：

1. `browserHistoryBridge` 维护“用户主动导航”意图，区分地址栏/链接/书签/历史点击与休眠唤醒、重启恢复、LRU 重挂载；
2. `FreeWebTabView` 在用户导航落定后，将 URL、标题和可用的 favicon 经防抖上报给主进程；
3. `BrowserHistoryService` 负责校验、脱敏、去重、排序、淘汰、图标引用对账和原子落盘；
4. 自由工作台与知识库浏览器共用一个历史视图，入口复用现有书签下拉，不新增工具栏按钮。

这样做的原因是：页面事实已经在 `FreeWebTabView` 聚合，渲染层无需在两个入口复制采集逻辑；持久化和淘汰属于主进程职责，避免把 `userData` 文件读写散落在 UI 层；两个入口共用 UI，避免出现自由工作台有历史、知识库没有的割裂体验。

历史记录只由用户可感知的导航产生。地址栏、页面内链接、后退/前进、书签/历史/常用访问打开、新标签打开和外部链接面板内导航都属于用户导航；休眠唤醒、应用重启恢复、LRU 重新挂载和 Agent browser-use 自动操作不属于用户导航，不写入历史。

## 数据模型与存储

新增共享类型 `src/shared/types/browserHistory.ts`，历史文档保存在 `dirname(store.path)/browser/history.json`，与书签文件同目录但独立文件。不能直接写 `app.getPath('userData')`：在便携模式下 `store.path` 位于数据目录根层，而 Chromium 的 `userData` 位于其 `session` 子目录，两者不是同一位置。

```ts
interface BrowserHistoryEntry {
  id: string
  url: string
  title: string
  lastVisitedAt: number
}

interface BrowserHistoryDocument {
  version: 1
  retentionDays: number
  entries: BrowserHistoryEntry[]
  updatedAt: number
}
```

采用“一个逻辑页面一条记录”的页面级模型，而不是每次导航追加一条访问流水。原因是重定向链、页面刷新、SPA 标题更新、休眠唤醒和 LRU 重挂载都会产生重复导航事件；按访问流水记录会迅速被同一页面刷屏，反而降低找回页面的效率。页面级模型仍能表达“最近访问过什么”，并且天然抑制重复数据。

- `entries` 始终按 `lastVisitedAt` 降序排列；
- 同一页面再次由用户访问时刷新 `lastVisitedAt` 并移到最前；只有本次拿到非空页面标题时才更新 `title`；
- 页面标题晚到时只更新标题，不刷新访问时间，也不改变排序；
- `id` 使用 `history-<uuid>`，用于删除单条记录；
- `title` 是历史行的主展示字段，去首尾空白、折叠连续空白并限制为 512 字符；页面没有可用标题时回退为域名，不存空标题；
- favicon 不逐条写进历史记录，而由独立缓存按 origin 关联，避免 10,000 条历史重复携带同一张图标。

`recordVisit` 接收的 `title` 是页面原始标题，可以为空，不是已经替换成域名的展示值。服务只在新建记录时用域名回退；已有记录收到空标题时保留旧标题。这样用户重访一个正在慢加载或 SPA 初始化的页面，不会把历史中已有的真实标题擦成域名。

标题归一化后，如果等于当前 URL、等于 hostname，或以 `http://` / `https://` 开头，视为 `getTitle()` 返回的 URL-like 合成值，不作为页面标题使用。新记录回退域名，已有记录保留旧标题，避免历史行把裸链接当成标题。

页面身份以规范化 URL 为键：普通 fragment（文章目录、页内锚点）从身份中移除，但 `#/...`、`#!/...` 这类明确的 hash-router 路由片段保留。这样目录锚点不会制造多条记录，`#/settings` 和 `#/dashboard` 又能作为不同页面保留；query 参数变化仍视为不同页面。`url` 字段保留最近一次完整 URL。如果页面 URL 的 query 或 fragment 中出现敏感键，则不记录该次访问，也不尝试生成一个删掉参数后无法正常打开的“脱敏 URL”。

敏感键至少包括大小写不敏感的 `access_token`、`id_token`、`refresh_token`、`token`、`code`、`password`、`secret`、`sig`、`signature`、`api_key`、`apikey`、`session`、`session_token`、`auth`。`code` 不能只在同时出现 `state` 时处理，因为 OAuth 回调可能省略 `state`。除标准 query 外，还要检查 hash-router 中 `#/callback?...` 或 `#access_token=...` 形式的参数。URL 带用户名或密码时整条跳过，不做剥改，避免生成无法登录或无法打开的地址。标题去首尾空白、折叠连续空白并限制为 512 字符，URL 限制为 4096 字符；超长 URL 仍可正常访问，但不写入历史。标题为空时使用域名作为显示标题。

历史文件采用临时文件加 `rename` 的原子写入，常规访问最多每秒落盘一次。写入统一经过串行队列，退出时通过同一队列 flush，不能在队列外同步写盘，否则在途的旧异步写可能在退出后覆盖新数据。启动时如果文件损坏，将其重命名为 `history.json.corrupt-<timestamp>` 后以空历史继续启动。加载时限制历史文件最大 20 MB，超过上限按损坏文件处理，避免异常文件拖垮主进程。

写入侧不能只依赖字段级上限：10,000 条记录在 URL 和标题都接近上限时仍可能超过加载阈值。服务在加载、记录、删除和淘汰后维护 UTF-8 序列化字节预算，目标上限为 16 MB；超过预算时从尾部淘汰最久未访问的记录，直到回落到安全线以下。加载仍接受 20 MB，为格式开销和旧版本差异留出余量，确保服务自己生成的文件不会在下次启动时被判为损坏。

### Favicon 缓存

新增 `dirname(store.path)/browser/favicons.json`，与历史文件分开写入。它是可丢弃的展示缓存，不是历史正文的一部分；文件损坏、裁剪或缺失时，历史仍然完整可读。

现有标签快照和书签各自内联保存 favicon，它们不是历史缓存的一部分，也不按访问次数复制；本方案只新增“历史 origin → 图标”的这一层，并且有界回收。Chromium 自带的内部 Favicons 数据库由浏览器自身管理，Electron 没有公开清理或查询接口，本方案既不依赖它，也不把它计入历史文件体积。

```ts
interface BrowserHistoryListItem extends BrowserHistoryEntry {
  origin: string
  faviconId?: string
}

interface BrowserFaviconIcon {
  id: string
  source: string
  bytes: number
  createdAt: number
}

interface BrowserFaviconCacheDocument {
  version: 1
  origins: Record<string, { iconId: string; lastSeenAt: number }>
  icons: BrowserFaviconIcon[]
  updatedAt: number
}
```

`source` 只接受与书签相同的两种形式：`data:image/*` 或 `http(s)` URL；长度上限为 128 KB。图标 ID 取规范化 `source` 的 SHA-256 前 24 位，因此同一个 data URL 或同一个图标地址只保存一份。`origins` 保存站点 origin 到当前图标的映射，同一站点的多个历史页面共享一张图标；站点更换 favicon 时只替换映射，不新增历史记录，旧图标如果没有其他 origin 引用，同轮删除。

图标缓存设置三个硬边界：

- 最多 512 个 origin 映射；
- 单图标源最大 128 KB，缓存文件按序列化后的 UTF-8 字节计总预算 4 MB；
- 加载上限 6 MB，超过上限按损坏缓存处理。

加载后不能只看 6 MB 损坏阈值：即使文件合法，只要 origin 超过 512 或序列化字节超过 4 MB，启动时也要立即按 `lastSeenAt` 归一化裁剪，再开始服务。超过 origin 或字节预算时，按 `lastSeenAt` 从旧到新移除映射，再删除没有任何 origin 引用的图标。被移除的只是图标，对应历史行保留并回退为本地字标。缓存不设独立的 30/90 天 TTL：只要某个 origin 仍被一条保留中的历史引用，它的图标就应继续可用；最后一条引用被时间淘汰、条数淘汰或手动删除后，图标在同一轮维护中回收。这样不会出现“历史还在、图标先被固定时长清掉”的割裂。

记录新访问时，如果标签已采集到 favicon，就在写入历史的同时更新图标缓存；本次没有 favicon 或来源无效时保留已有映射，不用空值清掉可用图标。favicon 晚于历史落定时，通过 `update-meta` 补写，不改变访问时间和排序。历史面板只加载缓存中已保存的站点图标源，不再追加站点根 `/favicon.ico`、`favicon.im`、DuckDuckGo 或 Google 的图标探测。远端图标加载失败时立即显示本地字标，不把域名发送给第三方图标服务。

`favicons.json` 使用与历史文件相同的临时文件加 `rename` 原子写入，并接入同一条串行写队列；写入同样合并防抖，最多每秒一次，映射和 source 都没变化时不产生写盘。启动时如果缓存损坏或超限，将其重命名为 `favicons.json.corrupt-<timestamp>` 后清空缓存继续启动；历史文件不受影响。图标是易失缓存，`.corrupt-*` 副本只保留最近一份，避免异常启动反复堆积大文件。历史和图标不要求跨文件事务：任一文件先落盘，启动时的引用对账都会收敛，最坏只是短暂缺少图标，不会损伤历史。清理历史、删除单条记录、执行时间/条数淘汰和调整保留时长后，都要执行一次引用对账，删除没有历史引用的 origin 映射和图标。

## 采集与去重

### 用户导航意图

新增 `src/renderer/src/services/browserHistoryBridge.ts`，用渲染层内存 Map 记录 `paneId::tabId` 的导航意图和来源，带 10 秒有效期。导航来源分为 `user`、`agent` 和 `restore`：`user` 才允许写历史，`agent` 明确抑制，`restore` 不进入上报路径。

以下行为设置 `source: 'user'`：

- 地址栏、书签、常用访问和历史列表实际调用的 `webAddTab`、`webNavigateTab`；
- 自由工作台和知识库浏览器中由用户触发的 `webAddTab`、`webNavigateTab`；
- webview 的 `will-navigate` 事件（页面内链接、脚本导航、表单提交）；
- 工具栏后退/前进按钮；
- 外部链接落入浏览器面板时的 `webAddTab` / `webNavigateTab`。

`webAddTab` / `webNavigateTab` 增加可选 `source` 参数。现有 UI 入口显式传 `source: 'user'`；browser-use 在 `src/renderer/src/pages/FreeWorkbenchPage.tsx` 创建面板并导航时传 `source: 'agent'`。不能靠“默认都是用户导航”推断，否则 Agent 创建面板会直接写入历史。

`will-navigate` 不会为应用主动调用的 `loadURL` 触发，因此休眠唤醒、重启恢复和 LRU 重挂载不会天然获得用户意图。`FreeWebTabView` 在最终落到 http/https 的 `did-navigate` 或 `did-navigate-in-page` 时消费意图：`did-navigate` 仅在 `source: 'user'` 时上报，`did-navigate-in-page` 在 bridge 意图或手势确认后上报。意图超过 10 秒未消费自动失效，避免加载失败后遗留标记，把下一次恢复误记为用户访问。

休眠后的后退/前进会产生 `about:blank` 残留页，生命周期层还可能再自动跳一次真实页面。非 http/https 页面不得消费意图，只有最终落到可记录的 http/https URL 时才消费，保证 `about:blank` 不会提前吃掉标记。

### 导航代次与元数据归属

`page-title-updated` 和 `page-favicon-updated` 本身不带页面 URL，不能直接把事件参数按“当前 URL”写库，否则 A 页晚到的标题/图标可能被记到已经导航到的 B 页。`FreeWebTabView` 为每个标签维护一个内存 `navigationEpoch`：主框架 `did-start-navigation` 和 `did-navigate-in-page` 递增，历史记录落定时把当前 epoch 存为该标签的 `lastRecordedEpoch`。元数据事件只在当前 epoch 等于 `lastRecordedEpoch`、且当前 URL 等于该 epoch 已记录的 URL 时上报；否则丢弃，等待下一次历史落定携带最新元数据。

上报时重新读取当前页面的 `webview.getTitle()` 或当前 DOM favicon，不能复用事件回调里的旧文档参数。DOM favicon 查询是异步 Promise，resolve 后要再次核对 `navigationEpoch`、当前 URL 和 Agent 抑制标记；任一变化就丢弃，不能把上一页图标写进新标签状态或历史。`update-meta` 服务端仍按 URL 查已有记录，查不到就 no-op，作为第二道防线。这个约束保证 A→B→A 以及慢 SPA 的晚到事件不会污染相邻历史行；最坏只是元数据晚一轮补全，不影响访问时间与排序。

### SPA 同文档导航

`will-navigate` 只覆盖整页导航，`history.pushState`、`replaceState` 和纯 hash 路由只会产生 `did-navigate-in-page`，事件本身没有 user gesture 字段。为避免把页面 hydration 或定时器自动改写 URL 记成用户访问，在 webview `dom-ready` 后通过 `src/shared/utils/webviewScripts.ts` 注入一个无站点选择器的轻量脚本，在捕获阶段记录最近一次 `pointerdown`、`keydown` 或 `submit` 的时间。

`did-navigate-in-page` 到达后先消费 `browserHistoryBridge` 中该标签的 `source: 'user'` 意图。地址栏、书签、历史列表、常用访问以及工具栏后退/前进都会在调用导航前写入该意图，因此 `#/a → #/b` 这类 guest 页面外触发的 hash 路由不依赖页面手势。没有 bridge 意图时，才在同一 `executeJavaScript` 中读取 gestureAt 与页面自身的 `performance.now()`，用页面时钟计算差值；只有发生在 2000ms 内且当前 URL 为 http/https 时，才标记为用户导航并进入 900ms 历史落定。手势查询是异步的，返回后必须再次比对 `navigationEpoch` 和 URL；期间又发生导航就丢弃本次结果。既无 bridge 意图也无最近手势的同文档导航按页面自身初始化处理，不写入历史。用户在点击后 2 秒内触发的程序化 pushState 仍可能被算作用户导航，这是可接受的启发式误差；页面级 URL 去重和落定防抖会限制其影响。

### 落定与标题

在 `FreeWebTabView` 现有的页面元数据同步逻辑中增加历史上报，默认在导航事件后延迟 900ms 落定：

- 主框架 `did-start-navigation` 先取消防抖计时并递增 `navigationEpoch`，避免 A 页的旧计时器在新导航开始后落到 B 页；
- `did-navigate` 和 `did-stop-loading` 重置计时，尽量等到重定向链结束；
- 已通过 bridge `source: 'user'` 或手势时间戳确认用户意图的 `did-navigate-in-page` 同样重置计时，用于 SPA 路由变化；
- 计时时记录的是用户导航确认时的 URL 快照：计时结束把该快照 URL、页面原始标题（可能为空）、经 epoch、URL 和 Agent 状态复核后的当前页 favicon 和 `source: 'user'` 上报；
- 上报时必须有该 epoch 的待落定记录且快照 URL 未变，防止无手势的 hydration `replaceState` 改写已记录的 URL；hydration 改写在未产生新手势时既不新增历史行，也不覆盖已记录 URL；
- `page-title-updated` 与 `page-favicon-updated` 都走 `update-meta`，只更新已存在记录的标题或图标，不刷新访问时间或排序；
- 新建记录时标题仍为空，则使用域名；已有记录重访时标题为空则保留旧标题，晚到非空标题由 `update-meta` 补全；
- `update-meta` 的标题只接受去空白后的非空值，避免页面短暂清空标题时把已有标题擦掉；
- favicon 可能早于或晚于历史落定。晚到时仍按当前 URL 补写；如果当前 URL 没有对应历史记录，`update-meta` 直接 no-op，不能借此把恢复页写进历史；
- `about:blank`、`chrome-error://`、`data:`、`file:` 等非 http/https 页面不上报；
- Agent 控制遮罩处于 active 时，在导航开始处按标签锁存抑制标记；该标记不随 900ms 历史落定释放，只有同一标签下一次被确认的用户导航才清除。`recordVisit` 和 `update-meta` 都检查该标记，避免 500ms overlay 空闲先于 900ms 历史落定，也避免 Agent 导航结束后的晚到标题或图标改写已有记录。

browser-use 对既有面板会直接调用 `BrowserUseService.navigateTo()` 内的 `wc.loadURL()`，不经过 `webAddTab` / `webNavigateTab` 的 `source` 参数。因此不能只依赖 store 层来源：`BrowserUseService` 在每次 Agent 导航调用 `loadURL` 之前广播 `browseruse:navigation-intent`（按 `wcId` 定位），`FreeWebTabView` 收到后立即锁存该标签的 Agent 抑制标记；overlay-state 只作为演出状态，不作为唯一来源。创建面板路径仍由渲染层的 `source: 'agent'` 标记。这样即使 overlay IPC 晚于导航事件，历史也不会被 Agent 直连 `loadURL` 写入。

Agent 通过点击打开 `target=_blank` 或 `window.open` 时，新标签走主进程的 `webview:open-link-internal`，同样不能丢来源。`webviewManager` 在两处发送该事件时（点击拦截和 `setWindowOpenHandler`）按源 `wcId` 查询浏览器控制服务当前是否处于 Agent 控制，把 `source: 'agent' | 'user'` 放进 payload；`FreeWebPaneContent` 和 `KbBrowserSlotContent` 原样传给 `webAddTab` / `webNavigateTab`。新标签因此继承 Agent 抑制状态；普通用户弹窗仍以 `source: 'user'` 记录。

`recordVisit` 不设“30 秒内不更新时间”的规则。用户在一分钟内按 A→B→A 返回，A 必须重新排到最前；重复事件由页面级 URL 合并解决，而不是牺牲排序语义。元数据更新和真实访问在契约上分成两个方法，避免 SPA 改标题、未读数变化或图标刷新把旧页面顶到最前。

页面级模型下，同一页面被多次访问只保留一行，展示的是最后一次访问时间；这不是完整访问流水。若后续产品需要“每次访问都留档”，再单独设计访问流水，不在本次范围内。

## 淘汰机制

默认策略为“90 天 + 最多 10,000 个页面”，时间条件优先满足，条数上限作为异常使用下的安全阀。

保留时长提供 7 天、30 天、90 天和 180 天四档，默认 90 天。90 天足以覆盖大多数资料检索和跨周工作的回访需求，又不会像永久历史一样长期积累敏感访问记录。不提供 365 天选项：高频使用会先触发 10,000 条上限，无法兑现整年保留；长期保存应使用书签而不是历史。

10,000 条上限按普通使用约 30–55 次页面访问/天估算，可覆盖 180 天；更高频使用会先触发条数淘汰，这是安全阀的预期行为，而不是保留期失效。页面级模型下 10,000 条通常只有数 MB，不需要引入数据库或分页存储。

淘汰在以下时机自动执行：

- 服务启动加载历史后；
- 每次记录或更新页面后；
- 打开历史列表、执行搜索前；
- 修改保留时长后；
- 应用运行期间每 24 小时检查一次。

24 小时检查只清理过期文件数据，不新增高频后台任务。列表读取也会按当前 `retentionDays` 过滤，因此即使定时器因系统休眠延后，界面也不会展示已超过保留期的记录。修改保留时长会立即裁剪旧数据并落盘。条数淘汰从排序数组尾部删除最久未访问的记录；时间淘汰同理，直到尾部记录进入保留窗口。

favicon 不做独立的时间淘汰，而是跟随历史引用：每次历史记录删除、过期裁剪、条数淘汰、清空或设置变更后，重建当前历史使用的 origin 集合，删除集合外的 origin 映射，再删除没有被任何 origin 引用的图标。这样保留 90 天的历史不会因为 favicon 缓存单独设 30 天而丢失图标，清理历史也不会留下孤儿图标。另有 512 个 origin 和 4 MB 的硬上限作为异常使用的安全阀；触顶时只牺牲较早的图标展示，不删除历史。

图标缓存的维护与历史维护共用同一轮服务调用，不新增后台定时器。历史面板打开时不为缺失图标发起探测或补图；它只渲染已经由用户访问采集到的 source。若 source 是远端 URL，`<img>` 会按行懒加载，失败即回退本地字标，不阻塞列表。

## 历史面板

不新增常驻工具栏按钮。现有地址栏右侧的书签控件在 320px 面板宽度下已经把地址输入压到很窄，再加 28px 历史按钮会进一步挤占 URL 输入。改为把现有书签下拉升级为“书签 / 历史”双页弹层：

- 星标按钮继续负责当前页收藏；
- 下拉按钮打开双页弹层，默认仍是书签页；
- 弹层标题行提供“书签 / 历史”切换，本次会话记住上次选择；
- 历史页不依赖当前 URL，空标签页和休眠标签也能打开；
- 两个浏览器入口共用同一个组件。

双页弹层沿用现有书签面板的定位、宽度、深浅色和外部点击/Escape 关闭逻辑。历史页包含：

- 搜索框：按标题、域名或 URL 做大小写不敏感的包含匹配；
- 按日期分组的列表：今天、昨天、具体日期；
- 行内容：页面标题作为主行，域名作为副行，访问时间靠右；favicon 只作为标题前的 16px 辅助图标，没有缓存图标时用本地首字；
- 完整 URL 不占据行宽，只用于搜索、打开和无障碍描述；标题链路失败时显示域名，不能让历史行退化成裸链接；
- 行操作：点击在当前标签打开，Ctrl/Cmd 点击在新标签打开，悬停显示“新标签打开”和“删除单条”；
- 底部“加载更多”：每次读取 100 条，避免一次渲染数千行；
- 加载、空状态和失败状态；“暂无浏览记录”之外不增加说明性文案。

历史行复用现有 `FaviconImage` 组件，但增加 `networkFallback={false}` 模式；该模式默认关闭，保持书签现有行为不变。历史页只使用缓存中已保存的图标源，不再追加站点根 favicon、`favicon.im`、DuckDuckGo 和 Google 服务。缓存没有图标或远端图标加载失败时，显示本地首字/域名徽标；不为了补齐图标把用户访问域名发送给第三方，也不在历史面板打开时批量探测 favicon。已保存的远端图标本身由站点声明，按行懒加载，失败不阻塞列表展示。

这里允许页面自己声明的跨域图标源（例如站点使用的图标 CDN）继续懒加载。它不是历史主动调用的通用 favicon 服务，但仍会产生到该 CDN 主机的请求；如果产品要求历史面板绝对零第三方请求，实现时需要进一步收紧为只接受 `data:image/*` 和与页面同 origin 的 source。当前方案为图标覆盖率保留站点声明源，并在验收中明确区分“禁止主动探测第三方服务”和“页面声明源可懒加载”。

删除单条必须等待 IPC 成功后再从列表移除；失败时保留原行并显示错误反馈，不能出现“界面已删、磁盘还在”。继续加载时 offset 使用当前已加载条数而不是固定页号，避免删除后跳过记录。清空全部使用现有 `ConfirmModal`，失败时同样显示错误反馈。

## 设置入口

在设置页“数据与登录”分页的“缓存”之后新增“浏览器历史”区块，使用现有 `SectionHeader` 和设置卡片样式：

- “保留时长”下拉框，选项为 7 天、30 天、90 天、180 天，默认 90 天；
- 辅助信息只展示“最多 10,000 条”，不解释实现机制；
- “清空浏览历史”按钮，点击后二次确认；
- 操作失败时用现有 `InlineFeedback` 显示错误，不增加 toast 或新弹窗体系。

不在历史面板里放保留时长设置，避免一个临时弹层承担设置职责。历史面板只负责查找、打开和删除；长期策略统一放在设置页。

## IPC 与文件改动

新增 `browser-history:*` 通道族，返回结构统一为 `{ success, data?, error? }`。

| 通道 | 用途 |
| --- | --- |
| `browser-history:record` | 用户导航落定后上报 URL、标题和可用的 favicon |
| `browser-history:update-meta` | 晚到标题或 favicon 只更新元数据，不改时间或排序 |
| `browser-history:list` | 按查询词、偏移量和数量读取历史，并附带去重后的图标数据 |
| `browser-history:remove` | 删除单条历史 |
| `browser-history:clear` | 清空全部历史 |
| `browser-history:get-settings` | 读取保留时长 |
| `browser-history:update-settings` | 更新保留时长并立即淘汰 |

`list` 的 `limit` 最大 200，`offset` 限制在 0–10,000；所有字符串字段校验长度和类型。`record` 和 `update-meta` 只接受 http/https URL。`list` 返回的每个条目包含 `origin` 和可空的 `faviconId`，同一页数据里的图标内容放在按 id 去重的 `favicons: Record<string, string>` 中，避免同一站点的多行重复传输同一张图标。

涉及文件：

- 新增 `src/shared/types/browserHistory.ts`：文档、条目、查询和设置类型；
- 新增 `src/main/services/BrowserHistoryService.ts`：历史校验、脱敏、去重、查询、淘汰、落盘，以及同服务内的 favicon 缓存映射、引用回收和字节预算；
- 新增 `src/renderer/src/services/browserHistoryBridge.ts`：用户导航意图与 TTL；
- 修改 `src/shared/utils/webviewScripts.ts`：注入无选择器的用户手势时间戳脚本，用于识别 SPA 同文档导航；
- 新增 `src/renderer/src/components/free/web/history/BrowserHistoryPanel.tsx`：历史列表、搜索、分页、删除和清空；
- 修改 `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkControl.tsx`：双页弹层开关和上次选择记忆；
- 修改 `src/renderer/src/components/free/web/bookmarks/BrowserBookmarkPanel.tsx`：双页容器与历史页切换；
- 修改 `src/renderer/src/components/free/web/bookmarks/FaviconImage.tsx`：增加禁用第三方回退的模式，历史行复用现有图标渲染；
- 修改 `src/main/ipcHandlers.ts`：初始化服务并注册通道；
- 修改 `src/main/webviewManager.ts`：在点击拦截和 `setWindowOpenHandler` 的 `webview:open-link-internal` payload 中附带 `source`；
- 修改 `src/preload/index.ts`：暴露 `window.api.browserHistory` 和 `browseruse:navigation-intent` 订阅；
- 修改 `src/main/services/browserUse/BrowserUseService.ts`：对既有面板直连 `wc.loadURL()` 前广播 `browseruse:navigation-intent`；
- 修改 `src/renderer/src/components/free/web/FreeWebTabView.tsx`：导航意图、导航代次、SPA 手势判定、防抖上报、标题/favicon 元数据更新和 Agent 控制期间暂停；
- 修改 `src/renderer/src/components/free/web/FreeWebPaneContent.tsx` 和 `src/renderer/src/components/workbench/KbBrowserSlotContent.tsx`：后退/前进标记用户意图，并把 `open-link-internal` 的 `source` 继续传给新标签；
- 修改 `src/renderer/src/store/freeWorkbenchStore.ts` 和 `src/renderer/src/components/workbench/kbBrowserSlotStore.ts`：`webAddTab` / `webNavigateTab` 增加来源参数并标记意图；
- 修改 `src/renderer/src/pages/FreeWorkbenchPage.tsx`：browser-use 创建面板时传 `source: 'agent'`；
- 修改 `src/renderer/src/pages/SettingsPage.tsx`：增加保留时长和清空入口；
- 修改 `docs/DOCS_INDEX.md`：登记本方案。

`src/preload/index.d.ts` 和 `src/renderer/src/env.d.ts` 继续从 preload 导出的 `API` 类型派生，不维护重复接口。

退出刷新不新增第二个 `will-quit` 屏障，而是并入 `registerIpcHandlers` 已有的 `will-quit` 处理：同一个 `preventDefault()` 后等待 `Promise.allSettled([agentSessionService.dispose(), browserHistoryService.flush()])`，两项都结束或共享的 3 秒超时触发后再调用一次 `app.quit()` / `app.exit(0)`。不能让 Agent 清理和历史 flush 各自调用 `app.quit()`，否则较快完成的一方可能提前结束进程。若刷新失败，只记录不含 URL 的错误摘要，不能把正常退出变成永久挂起。

## 安全与隐私

- 历史仅保存在本机数据目录，不进入跨机备份，不读取或上传 Cookie；
- 只记录 URL、标题和站点声明的 favicon 源，不记录页面正文、表单内容、截图或登录态；
- 含敏感 token 的 URL 不写入历史，日志不打印完整 URL；
- favicon 缓存只保留站点声明或页面内采集的图标，不主动向通用第三方 favicon 服务探测；页面自身声明的跨域 CDN 图标源仍会按 source 懒加载；缓存同样不进入备份；
- favicon 源按 URL 安全规则校验，拒绝非 `data:image/*`、非 http/https、超长、带用户名密码或含敏感 query 的地址；
- IPC 入口统一校验对象结构、协议、字段长度、分页范围和保留时长枚举，不接受渲染层传入任意文件路径；
- 历史标题以纯文本渲染，不通过 `innerHTML` 注入；
- 手动清空后立即原子落盘，避免仅清内存但文件残留；
- 非 http/https 页面、浏览器内部错误页、休眠空白页和 Agent 自动操作不进入历史。

## 实施顺序

1. 建立共享类型与 `BrowserHistoryService`，完成历史文件初始化、URL 安全判断、页面合并、查询和淘汰，以及 favicon 缓存映射、source 去重、引用回收和字节预算；
2. 接入 IPC 与 preload，验证记录、晚到标题/favicon、重启持久化、时间淘汰、条数淘汰、图标容量淘汰和两类文件的损坏恢复；
3. 增加 `browserHistoryBridge`，接入两个 store 的用户导航动作、`will-navigate`、后退/前进、SPA 手势判定、导航代次、browser-use 直连 `loadURL` 与 `target=_blank` 的 Agent 来源继承；
4. 把书签下拉升级为双页弹层，实现标题主导的历史列表、搜索、分页、删除、清空和本地图标回退；
5. 在设置页加入保留时长和清空入口；
6. 执行 lint、两侧类型检查、build 和桌面手动验收，最后补充 `session_log.py` 记录。

不新增生产依赖，不引入 SQLite，不建立新的测试框架。淘汰和安全判断中的纯函数可以通过临时脚本或直接构造 `history.json`、`favicons.json` 验证，属于一次性验证产物，不提交到仓库。

## 验收标准

### 功能

- 自由工作台浏览器访问页面后，历史面板能看到对应页面标题、域名和 favicon；
- 页面没有可用标题时显示域名而不是空行或裸 URL；
- 页面 `getTitle()` 返回 URL-like 合成值、hostname 或空值时，历史行显示域名，不显示裸链接；
- 知识库侧栏浏览器访问页面后，同一份历史立即出现，两个入口共享数据；
- 重启应用后历史仍在，且恢复布局中的多个标签不会把旧页面重新顶到最前；
- 休眠唤醒和 LRU 重挂载不会改写历史顺序；
- 页面内链接、地址栏、书签、常用访问、历史列表、后退/前进的导航都能记录；
- 页面标题晚于历史落定时，标题能补全且不改变排序；
- 已存在真实标题的页面被慢加载重访时，空标题不会把旧标题覆盖成域名；访问时间仍更新；
- favicon 晚于历史落定时能补到同一行，且不改变该行排序；
- A→B→A 的晚到标题或 favicon 不会写到相邻页面；元数据只归属于当前已落定的导航代次；
- 点击触发的 `pushState` / hash 路由能记录；无用户手势的 hydration `replaceState` 不记录；
- 地址栏、书签、历史列表、常用访问、后退/前进跳转到 hash-only 路由时，即使没有页面手势也能记录；
- 同一站点的多个历史页面显示同一张缓存图标，不因页面数量增加而复制图标；
- 用户在一分钟内按 A→B→A 返回，A 应排到最前；
- 重定向链只记录最终页面，不出现中间跳转页堆叠；
- 快速 A→B 导航时，A 的旧防抖计时器不能在新页面落定后把 B 记成 A 的访问；
- 点击历史记录可在当前标签打开，Ctrl/Cmd 点击或行内按钮可新开标签；
- 搜索可按标题、域名和 URL 命中；
- `#/settings` 与 `#/dashboard` 这类 hash-router 路由可分别命中；普通页内锚点不新增历史行；
- 删除单条和清空全部立即生效并持久化，失败时界面不提前删除；
- 修改保留时长后，超期记录立即被裁剪；
- 超过 10,000 条时只淘汰最久未访问的记录；
- `about:blank`、错误页、`data:` 页面、含敏感 token 的 URL 和 AI 平台 webview 不进入历史；
- 单独出现 `code`、嵌套在 hash-router query 中的 token、以及带用户名/密码的 URL 都不进入历史；
- Agent 控制遮罩 active 期间不新增历史记录；
- browser-use 通过 `webNavigateTab` 创建或导航的面板不进入历史，Agent 页面内点击也不进入；
- browser-use 对既有面板直接 `wc.loadURL()` 的导航不进入历史，且 `navigation-intent` 早于 `did-navigate` 生效；
- Agent 点击 `target=_blank` / `window.open` 创建的新标签继承 `source: 'agent'`，不进入历史；普通用户弹窗仍记录；
- Agent 导航结束后的晚到标题或 favicon 不修改历史；同一标签下一次用户导航后恢复记录和元数据更新；
- 休眠后的后退/前进越过 `about:blank` 后仍能记录最终页面，不丢意图。

### 数据

- 新文件路径为 `dirname(store.path)/browser/history.json` 和 `dirname(store.path)/browser/favicons.json`，不影响书签文件；
- 安装版、开发版和便携版的历史与图标文件都与书签位于同一数据根目录；
- 文档版本、排序和字段长度符合约定；
- 普通锚点 hash-only 导航更新最近 URL 而不是新增行；`#/...`、`#!/...` hash-router 路由按不同页面记录；
- 每个 origin 最多一条当前图标映射，同一 source 只存一份；
- 删除某 origin 的最后一条历史后，其图标映射和图标被回收；清空历史后 `favicons.json` 不再保留图标；
- 时间或条数淘汰后，不再被历史引用的图标在同一轮维护中删除；
- 超过 512 个 origin 或 4 MB 时只淘汰较早的图标展示，不删除历史行；
- 一个合法的 5 MB `favicons.json` 能在加载时裁剪回 4 MB 以内，而不是等下一次维护才处理；
- `favicons.json` 损坏、超限或缺失时历史仍可读，历史行回退为本地字标；
- favicon 的 `.corrupt-*` 副本最多保留一份，不会随重复异常启动增长；
- 损坏或超大文件可恢复为空历史并保留 `.corrupt-*` 副本；
- 按 URL 4096 字符、标题 512 字符构造 10,000 条记录时，服务写入文件不超过 20 MB 加载阈值；
- 清空后重启不会恢复已清空数据；
- 浏览器历史与 favicon 缓存都不进入备份包；
- 写入进行中退出，不会出现旧数据覆盖新数据。

### UI

- 不新增常驻工具栏按钮，现有书签控件的总宽度不变；
- 书签/历史双页弹层在 320px、360px 自由面板和知识库槽宽下都能打开、滚动和关闭；
- 历史入口不依赖当前 URL，空标签和休眠标签也能打开；
- 历史行优先显示已保存的 favicon，缺少或加载失败时显示本地字标；
- 历史面板不请求 `favicon.im`、DuckDuckGo、Google 或站点根 `/favicon.ico` 作为回退；没有缓存图标时不发起探测，已有远端图标源按行懒加载；
- 页面自己声明的跨域图标 CDN 允许按 source 懒加载；这不属于历史主动探测第三方服务；
- 历史页与书签控件在浅色和深色主题下视觉一致；
- 搜索、加载更多、空状态、删除失败和清空确认均有明确反馈；
- 设置页的保留时长与清空入口在“数据与登录”分页布局稳定，不引入额外说明性文案。

### 验证

- `pnpm run lint` 通过；
- `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 通过；
- `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false` 通过；
- `pnpm run build` 通过；
- 在 `pnpm run dev` 桌面环境中实际触发上述功能链路；
- 额外覆盖 320/360px 面板、知识库槽宽、重启 3 个以上标签、休眠/LRU 唤醒、快速 A→B、A→B→A、慢 SPA 标题、空标题重访、点击触发的 pushState/hash 路由、hydration replaceState、晚到 favicon、同站点多页面共享图标、512 个 origin/4 MB 上限淘汰、5 MB 合法缓存加载裁剪、清空/删单条后的图标回收、OAuth 回调 URL、hash-router token、userinfo URL、Agent 创建面板、Agent 直连 `wc.loadURL()`、Agent `target=_blank`/`window.open`、页面内导航、离线打开历史、便携版路径和“写入中退出”；
- 无法在开发机验证的项目，明确记录原因和最小等价检查步骤。

## 风险与取舍

- **导航意图桥接增加耦合**：store 动作、`will-navigate` 和后退/前进需要共同维护意图，任何新增导航入口都必须接入，否则会漏记。用一个集中模块承载，避免散落判断。
- **重定向中间页**：900ms 防抖加 `did-stop-loading` 重置只能压低，不可能消除极慢重定向留下的过渡页。页面级去重保证不会重复，接受少量过渡页可能进入历史的残余风险。
- **历史写入时延**：防抖落盘在极端情况下可能丢失最后一条访问。退出前经同一队列 flush 可以覆盖正常关闭，不强行为每一次导航增加同步磁盘 IO。
- **SPA 手势启发式**：点击后 2 秒内的程序化 pushState 仍可能被记为用户导航；把窗口缩短会漏记慢点击，增长会引入更多误记。使用页面级 URL 去重和 900ms 落定控制影响，不引入更复杂的路由钩子。
- **页面级模型**：同一 URL 多次访问只保留最后一次时间，不提供完整的每次访问流水。对“找回页面”足够；若需要审计级访问记录，应另立方案。
- **标题质量依赖站点**：标题由页面自身提供，可能被 SPA 延后、未读数改写成带计数的文本，或在反爬页面长期为空。记录层只负责截断和空值回退，不尝试猜测或抓取标题。
- **favicon 是展示增强**：缓存可能保存到远端 URL 而非图标字节，站点离线、图标地址失效或缓存被容量淘汰时只能显示本地字标；这不影响历史可打开。若后续要求离线也稳定显示全部图标，再评估在主进程下载并缩放为小尺寸 PNG，届时必须另设网络来源白名单和体积预算。
- **跨域图标源的边界**：页面声明的跨域 CDN 图标会按 source 懒加载，历史不主动请求通用 favicon 服务；若要求绝对零第三方请求，需要收紧为只接受 data URL 与同 origin source，代价是部分站点失去图标。
- **图标去重按 source 而非感知内容**：同一个 base64 字符串或同一个图标 URL 只存一份，但不解码图片做视觉相似去重；这是避免新增图像依赖的取舍，膨胀风险已由 origin 数、单图标大小和总字节预算封顶。
- **隐私**：含敏感 token 的 URL 直接跳过，历史仍可能包含普通业务查询参数。通过默认 90 天淘汰、清空入口、不进备份和不写日志控制暴露面，但不做浏览器级隐私模式。
- **Agent 自动化**：browser-use 自动导航默认不进入用户历史，避免研究任务把大量自动化页面写进历史；用户在接管后主动点击产生的导航仍按用户行为处理。

## 参考资料

- Chromium favicon 数据库结构、PNG 位图表和按历史保留 URL 清理图标映射：[favicon_database.cc](https://chromium.googlesource.com/chromium/src/+/main/components/favicon/core/favicon_database.cc)
- Chromium 历史库结构（`urls` / `visits`）：[history_database.cc](https://chromium.googlesource.com/chromium/src/+/main/components/history/core/browser/history_database.cc)
- Chrome 历史页面默认展示最近 90 天：[Check or delete your Chrome browsing history](https://support.google.com/chrome/answer/95589)
- Firefox Places 使用独立的 `places.sqlite` 与 `favicons.sqlite`：[Profiles - Where Firefox stores your bookmarks, passwords and other user data](https://support.mozilla.org/en-US/kb/profiles-where-firefox-stores-user-data)
- Firefox `moz_icons` / `moz_icons_to_pages` 与 `expire_ms` 相关实现：[Database.cpp](https://github.com/mozilla/gecko-dev/blob/master/toolkit/components/places/Database.cpp)；Places 清理流程：[PlacesDBUtils.sys.mjs](https://github.com/mozilla/gecko-dev/blob/master/toolkit/components/places/PlacesDBUtils.sys.mjs)
