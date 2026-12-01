# Agent MCP 接入设计：内置扩展路径与分阶段实施方案

> Created: 2026-12-01 17:05 (Asia/Shanghai, UTC+08:00)；2026-12-01 经两轮独立评审后修订

本文回答一个问题：MultiDeck 侧边 Agent（嵌入 `@earendil-works/pi-coding-agent` SDK）如何获得 MCP（Model Context Protocol）能力。结论是：**不引入任何第三方适配器，直接启用 pi 内核自带的 MCP 内置扩展**。pi 自 0.99 起把 MCP 支持做成了内核内置扩展，我们当前锁定的 1.6.0 版本已经包含连接管理、OAuth、权限钩子和工具暴露分档，缺的只是 SDK 宿主侧的接线——而且这份接线有几个与直觉相反的坑（配置读取位置、project trust 默认值、通知静默），本文已逐一对照内核源码核实并给出对策。实施分三个阶段，每阶段独立可用、独立验收。

---

## 一、结论先行

选型结论：使用 pi 内核内置的 `createMcpExtension` / `createToolSearchExtension`（第二阶段再加 `createCodemodeExtension`），从 `@earendil-works/pi-coding-agent` 包根导出，**不新增任何 npm 运行时依赖**。

社区生态里有一个活跃的第三方插件 `pi-mcp-adapter`（nicobailon 维护），它在惰性启动服务器、语义工具搜索、MCP Tasks/UI apps 等高级协议特性上超出内置实现，但它是为 pi CLI 交互终端设计的：安装走 `pi install` 包机制、管理界面是 TUI overlay（`/mcp-adapter`）、生命周期假设"一次一个串行会话"。这三个假设在 MultiDeck 的 SDK 嵌入形态下全部不成立。内置路径与内核同版本发布、与我们的 `PermissionEngine`/`beforeToolCall` 权限链路同管道，是风险最低的方案。惰性进程这类独有特性属于"上百台服务器量级"的优化场景，与目标用户场景不匹配。

方案的三个技术关键路径，均经内核源码核实：

1. **三处会话创建点统一接线**：`extensionFactories` 注入 MCP 扩展并调用 `session.bindExtensions({})`，MCP 扩展靠 `session_start` 事件触发连接，缺了 bind 就静默无效——这是"Agent 现在没有 MCP"的全部根因；
2. **配置加载必须自定义**：内核默认从 `getAgentDir()`（`~/.pi/agent`）读 `mcp.json`，完全不感知 `DefaultResourceLoader` 的 agentDir，且 project trust 默认开启会读取任意工作区的 `.pi/mcp.json`——两者都必须通过 `loadConfig` 注入点接管。复用内核解析需要深导入内部模块，而包 exports 只暴露包根，深导入本身要绕行（见 3.1）；
3. **暴露档位写盘强制显式**：内核默认 exposure 是 `codemode` 而非 `direct`，不写 exposure 字段的导入配置在第一阶段会静默不可达，`McpConfigService` 必须在写盘时强制落显式值。

另有两个准入级事实必须在动工前知晓：**`session.dispose()` 不发射 `session_shutdown`**（全内核只有 `reload()` 与 `AgentSessionRuntime` 会发射，而 MultiDeck 手写逐会话管理不走 Runtime），MCP 连接与 stdio 子进程不会因会话淘汰而关闭，必须自建关闭路径（见 3.3）；**`bindExtensions` 的 bindings 参数才是通知桥接的正确机制**（`uiContext` + `mode`），内核不存在 `setUIContext` 方法（见 3.4）。

## 二、选型论证

### 候选方案对比

| | 内置 `createMcpExtension` | `pi-mcp-adapter`（社区） | 自研 MCP 客户端 |
|---|---|---|---|
| 维护方 | pi 上游，随内核同版本发布 | nicobailon 个人 | 本项目 |
| 嵌入适配 | 官方提供 SDK 工厂导出与注入点 | 为 CLI/TUI 设计，SDK 下无先例 | 全部自己做 |
| 权限管道 | 走 pi tool pipeline，`beforeToolCall` 全覆盖 | 同（底层相同） | 需重新对接 |
| 传输 | stdio + streamable HTTP | 另支持 legacy SSE、rmcp-mux | 视投入 |
| 进程模型 | 每会话持有连接 | 惰性启动、空闲停止 | 可自由设计 |
| 高级协议（elicitation/Tasks/UI apps） | 不支持 | 支持但依赖 TUI/窗口交互 | 视投入 |

