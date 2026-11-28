> Created: 2026-11-28 09:38 (Asia/Shanghai)

# WorkBuddy 供应商接入设计方案

## 背景与目标

magpie（本地聚合网关）通过社区插件 `@magpie-community/opencode-workbuddy-auth` 支持 WorkBuddy 订阅授权：用户在系统浏览器里完成腾讯登录页授权后，插件轮询换取 token，即可用订阅额度调用 WorkBuddy 托管的模型（GLM、DeepSeek、Kimi、MiniMax、Hy 系列等）。本方案把同等能力移植到 MultiChat-desk 的 workbench Agent：新增 `workbuddy`（国内版，copilot.tencent.com）与 `workbuddy-ai`（国际版，www.workbuddy.ai）两个订阅供应商，浏览器授权登录、自动续期、模型目录实时拉取、流式对话全链路打通。

## 调研结论（实证 + magpie 插件源码）

### WorkBuddy 服务端契约

以下结论来自对 `@magpie-community/opencode-workbuddy-auth` v0.2.44 源码（5661 行格式化 bundle + README）的逐段精读，并用本机 magpie 已登录凭据做了真实 HTTP 探测验证：

**浏览器授权流**（无任何粘贴步骤）：

1. `POST <endpoint>/v2/plugin/auth/state?platform=<workbuddy|workbuddy-ai>`（无鉴权，带 `X-No-Authorization` 等四个豁免头）→ 返回 `{state, authUrl}`
2. 给 `authUrl` 追加 `version=5.9.3` 与 `loginSessionId=<16字节hex>`（version 低于 5.8.0 时国内版登录页不显示企业微信入口）
3. 打开浏览器让用户登录；同时每秒轮询 `GET /v2/plugin/auth/token?state=<state>`，错误码 11217 或 HTTP 408/429 表示"还没登录完"，继续重试，5 分钟超时
4. 拿到 `{accessToken, refreshToken, expiresAt/expiresIn, domain, tokenType, refreshExpiresAt/refreshExpiresIn}` 后，再轮询 `GET /v2/plugin/login/account?state=...`（带 Bearer，错误码 12151 重试）取 `uid`；若账号属于企业/团队，从 `/login/account` 或 `GET /v2/plugin/accounts` 解析 `enterpriseId`
5. 最终凭据形态：`{refresh, access, expires, uid, domain, enterpriseId?, refreshExpiresAt?, tokenType?}`——与 pi-ai 的 `OAuthCredential`（refresh/access/expires 三必填 + 索引签名扩展字段）天然兼容

**Token 续期**：

- `POST <endpoint>/v2/plugin/auth/token/refresh`，头 `X-Refresh-Token`、`X-Auth-Refresh-Source: plugin`、`X-Domain`，refresh token 单次使用且轮换
- 国内版浏览器授权的 access token 寿命 28 天、refresh token 30 天；国际版 access token 长达一年
- 关键设计：每次续期会签发**新的 refresh token 并重置 30 天窗口**，因此"至少每月活跃一次"的账号永不掉签。magpie 插件的提前续期规则：长寿命 token（≥20 天）在剩余 ≤10 天**或**签发满 1 天时提前续期，失败按指数退避重试且**回退用旧 access token**
- pi-ai 内核对 refresh token 的处理已正确（`refreshStoredOAuthCredential` 在 `credentials.modify` 锁内做"双检 + 单次刷新"，天然防并发重复消耗 refresh token）；**但 pi 刷新失败会直接抛错，不像插件回退用旧 access token**——这层回退必须在我们自己的 `refreshToken` 实现里补上

**对话请求**（`POST <endpoint>/v2/chat/completions`，仅流式）：