`pi-mcp-adapter` 的差异化价值（惰性进程、语义搜索、keychain 存 token）对应的是"大量服务器 + CLI 重度用户"场景；MultiDeck 的目标用户是白领，服务器配置量级在个位数，按会话连接的开销可忽略。自研客户端则要在内核已有的成熟实现上重写一遍连接状态机、OAuth、断线重连，没有任何收益。内置扩展是唯一满足最小充分复杂度的选择。

### 内核能力清单（已对照 `dist/extensions/mcp/` 核实）

- 传输层：stdio 用 cross-spawn 实现（`.cmd` shim 在 Windows 可正确执行，进程树终止走 `taskkill /pid /T /F`，`windowsHide` 已设置）与 streamable HTTP；显式拒绝 legacy SSE；
- 配置格式：与 Claude Code/Cursor 一致的 `{"mcpServers": {...}}`，内核 helper `loadMcpConfig`/`updateMcpServerConfig` 提供解析与非破坏性编辑（在 `dist/extensions/mcp/config.d.ts`，**未从包根导出，需深导入**）；
- 工具注册为 `mcp__<server>__<tool>`；`exposure` 四档（`codemode` 默认 / `deferred` / `direct` / `hidden`），`toolExposure` 支持工具级通配覆盖；
- 每次调用走 pi tool pipeline，`session.agent.beforeToolCall` 可见全部 MCP 调用；`pi.getAllTools()` 报告服务器声明的 `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint` 注解；
- OAuth 实现完整（RFC 9728/8414 发现、动态注册、token 刷新），但**登录入口绑定在 TUI 的 `/mcp` 命令上，`signInMcpServer` 未从包根导出**——这决定第三阶段必须宿主自编排；
- 连接断开自动重连于下一次调用；服务器日志写 `mcp.log`。

## 三、嵌入形态的关键适配决策

### 3.1 配置位置与 project trust：两个必须接管的注入点

**这是本方案最容易踩空的部分，按直觉接线会全部落空。** 内核默认 `loadConfig` 读的是 `getAgentDir()` 下的 `mcp.json`，而 `getAgentDir()` 只看 `PI_AGENT_DIR` 环境变量、回退 `~/.pi/agent`，**不感知** `DefaultResourceLoader`/`createAgentSession` 传入的 agentDir。MultiDeck 的 agentDir 是 `dirname(store.path)/agent`（便携模式下随包迁移），两者不一致会导致：`McpConfigService` 写的配置内核永远读不到；`mcp-auth.json`（OAuth token，明文）与 `mcp.log` 落进用户主目录 `%USERPROFILE%\.pi`，破坏便携模式"数据随包、删除即清理"的承诺，还会与用户机器上可能安装的 pi CLI 互相污染。

对策：`createMcpExtension` 的两个一期注入点接线——

- `loadConfig`：自定义实现，深导入内核 `loadMcpConfig` 并显式传 `{ agentDir: <MultiDeck agentDir>, cwd, projectTrusted: false }`。`projectTrusted: false` 必须硬编码：内核 `SettingsManager` 的 trust 默认值是 `true`，而我们三处创建点从未显式关闭它，任意工作区里的 `.pi/mcp.json`（内容是可执行命令配置）会被自动采纳——这是不可接受的执行面，与 shell 工具不同，它绕过一切审批在会话启动时直接 spawn。项目级 MCP 配置永久不启用，除非未来单独设计信任交互；
- `logPath`：agentDir 下的 `mcp.log`。

`credentials`（OAuth token 存储路径）一期不接：OAuth 登录在第三期之前无法触发，token 文件根本不会被写入，默认路径错误没有实际后果；第三期接 OAuth 时一并修正。

**深导入的绕行机制（已实测可行，属方案硬成本）**：包 exports 只暴露包根与 `./rpc-entry`，裸包名深导入直接抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`；`createRequire` 的 CJS 解析同样被 exports 拦死（`"."` 无 `require` 条件），且 `import.meta.url` 在我们的 CJS 主进程产物中不存在。定位包根的两个可用手段（任选其一，已实测成立）：其一，桥接模块本身落成真 `.mjs` 文件（构建产物或运行时写入 agentDir 均可），内部用 `import.meta.resolve('@earendil-works/pi-coding-agent')` 一步拿到入口 file URL——最干净；其二，纯 CJS 下用 `require.resolve.paths('@earendil-works/pi-coding-agent')`（返回 node_modules 搜索路径数组，不做 exports 校验）配合 `existsSync` 逐个探测包目录。定位后拼出内部模块绝对路径、转 `file://` URL 用 `importEsm` 动态导入——file URL 不受 exports 约束，已实测 `runtime.js` 可导入且其内部裸导入沿 pnpm 真实路径正确解析，`createDefaultTransport`/`loadMcpConfig`/`updateMcpServerConfig`/`McpOAuthCredentialStore`/`signInMcpServer` 均可取得。四个连带约束必须遵守：TypeScript 类型完全丢失，需在桥接模块手工 `as` 回内核 `.d.ts` 声明的接口类型；asar 打包后 file URL 的加载行为未验证，若 node_modules 进了 asar 则相关文件需列入 unpack——新增打包 spike 点；pnpm symlink 在 dev 与打包环境布局不同，禁止硬编码 `node_modules` 相对路径；**`loadConfig` 是同步签名而深导入是异步 `import()`，桥接必须在首个会话创建前完成加载**（`buildSessionExtensions` 是 async 链路，在其中 await 即可满足，不能指望在 loadConfig 回调内惰性加载）。全部深导入集中到一个 `mcpKernelBridge` 模块，pi 升级时只需检查这一处的签名漂移。

### 3.2 暴露档位分阶段开放，写盘强制显式

内核默认 exposure 是 `codemode`。而 Claude Code/Cursor/pi CLI 产出的配置文件**不写** exposure 字段——直接复用或手抄的配置落入 codemode 档。第一阶段不注入 codemode 扩展时，这些工具永久不可达，内核只发一次 `ctx.ui.notify` 警告，而嵌入宿主的通知是静默的（见 3.4），用户看到的就是"配置成功、连接成功、模型从不调用"。对策两层：

- `McpConfigService` 写盘时**强制落显式 `exposure` 字段**，第一期可选值 `direct`（默认）/`deferred`/`hidden`；UI 表单不暴露 codemode；
- 自定义 `loadConfig` 做归一化兜底：读到无 exposure 的条目按 `direct` 处理；读到 `codemode` 条目在第一期降级为 `deferred` 并在状态采集时标记"档位已调整"（第二阶段开放后原样放行）。这样即使用户手工编辑了 `mcp.json`，行为也可预期。

各档位语义与分期：`direct` 工具直接声明给模型，行为最可预测，是双内核下唯一确定兼容的档位，做默认值；`deferred` 由 `tool_search` 按需加载，省上下文但依赖模型主动搜索的素质，第一期实测验证（resume 后 deferred 工具依赖 transcript 重放恢复声明，pi 1.6.0 刚修过相关 bug，列入实测点）；`hidden` 用于按工具粒度禁用；`codemode` 第二阶段验证后开放，两个硬验证点：其一，QuickJS WASM 与 worker 线程在 electron-builder 打包后的资源路径（`getCodemodeWorkerSpecifier`/`getQuickJSWasmPath`）是否可解析，wasm 可能需进 `extraResources`；其二，Web AI 内核的文本协议 tool_call 能否承载"模型写脚本"形态。任一点不满足，codemode 停留为 API 内核限定或整体放弃，不影响主线。

### 3.3 多会话并行的进程放大与关闭路径（准入级）

内置 MCP 按会话持有连接：N 个活跃会话 × M 台 enabled stdio 服务器 = N×M 个子进程。pi CLI 的串行会话假设在 MultiDeck 不成立，但目标场景服务器量级小，第一期接受按会话连接，不做共享连接池（备选架构：`createTransport` 注入点桥接主进程共享池，属演进而非推翻）。

**已实证（对照内核源码）：`session.dispose()` 不发射 `session_shutdown`**——dispose 只做 abort/ctx invalidate/断开监听；shutdown 事件全内核只有 `reload()` 与 `AgentSessionRuntime` 发射，而 MultiDeck 手写逐会话管理不走 Runtime。MCP 扩展关闭连接的唯一触发点就是 `session_shutdown` handler。也就是说不自建关闭路径，每次会话淘汰/关闭都泄漏一整套 stdio 子进程，进程随会话生命周期单调累积——这是准入级问题。