- 实证：普通 JSON body 即可，**gzip 非必需**；`X-User-Id`/`X-Domain` 缺失也能 200（服务端从 token 识别身份），但为了用量归属准确应照发
- 实证必需头：`Authorization: Bearer` + `User-Agent` 以 `WorkBuddy/<version>` 开头（否则错误码 10085）。插件按官方客户端原样发：`WorkBuddy/5.9.3 WorkBuddy/5.9.3 CLI/2.165.0`，另有 `X-Product: SaaS`、`X-IDE-Type/Name/Version`、`X-Agent-Purpose/Intent`、`X-Requested-With` 等用量归属头
- 流式 chunk 的推理在 `delta.reasoning_content`（pi-ai 原生解析该字段，零适配）；`tool_calls: []` 空数组噪音会被 pi-ai 自然跳过（空循环），无 README 所述的推理块碎裂问题
- 实证 usage chunk 结构标准（`completion_tokens_details.reasoning_tokens` 等），pi-ai 可解析
- 关键 body 适配（插件 `systemOn`/`asReasoning`/`callText`）：
  - assistant 历史消息的 `reasoning_content`/`reasoning_details` 必须改写成 `reasoning` 字段——实测 `reasoning_content` 会被服务端丢弃（思维链上下文丢失），`reasoning` 在部分模型可达。pi-ai 回放历史时写的就是 `reasoning_content`（thinkingSignature 为字段名），**不改写则 kimi-k2.6/minimax-m3 等模型的多轮思维链上下文丢失**
  - 无 system 开头时前置 `"You are a helpful assistant."`
  - `kimi-k3.1-pro` 系列：只有 tool_calls 无文本的 assistant 回合 content 置为单空格（否则 400 "Invalid request parameters"，agent 第二次工具循环必挂）
  - `max_completion_tokens` → `max_tokens`、`developer` → `system`（pi-ai 用 compat 配置即可原生处理，无需 body 钩子）
  - 渠道审查词改写（FLAGGED 表逐条替换，防 11128 "Illegal API invocation"）——主要包括 Claude Code 身份行、`Main branch (you will usually use this for PRs)`、`Codex CLI is an open source project led by OpenAI.`（后者需要前置大写 The）。这些只影响从其他 agent 迁移来的会话，但实现成本极低（5 条正则），值得保留
- **reasoning_effort 直通**：实证 `reasoning_effort: low` 生效（usage 里 reasoning_tokens 24）。pi-ai 在 compat 开启 `supportsReasoningEffort` 且 thinkingFormat 未特化时，默认路径就发 `reasoning_effort`；workbench UI 的 thinkingLevel 总是会显式传递（off 映射为 `none` 需要 thinkingLevelMap.off='none'），因此**不需要**插件那套"默认 effort 注入"逻辑
- 国内版 claude-* 模型另有 Anthropic Messages 路由（`/v1/messages`），effort 语义更真实；但本账号 cli 目录未含 claude 模型，无法实测，且 Messages 的鉴权头组合（Authorization Bearer vs x-api-key）未经实证——**v1 全部走 chat completions**（该端点对所有模型可用），claude 模型的 max 档 effort 收益作为后续项

**模型目录**（`GET <endpoint>/v3/config`，带全套签名头 + CLI User-Agent）：

- 实证结构：`data.agents[]` 中 `name === 'cli'` 的 `models` 数组是模型 id 清单；`data.models[]` 是详情（`maxInputTokens`/`maxOutputTokens`/`supportsImages`/`supportsReasoning`/`reasoning.supportedEfforts`/`reasoning.defaultEffort`/`onlyReasoning`/`credits`）；`custom:` 前缀的企业自建模型追加在后
- 推理档位：`supportedEfforts` 优先；缺失时按插件实证取 low/high/max + 自身默认。`onlyReasoning:false` 或 `deepseek-v4.1-flash(-sg)`（实测 none 可用）可加 `none` 档——映射到 pi 的 `thinkingLevelMap`，`none`→`off`，不支持档位置 null（pi 自动 clamp）
- 价格：`credits`（"x0.29"）+ `modelPromotions` 折扣——v1 不展示价格，跳过

### pi-ai / pi-coding-agent 内核机制结论