关闭路径选定 **`createTransport` 注入点拦截**（纯宿主侧、确定可控）：`createTransport` 包装默认工厂（深导入 `createDefaultTransport`，与 3.1 同一桥接模块），每创建一个 transport 就登记进以 sessionId 为键的注册表（`extensionFactories` 按会话构建，工厂闭包天然携带 sessionId）；`AgentSessionService` 的会话淘汰/关闭路径在调 `session.dispose()` **之前**先逐个 `close()` 已登记 transport——stdio 的 close 走 stdin 关闭→SIGTERM→进程树强杀（Windows `taskkill /pid /T /F`），HTTP 的 close 释放连接。注册表有一条关键不变量消除关闭竞态：**会话标记 closing 后，新登记的 transport 立即 close 而非入表**——否则重连进行中迟到的 transport 会成为孤儿进程。`session.reload()` hack（借它发射 shutdown）不可用——shutdown 后紧跟 session_start 会立即重连。

另一个边界：打包版 PATH shim（`resources/runtime/bin`）只有 `node`/`node.cmd`，**没有 `npx`**。`node` 直达命令可用随包运行时（不依赖用户装 Node），但 `npx`/`uvx` 类启动器——恰是 MCP 生态服务器的主流形态——仍依赖用户系统环境，这是验收第 9 条的重点。`ELECTRON_RUN_AS_NODE` 只存在于 spawnHook/shim 子进程作用域、不在主进程 `process.env`，不会泄漏进 MCP 子进程，已核实无此风险。

### 3.4 内核通知桥接：`bindExtensions` 的 bindings 参数

内核把配置错误、连接失败（含完整 error 与 stdio 服务器的 stderr 尾部）、"codemode 服务器但 codemode 未激活"警告、needs-auth 提示全部走 `ctx.ui.notify`；SDK 宿主不提供 UIContext 时这些是 no-op——服务器连不上时用户无任何反馈。正确机制已核实：`bindExtensions(bindings)` 的 `ExtensionBindings` 含 `uiContext` 与 `mode` 两个字段（内核不存在 `setUIContext` 方法），rpc-mode 正是这样接线的。uiContext 随 bind 一并注入，`session_start` 时的启动问题报告一条不漏，比事后补设更完整。

桥接设计：`notify` 进主进程聚合，既是连接失败诊断的权威来源（见 3.5），也在设置 UI 以非阻塞状态条呈现；`input`/`select` 第一期返回 undefined（TUI 登录流不用）。两个呈现细节：notify 的错误文本实际粒度是"错误首行 + stderr 首行"（内核 `reportProblems` 经 `firstLine` 截断，ENOENT 类失败通常够用，多行堆栈会丢——需要完整诊断时对 needs-attention 消息做原始文本留存）；notify 文本以 `Run /mcp to fix.` 这类 TUI 残留指引结尾，呈现前剥离。`mode` 传 `"print"`：传 `"tui"` 会让 `/mcp` 类命令走 TUI overlay 组件（嵌入形态无法承载），print 分支退化为纯文本 notify 恰好可承载；`mode` 同时影响 `ctx.hasUI()`（print 下为 false，个别扩展可能跳过交互降级路径，一期无依赖此能力的自有扩展，括注备查）。

### 3.5 连接状态采集的现实方案

`McpServerConnection` 实例表是扩展闭包私有状态，`pi.getMcpServers()` 返回的是注册信息而非连接状态——内核没有暴露连接状态 API。可行的是三层拼合：

1. `loadConfig` 包装层截获服务器清单与配置错误（`LoadedMcpConfig.errors`），这是"配置了哪些服务器、哪些配置非法"的权威来源；
2. 启动失败明细来自 3.4 的 notify 桥接——`mcp.log` 帮不上忙：它只记录服务器主动发出的 `notifications/message`，**服务器根本没连上时这个文件一个字都不会有**（spawn ENOENT、HTTP 401、握手超时都不落盘）。notify 桥接按消息内容归并到服务器状态，是失败诊断的唯一权威来源；
3. `session.getAllTools()` 是公开方法（无需注入旁路扩展），主进程按 `mcp__<server>__` 前缀 diff 推断哪些服务器"工具可用"。注意语义边界：服务器断线时内核不撤销工具注册（掉线服务器的工具定义原样保留，下一次调用时懒重连），所以状态点表达的是**"工具可用"而非"实时连接中"**——UI 状态语义按此措辞，行为上无害（调用即重连）。

`mcp.log` 降级为"服务器自身日志"的辅助查看入口。状态聚合放主进程 `McpConfigService`，跨会话归并：任一活跃会话中工具可用即视为可用，全部会话不可用且 notify 有失败记录则标失败。

### 3.6 权限分级：利用注解，不用服务器级信任一刀切

`permissionPolicy.ts` 对未登记工具落 `UNKNOWN_EFFECT`（rank 8，逐次询问）。MCP 工具的分层判定规则：

1. `beforeToolCall` 拿到 `mcp__<server>__<tool>` 调用时，从 `session.getAllTools()`（公开方法，ToolInfo 带 `annotations` 与 `exposure` 字段，已核实）查该工具的注解：`readOnlyHint === true` 按 `read` 级处理（只读工具自动放行率高，符合白领心智——大部分 MCP 工具是查询类）；无注解或非只读按 `write` 级处理；
2. 用户在设置 UI 可将单台服务器标记"信任"——信任仅升级**非只读**工具为自动放行，只读工具行为不变。避免"30 个只读工具的服务器为了 2 个写工具全开"或反过来的一刀切；
3. `destructiveHint === true` 的工具始终逐次询问，信任标记不豁免——删除/不可逆操作不配自动放行；
4. `hidden` 工具内核侧不可达，不进权限判定；`readonly` 遗留模式的判定路径实现前先核实（该模式是内部不可选别名），不假设。

审批卡按 `mcp__<server>__<tool>` 的分段拆开呈现"服务器 / 工具"，参数 JSON 折叠展示，不做定制美化。`agentFileChangeTracker` 不知道 MCP 工具可能写文件——MCP 写文件不进撤销基线，第一期接受此边界并写入用户文档（filesystem 类服务器的写入无"安全撤销"保护）。

### 3.7 配置变更的生效语义

`agentDir/mcp.json` 由 `McpConfigService` 统一管理（深导入内核 `updateMcpServerConfig` 做非破坏性编辑，保留文件其余内容与缩进）。生效语义：新建/恢复/fork 会话在 `session_start` 读盘，自动吃到**当前**配置（fork 继承的不是 fork 时刻快照，文档明确此语义）；已运行会话内变更不重连，UI 保存后提示"新会话生效"，会话卡片提供"重新加载会话"入口（复用 dispose+新建路径）。不做运行中热重连。

`agentDir/settings.json` 是用户可编辑文件，手工写入限制性 `defaultTools`（非 `+` 前缀形态）会静默隐藏全部 MCP 工具——第一期在文档声明该边界，不主动改写用户 settings。

## 四、实施方案

### 4.1 主进程 `McpConfigService`（新增）

职责：`agentDir/mcp.json` 读写校验（复用内核深导入 helper）、exposure 强制显式写盘、服务器信任标记持久化（存 electron-store 而非 mcp.json，保持配置文件跨客户端兼容）、连接状态聚合（3.5 三层）、`mcp.log` 尾部读取，IPC 统一 `{ success, data?, error? }` 形态。配置文件保持与 `pi mcp add` 产物兼容——差异仅在 exposure 字段显式化，这是合法字段，其他客户端读取不受影响。`${VAR}` 与 `!command` 取值语法按内核语义透传，密钥不在 UI 明文回显。

### 4.2 会话接线：单点集中而非三处分散

三处创建点（newSession / resumeSession / forkSessionAtLeaf）都调用 `buildCompressionExtensions(sessionId)` 构建扩展数组——把 MCP 三件套并入该方法（更名为 `buildSessionExtensions`），天然三处同构，消除"漏改 fork 路径"的整类风险。注入内容：

```text
createMcpExtension({
  loadConfig: 自定义（agentDir 修正 + projectTrusted:false + exposure 归一化 + 清单截获）
  logPath: agentDir 内路径
  createTransport: 包装 createDefaultTransport，登记 per-session transport 注册表（3.3 关闭路径）
  openUrl: shell.openExternal（第三阶段 OAuth 用，先行接线）
})
createToolSearchExtension()
// createCodemodeExtension() 第二阶段才加入
```