- `registerProvider` 的 `ProviderConfigInput` 支持 `oauth: ExtensionOAuthConfig`（login/refreshToken/getApiKey/modifyModels），adapter 桥接 `OAuthLoginCallbacks` 到 canonical `AuthInteraction`（`onAuth`→`auth_url` 通知——**ProviderAuthController 已实现在 auth_url 时自动 shell.openExternal 打开浏览器**，授权页自动弹出零适配）
- `toAuth` 只能返回 apiKey，没有 per-credential headers；但 `ProviderConfigInput.headers`（静态）会被 composer 合入每个请求（`withConfiguredAuth`）。`X-User-Id`/`X-Domain`/`X-Enterprise-Id` 在同一登录生命周期内不变，因此方案是：**登录成功后用静态 headers 重注册 provider**（与既有 magpie 目录重注册同款模式），登出后清掉。登出重启场景下 uid 可从 access token 的 JWT `sub` 字段还原（实证一致），enterpriseId 从 electron-store 缓存还原
- pi-ai 的 OpenAI SDK client `defaultHeaders` 后写覆盖默认值（buildHeaders 后者胜），自定义 `User-Agent` 能生效
- 请求级注入点：`streamSimple` 的 `options.fetch` 会原样传给 OpenAI SDK——方案用自定义 fetch 包装全局 fetch，在进入 SDK 前对 chat body 做 JSON 变换（reasoning 改写/unflag/单空格修复/system 前置），SSE 解析和消息转换完全复用内核
- 刷新时序：`expires` 字段是唯一控制信号。设计上在凭据里把 `expires` 写成 `min(真实过期, 签发时刻+24h)`（真实值另存 `realExpires`）——pi 每天至少触发一次 refresh，自然达成"活跃账号 refresh token 窗口永远滚动重置"，不需要额外后台定时器
- `refreshModels` 返回值投影链路已证不可靠（知识库既有教训），模型目录照 magpie 先例用"后台 fetch + registerProvider 重注册"

### 范围裁剪（最小充分）

以下插件能力**不进入 v1**：API key 登录方式（订阅授权是用户目标）、桌面应用凭据读取（5.6+ 已加密不可用）、文件导入、企业 SSO 路由（endpoint 仍用构建默认域名，enterpriseId 头照发即可覆盖云端企业）、extra_vars 埋点、TTS/ASR/视频/绘图、免费模型过滤开关、DeepSeek Harness 改名、工具 schema 深度净化（验收时若实际触发 400 再补）、Claude 模型的 Messages 路由与 effort max 档、用量/额度展示（**2026-11-28 已补上，见文末"积分额度查询"追加节**）。

> **裁剪修正（验收后）**：会话归属 ID（X-Conversation-ID/Request-ID/Message-ID）原按"仅影响后台用量归组"裁剪，运行态验收实证**国际站免费模型把 trio 当渠道校验要件，缺失直接 400 code 11128**，该假设被证伪，必须随 chat 请求注入。ID 语义与插件/官方客户端一致：message/request 每请求新 hex 且同值，turn 由用户本轮发送内容签名派生（同一发送的多步共享），conversation 由首条用户消息派生。同时补齐 `X-Agent-Type: main` / `X-Agent-Runtime: local-agent` 与 `X-Stainless-*` SDK 指纹系列，与官方客户端头部画像对齐，降低被未来指纹库更新命中的风险。

## 实现方案

> **评审修订（独立 worker 评审后）**：以下修订已并入方案，原文冲突处以修订为准：
>
> 1. **退避算法**：pi 的 `expiresSoon` 带 5 分钟下限（`Math.max(5min, …)`），指数退避的 1/2/4 分钟档静默窗口恒为 0。简化为固定写期：refresh 失败但 access 真有效时，返回 merge 后原凭据并将 `expires` 改写为 `now + 15min`（净静默约 10 分钟），成功一次即回正。
> 2. **refresh 必须整体 merge**：pi 的 `modify` 回调返回值整体替换凭据，`refreshToken` 成功/失败路径都必须保留 uid/domain/enterpriseId/realExpires 等身份字段，login 返回时一次写全。
> 3. **重注册陷阱**：`validateExtensionProvider` 校验裸入参，重注册必须每次传完整 config（baseUrl/oauth/streamSimple/apiKey/headers/models 全量），仅替换 models/headers 字段——知识库既有教训，违反会直接抛错。
> 4. ~~**quota 链路排除**~~（2026-11-28 废止）：当初判断"WorkBuddy 没有公开额度查询语义"是错的——插件实证 `/billing/meter/*` 用同一 OAuth token 即可读。已改为在 ProviderQuotaService 挂专用 fetcher，`buildQuotaTargets` 不再排除两站点（见文末追加节）。
> 5. **弃用 env 插值方案**：评审曾建议用 `credential.env` + `$VAR` 模板插值替代重注册，经验证不成立——`resolveHeadersOrThrow` 对缺失环境变量**抛错**而非丢弃 header，企业头的条件存在性无法用模板表达，且会导致整个 toAuth 解析失败。维持重注册方案。
> 6. **云端企业账号**：按凭据 domain 是否匹配 cloud-hosted 模式（`*.sso.copilot.tencent.com`/`*.copilot.qq.com`/`*.sso.codebuddy.cn`）决定 provider baseUrl 与所有 API 调用的 endpoint——cloud-hosted 企业在默认 endpoint 完全不可用而非降级，per-domain baseUrl 只在重注册 config 里生效，代价极小，保留支持。
> 7. **登录完成钩子位置**：挂在构造 ProviderAuthController 的 `onChange` 回调上，检测 `operation.status === 'success'` 且 providerId 属于两站点时触发（start/respond 时机凭据尚未就绪）。启动恢复直接读 `agentDir/auth.json`（authPath 已知），不需要 electron-store 缓存，无漂移面。
> 8. **砍掉静态回退目录**：未登录注册空目录（与 magpie 网关"离线无死模型"哲学一致），README 清单已漂移且维护成本高；已登录拉取失败才回退持久化缓存。
> 9. **不伪造 X-Stainless-* 头**：实证不必要，SDK 自带真实值。
> 10. **streamSimple 委托 compat 注册表**：从 `@earendil-works/pi-ai/compat` 的 `getApiProvider('openai-completions')` 取（importEsm 懒加载），与 composer 回退同源，不直接 import 具体实现文件。fetch 包装容忍 Request 对象输入、改写后删除 content-length。登录轮询每轮检查 `callbacks.signal.aborted`。
> 11. **realExpires 缺失语义**：登录/刷新时恒从响应 `expiresAt ?? now + expiresIn*1000` 计算并持久化；极端缺失时视为保守有效（依赖服务端 401 暴露），不立即判死。

### 新增 `src/main/services/workbuddyProvider.ts`

单一模块承载两个站点的全部供应商逻辑，结构：

- `SITES`：`workbuddy` / `workbuddy-ai` 的站点配置（endpoint、app/cli 版本号、实证丢图模型正则）
- `browserLogin(site, callbacks)`：实现 `ExtensionOAuthConfig.login`——state 申请 → `onAuth` 上报授权 URL → token/account 双轮询 → 返回 `OAuthCredentials`（含 uid/domain/enterpriseId/realExpires 扩展字段），尊重 `callbacks.signal` 中断轮询
- `refreshToken(credential)`：调 refresh 端点；实现三层语义：
  1. 成功：合并新 token 字段，`expires` 写 `min(realExpires, now+24h)`（驱动 pi 每日滚动续期），清除退避标记
  2. 失败但 access 仍真有效（`realExpires` 未到）：返回原凭据 + `expires` 固定后延 15 分钟（净静默约 10 分钟，评审修订 1），避免每个请求都打一次必败的 refresh
  3. refresh token 已过期且 access 也已过期：抛错，用户需重新登录
- `getApiKey`：返回 access token
- `chatFetch`：包装 fetch——识别 `chat/completions` 请求，JSON 解析 body 做四处改写（reasoning 字段改写、system 前置、unflag、kimi 单空格修复），同时注入会话归属三头（内容派生稳定 ID）与 X-Agent/X-Stainless 客户端画像头，其余请求原样透传
- `streamSimple(model, context, options)`：取 pi 内核 `getApiProvider('openai-completions').streamSimple`，注入包装后的 fetch 调用
- `fetchCatalog(site, credential)`：带签名头拉 `/v3/config`，按插件实证规则解析 cli agent 清单 + 详情 + thinkingLevelMap，映射为 `ProviderModelConfig[]`（api: openai-completions，compat: `{supportsDeveloperRole: false, maxTokensField: 'max_tokens', supportsReasoningEffort: true}`）
- 目录持久化：复用 magpie 同款 `models-store.json` 形态写 `agentDir/models-store.json` 的对应 providerId 键
- 不做静态回退目录（评审修订 8）：未登录注册空目录，已登录拉取失败时回退持久化缓存

### `AgentSessionService` 接入点