`createAgentSession` 返回后调用 `session.bindExtensions({ uiContext, mode: 'print' })`——bind 触发 `session_start`（MCP 服务器后台连接），uiContext 同时完成通知桥接（3.4），启动问题报告一条不漏。会话淘汰/关闭路径在 `session.dispose()` 之前先关闭该会话登记的 transport（3.3）。不手动 `applyOverrides({ defaultTools })`：限制性写法会隐藏 MCP 工具，而 `deferred`/`codemode` 档位的工具激活由 MCP 扩展按服务器档位自动完成（内核 `reachesTools` 门控），宿主无需也不应干预。

### 4.3 渲染层：设置 UI 与运行状态

`AgentSettingsDialog` 新增 MCP 分区，遵循 DESIGN.md 与界面文案规范：

- 服务器列表：名称、类型图标（stdio/HTTP）、enabled 开关、信任标记、连接状态点（连接中/已连接/失败）、工具数；
- 添加/编辑表单：stdio（command/args/env/cwd）与 HTTP（url/headers）两种形态，exposure 下拉（第一期三档），toolExposure 高级编辑第一期限 JSON 文本域；
- 失败诊断：点击失败状态展开 notify 桥接捕获的错误明细（粒度为错误首行 + stderr 首行，见 3.4）；`mcp.log` 仅作服务器自身日志的辅助查看入口；
- 保存配置后提示新会话生效（3.7）。

会话内 `mcp__*` 调用走 ToolGroup 通用渲染；审批卡按 3.6 呈现。内核 notify 桥接后的呈现位置：非阻塞状态条，不打断对话流。

### 4.4 资源工具的第一期处理

资源工具（`list_mcp_resources`/`list_mcp_resource_templates`/`read_mcp_resource`）随连接自动注册，exposure 取所有带资源服务器中的最宽档——任何一台 direct 服务器带资源，模型就凭空多出三个工具。对工具数量敏感的 Web AI 内核（prompt 序列化体积）这不是零成本。第一期 spike 实测其注册行为：若可配置抑制则抑制到第三期；若不可配置，接受其存在并在 4.5 的 prompt 体积实测中一并计入。

### 4.5 Web AI 内核兼容性边界

Web AI 模式（`api='web'` StreamFn）用文本协议 tool_call 承载工具循环，MCP 工具对它是普通 pi 工具，理论零额外适配。两个实测点列入第一期验收：direct 档位工具在网页模型上的调用成功率；工具数量膨胀后 prompt 体积对网页平台输入上限的冲击。不合格则降级为"Web AI 内核会话跳过 MCP 挂载"并文档化——不做内核分叉改造。

### 4.6 第三阶段：OAuth 宿主自编排

`signInMcpServer` 未从包根导出，内核登录入口绑定在 TUI `/mcp` 命令，交互回退（浏览器不可达时粘贴重定向 URL）走 `ctx.ui.input`——嵌入下是 no-op，直接接线会无声失败。第三阶段按"宿主自编排"重写：深导入内核 oauth 模块的 `signInMcpServer`/`createMcpAuthProvider`（走 3.1 同一 `mcpKernelBridge` 桥接；其 `prompt` 接口恰好就是宿主编排面），宿主实现登录 UI 编排（进度、取消、粘贴重定向 URL 输入框），loopback 回调服务器由内核持有、宿主不做端口生命周期管理；同期接线 `credentials` 注入点修正 token 存储路径到 agentDir 内。token 落盘 `mcp-auth.json` 为明文，敏感性等同 `auth.json`，写入用户文档。若届时上游已导出公共 API，优先切换。

## 五、验收标准

### 第一阶段（最小闭环）