1. **启动注册**（紧跟 `ensureMagpieProvider` 后）：直接读 `agentDir/auth.json` 持久化凭据（uid 缺失时从 access token 的 JWT `sub` 还原，评审修订 7）→ 用静态 headers + 持久化缓存目录 registerProvider 两个站点 → 后台异步拉取实时目录（有凭据才拉）→ 成功后重注册 + 持久化 + 修剪失效收藏键（复用 `pruneCatalogedKeys`）
2. **登录完成钩子**：`startProviderLogin`/`respondProviderAuth` 完成后已有 `sendRuntimeChanged('login')`；在 ProviderAuthController 成功回调链路（或 service 轮询快照时机）检测 workbuddy 两站点凭据就绪 → 缓存账号元数据到 store → 带 uid/domain/enterpriseId headers 重注册 → 触发目录拉取
3. **登出钩子**：`logoutProvider` 中若 providerId 属两站点，清账号元数据缓存 + 无 uid 头重注册
4. **手动刷新**：`refreshProviderModels` 接入两站点目录拉取（同 magpie 分支结构）

### UI 与图标

- 无需改设置页逻辑：`oauthAvailable`/`isSubscription` 自动驱动"订阅登录"按钮、订阅徽标与置顶分组
- `src/renderer/src/assets/providers/` 新增一枚 `workbuddy.svg`（官网圆形渐变品牌 logo），`index.ts` 中 `workbuddy` 与 `workbuddy-ai` 共用映射（两站点同一品牌同一官网资产）
- 供应商名：`WorkBuddy` / `WorkBuddy 国际版`（与国际版登录页对产品名的区分一致——magpie 插件也是两个站点分列）

### 不做的事（明确边界）

- 不改 pi-ai / pi-coding-agent 内核任何文件（node_modules 补丁不可维护）
- 不接 API key 登录方式、桌面凭据导入、企业自托管路由
- ~~不接额度/账单接口（`/billing/meter/*`）~~（2026-11-28 废止，见文末追加节）
- 不动既有 magpie 网关供应商

## 风险与缓解

- **凭据格式 drift**：`expires` 造假值（24h）会让"凭据还剩多久"的展示类消费者误读——目前 MultiChat 没有此类 UI；realExpires 保留原值备查
- **refresh 退避与 pi 锁交互**：退避只是把 `expires` 后延，pi 的双检锁语义不变；若用户手动重登，新凭据整体替换，退避标记随之消失
- **streamSimple 覆盖范围**：自定义 fetch 只在 `model.api === extension.api`（openai-completions）且属于本 provider 时生效（composer 按 provider 隔离 streamSimple），不影响其他供应商
- **11128 渠道审查**：pi-agent 自身系统提示不在 FLAGGED 清单内（插件清单只有 Claude Code/Codex CLI/DeepSeek Harness 相关行），正常工作流不受影响；改写逻辑仅为迁移会话兜底
- **多账号**：pi 的 CredentialStore 是一供应商一凭据，与 pi 内置供应商的语义一致；双站点（国内/国际）天然是独立凭据

## 验收标准

1. 未登录状态：两站点出现在供应商列表，带订阅徽标、品牌图标、"订阅登录"按钮，目录为空（不做静态回退，评审修订 8）
2. 登录链路：点订阅登录 → 系统浏览器自动打开腾讯授权页 → 完成登录（国内版可测手机号验证码登录）→ 对话框自动变成功 → 供应商配置状态变为已登录，无需粘贴任何内容
3. 目录：登录后模型列表切换为 `/v3/config` 实时目录（国内版实证 17 个 cli 模型），重启应用后目录仍在（持久化缓存），且模型参数（context/maxTokens/推理档位）与 config 一致；图片输入在 config 基础上应用实证修正（国际版 glm- 系为 text-only）
4. 对话链路（CDP 实测）：选 deepseek-v4.1-flash 发消息 → 流式回复正常、thinking 块正常展示；带工具调用的多轮 agent 任务完整跑通（验证 reasoning 改写与 tool_calls 链路）；thinkingLevel 切 off/low/high 时服务端 reasoning_tokens 行为对应变化
5. 续期：构造 expires 临近过期的凭据（或直接等 24h 滚动窗口，单元级验证 merge 逻辑），getAuth 触发刷新且新 refresh token 落盘；断网刷新失败时旧 access token 仍可完成请求（回退语义）
6. 登出：退出登录后凭据删除、供应商回到未配置状态、请求头中的身份注入（X-User-Id/X-Domain/企业头）随重注册移除
7. 回归：`pnpm run lint` + `pnpm run build` 通过；既有 magpie/Anthropic 等供应商登录与对话不受影响
8. 独立 worker 验收：按本清单逐项核对实现覆盖率 + 真实端到端验证（含浏览器授权实测）

---

## 追加：积分额度查询（2026-11-28 14:46 实施）

v1 按"无公开额度查询语义"裁剪了用量展示，复核 magpie 插件 `usage()` 后证实判断错误：计费接口与对话共用同一 OAuth token 与 endpoint（企业 cloud-hosted 域名自动路由），无任何额外授权要求。已接入 ProviderQuotaService 通用额度链路，`AgentProviderQuotaBar` 零改动直接展示。

### 接口契约（插件实证）

- `POST /billing/meter/get-user-resource-summary`（无 v2 前缀）是主体：返回 `IsPaidUser`/`SubscriptionPackageCode`/`CreditGroups`/`Packages`。包头与对话链路的插件形态一致：`Bearer` + `X-User-Id` + `X-Domain` + `X-Product: SaaS` + `X-IDE-Type: WorkBuddy` + `User-Agent: WorkBuddy/<app>`（缺 UA 实证 10085），企业头照发。
- 积分分组以 `CreditGroups[].Kind` 为准：`plan_base`（套餐基础）是一桶，`plan_bonus`/`addon`/`benefit` 合为"额外积分"——两组是独立账户，套餐耗尽后额外积分继续服务，合并展示会在月初把卡片撑满。拆行展示：`套餐积分`/`额外积分`/`总积分`（单一组时合并为一行）；`CycleRemainCapacity` 无总量的预付包单列"预付积分"余额行。summary 缺 `CreditGroups` 时按客户端 resolveCreditGroup 的套餐代码表（`TCACA_code_<n>_<hash>`，PLAN_CODES + 订阅包 + 国内版免费月包）回退分桶。
- 周期重置时间不在 summary 里，要再查明细 `get-user-resource-paid/free-packages`（必须显式传 PackageCodes，缺省 10001）：付费账号取订阅包的 `CycleEndTime`；免费账号订阅代码为空，取日切片包（CapacityType 4）的周期末——即下月积分回补时间。时间串是 UTC+8（"2026-10-13 00:39:27"），必须显式 `+08:00` 解析。
- 个人账号 summary 无包时按企业账号兜底 `get-enterprise-user-usage`（个人账号调它固定 10001，属预期分支静默忽略）。
- 容量字段是字符串数字（"438.88"）偶发数字，统一宽松解析。

### 实证事实（2026-11-28 实测用户真实账号）

- 国内版免费账号：`CreditGroups` 四组齐全，套餐基础 500/500（月度，日切片包 CycleEndTime=月末 23:59 UTC+8 即重置点）、奖励/加购合约 1 万分，与 WorkBuddy 官方用量面板口径一致。
- 国际版免费账号：四类积分组全 0、无任何积分包，`TotalCredits: "0"`——但 `hy4flash-free` 定价 `x0.00` 不耗积分照常可用。此形态渲染为 plan 标签 + 一行说明文字（`sourceLabel`），否则空卡片无信息量。零成本模型检测读本地 `models-store.json` 缓存（cost 全 0 即 x0.00 定价的映射），不为展示多发请求。

### 明确不做（本次边界）

- **每日签到自动领取**（`/v2/billing/meter/daily-checkin`）：写操作且属"代用户领奖励"语义，要做应单独立项并加用户开关。
- **免费模型 token 频率窗口估算**（约 1e8-2e8 tokens/24h/账号）：依赖 magpie 本地用量账本（usage.jsonl），MultiChat 无此数据，429 拒绝信息本身已含重置时间。
- 临期积分量（runsOut）、续期后重试一次（401 时）：额度是只读探测，pi auth 层的日常滚动续期已覆盖绝大多数情况；refresh token 单次使用，额度链路绝不主动消耗。