1. 配置一台 stdio 服务器（`npx -y @modelcontextprotocol/server-filesystem` 限定会话目录）与一台本地 HTTP mock 服务器，`pnpm dev` 新建会话，设置 UI 显示已连接、工具数正确（状态采集三层拼合的准确性一并验证）；
2. direct 档位下模型在 **API 内核**会话中成功调用 MCP 工具完成任务；**Web AI 内核**direct 档位实测出结论（成功则支持，失败则按 4.5 降级）；
3. 权限行为矩阵实测：只读注解工具自动放行 / 非只读未信任逐次询问 / 信任后自动放行 / destructiveHint 工具始终询问 / deny 后结果正确回传模型而非崩溃；
4. **安全回归**：会话 cwd 放置含恶意命令的 `.pi/mcp.json`，验证其不被读取、进程不产生；
5. fork 与 resume 会话 MCP 行为与新建一致（`buildSessionExtensions` 单点接线后此项重点验证 resume 后 deferred 工具声明恢复）；
6. 生命周期实证：空闲淘汰/手动关闭会话后 stdio 子进程退出——验证的是 3.3 的 transport 注册表关闭路径而非内核 shutdown 事件（已实证内核无此事件）；两会话并行时进程计数符合 N×M 预期，会话淘汰后回落；
7. 配置语义：无 exposure 字段的导入配置按 direct 生效；手写 codemode 档位被降级并标记；变更后新会话生效、运行中会话不变；fork 吃当前配置；
8. 位置实证：`mcp.json`/`mcp.log` 落在 `dirname(store.path)/agent` 下，`%USERPROFILE%\.pi` 不产生任何文件（`mcp-auth.json` 的存储路径修正属第三期，一期 OAuth 不可触发、该文件不应存在——存在即缺陷）；便携模式打包后复查一遍；
9. Windows 专项：cross-spawn 下 `npx` stdio 服务器实连（cross-spawn 正确处理 `.cmd` shim；重点观察 `npx` 首次下载的交互行为与打包版 shim 里只有 node 没有 npx 的边界——用户系统无 Node 时 npx 形态服务器起不来，UI 失败诊断需能呈现这一事实）；
10. `pnpm run lint`、两侧定向 tsc、`pnpm run build` 全绿。

### 第二阶段（codemode 档位）

1. dev 下 codemode 档位服务器可被模型脚本调用；
2. **nsis 安装包环境**重复验证（wasm/worker 资源路径是打包敏感点）；
3. Web AI 内核实测结论落盘，决定 codemode 是否内核限定。

### 第三阶段（OAuth 与资源）

1. 一台真实 OAuth 服务器（如 Sentry）完成登录、调用、token 过期自动刷新全流程，含"浏览器不可达时粘贴重定向 URL"的回退路径；
2. `mcp-auth.json` 明文风险写入用户文档；
3. 资源工具去留定型并文档化。

## 六、风险与约束

- **stdio 命令注入面**：`mcp.json` 等价于任意命令执行能力。agentDir 级配置只有本机用户可写，风险与 shell 工具同级；项目级 `.pi/mcp.json` 永久不启用是本方案的核心安全决策，验收第 4 条是其回归保障。
- **深导入脆弱性**：`loadMcpConfig`/`updateMcpServerConfig`/`createDefaultTransport`/`signInMcpServer` 等均未从包根导出，全部经 `mcpKernelBridge` 单点桥接（file URL 绕行 + 手工类型回补），pi 升级必须检查该桥接的签名漂移与 asar 内 file URL 加载行为——列入 pi 升级检查单。
- **进程放大**：第一期不做连接池，设置 UI 显示连接事实作为透明度兜底；验收第 6 条保证无泄漏。
- **内核升级跟随**：deferred 工具 resume 恢复依赖 1.6.0 刚修的 transcript 重放行为；升级 pi 版本时回归验收清单第 5 条。
- **不做的事**：不实现惰性进程池；不支持 legacy SSE；不引入 MCP prompts/elicitation/sampling/Tasks/UI apps（嵌入场景无对应 UI 承载）；不做"一键导入其他客户端配置"的过度便利（坚持显式审查后添加）。

## 七、推进顺序

1. spike（预计半天）：asar/打包环境下 file URL 深导入加载验证 + Windows stdio 实连 + 资源工具注册行为 + transport 注册表关闭路径的最小验证；
2. `McpConfigService` + IPC + 设置 UI（先能管配置）；
3. `buildSessionExtensions` 单点接线 + `bindExtensions` + 通知桥接 + 权限注解分层；
4. 第一阶段验收（独立 worker 审查 + dev 实测）；
5. codemode spike → 第二阶段；
6. OAuth 宿主自编排 → 第三阶段。

每阶段结束更新本文档验收状态；全部落地后归档至 `docs/archive/`。
