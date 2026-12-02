# MultiDeck 插件系统设计：预置办公插件、一键授权与设置页改造

> Created: 2026-12-02 14:12 (Asia/Shanghai, UTC+08:00)

本文设计 MultiDeck 的插件系统：把面向办公场景的预置能力（飞书、钉钉、Notion、邮件、网盘、搜索等）做成"一键开启、授权即用"的插件，并把设置页"Skill和MCP"分区改造为"Skill和插件"。核心结论：**插件不是新的运行时，而是现有 MCP 与 Skill 基建之上的预置打包单元**——一个插件 = MCP server 配置模板 + 配套 skill + 鉴权方式描述 + 展示元数据。MCP 第一阶段（连接管理、权限分层审批、进程生命周期、设置 UI）已全部落地并通过验收，本文描述的工程是在这个地基上做产品化封装，不引入新的连接层。

---

## 一、背景与生态调研结论

### 1.1 协议格局（2026 年 12 月现状）

- **连接层已统一为 MCP**：所有主流 agent 都支持 MCP 接入。pi 内核 1.6.0 内置 `createMcpExtension` 已在本项目第一阶段完成接线，支持 stdio 与 streamable HTTP 两种传输。
- **打包层标准刚起步**：Agent Plugins 1.0（`.codex-plugin/plugin.json`）于 2026 年 8 月由 OpenAI、微软、Google、GitHub 等联合发布，但官方目录中办公类插件基本空白，现阶段没有可消费的办公插件生态。
- **ChatGPT/Codex 的"插件"不可移植**：Gmail、Figma 等连接器由 OpenAI 托管、绑定 OpenAI 账号体系，无法用于自有 Agent。
- **当下真实可用的生态是厂商官方 MCP server**：主流办公产品（飞书、钉钉、Notion、Dropbox、Atlassian 等）已提供官方托管或官方发行的 MCP server，鉴权成熟，这才是预置插件的真实来源。

### 1.2 明确不做的接入

- **Google 系（Gmail/Drive/Docs）**：Google 官方未发布第一方 Workspace MCP server，只能依赖社区实现；且 Gmail/Drive 的 OAuth scope 属敏感/受限范围，以产品名义发布 OAuth client 需走 Google 应用验证（周期数周，受限 scope 可能触发付费安全评估）。成本与收益不匹配，本期不做。邮件与网盘场景改由通用协议（IMAP/SMTP、WebDAV）覆盖。
- **企业微信**：官方文档类 MCP 生态缺失，社区实现以群机器人 webhook 通道为主，无法支撑"读写文档/审批"的预期。本期不做，不为它定制开发。

### 1.3 底座现状（全部已验收，见 `agent-mcp-integration-design.md`）

插件系统直接复用的既有能力：MCP 连接管理与工具暴露分档（`McpConfigService` + `mcpKernelBridge`）、`mcp:list-servers` / `mcp:upsert-server` / `mcp:remove-server` / `mcp:set-server-enabled` / `mcp:set-server-trusted` / `mcp:get-server-log` IPC 族、权限注解分层（readOnly 自动放行 / destructive 恒询问）、按会话 transport 生命周期清理、skill 按名启停（`agent:set-skill-enabled`，electron-store `agent_disabled_skills`）与 skill 目录扫描（`agentDir/skills` 为用户侧默认扫描目录）。

---

## 二、首批插件清单与选型

### 2.1 选型原则

按优先级：**官方托管远程 MCP（免部署、鉴权清晰）> 官方发行的 stdio 包 > 高维护量的社区实现**；不接逆向未公开 API 的社区 server（随时失效，维护成本隐形）。stdio 形态依赖用户系统 Node 环境（打包版 PATH shim 只有 `node` 没有 `npx`），选型时优先可被 `node` 直接启动的包，或明确在 UI 诊断中呈现环境缺失。

### 2.2 首批清单

| 插件 | 覆盖场景 | 形态 | 鉴权方式 | 分期 |
| --- | --- | --- | --- | --- |
| 飞书（云文档/多维表格/妙记/日历/任务，分 5 个 server） | 国内协作 | 官方托管 HTTP `https://mcp.feishu.cn/mcp/<service>/stream` | 个性化 URL（含 token，用户在飞书配置页生成后粘贴） | P0 |
| 钉钉（文档/AI 表格/待办/日历/机器人消息/通讯录/日志） | 国内协作 | 官方托管 HTTP（`mcp-gw.dingtalk.com`）或官方 npm 包 `dingtalk-mcp` | OAuth 2.0 长期授权（含 refresh token）；个人 StreamableHttp 链接为备选但 30 天过期 | P1（依赖 OAuth 编排） |
| Notion | 海外笔记/协作 | 官方托管 HTTP `https://mcp.notion.com/mcp` | 标准 OAuth 2.1 + DCR | P1 |
| 通用邮箱（IMAP/SMTP） | 邮件收发，通吃 QQ 邮箱/163/Gmail/Outlook 等标准邮箱 | stdio（社区 server，选型待验证） | 邮箱授权码（用户在邮箱设置里生成） | P0/P1 视选型验证结果 |
| WebDAV 网盘 | 坚果云/Nextcloud 等文件读写 | stdio（社区 server，选型待验证） | 应用密码 | 同上 |
| 网页搜索（Tavily 或 Exa 二选一预置） | 资料检索/网页阅读，所有场景的基础能力 | 官方托管 HTTP | API key（用户自助申请） | P0 |

补充说明：

- 飞书个性化 URL 的有效期是**动工前必须实测的关键事实**（官方文档表述模糊，用户反馈指向约 30 天过期、需重新生成）。若确实过期，插件卡片必须呈现"授权到期"状态与重新授权引导，这是交互设计的硬输入，见 4.3。
- 钉钉官方宣称 MCP 网关支持 OAuth 2.0 长期授权（refresh token 自动延期），但**与 pi 内核 `signInMcpServer`（RFC 9728/8414 + DCR 实现）的兼容性需要 spike 验证**——钉钉的 OAuth 若非标准动态注册流程（而是预注册 app 凭证），则编排层需要支持"静态 client 凭证 + 授权码流程"的变体。
- IMAP/SMTP 与 WebDAV 没有第一方 MCP server，社区实现质量参差，**动工前的 spike 必须完成选型实测**（维护活跃度、Windows 可用性、`node` 直启兼容性），版本号在 manifest 中钉死。若选型结论不理想，这两个插件降级为"自研轻量 connector"的演进项，不阻塞其余插件上线。
- 企查查等垂直数据源（飞书 MCP 市场内已有）不预置，留作用户自行添加 HTTP server 的案例，验证"手动添加"路径对预置之外的兼容性。

### 2.3 skill 复用策略

不写全家桶式文档。skill 内容三个来源：其一，官方 MCP server 的 tool 描述本身已含用法提示（飞书、钉钉写得较详细），相当于自带微型 skill，裸接即可用；其二，社区公开 skill 合集（Anthropic skills 仓库、awesome-mcp 清单）的写法与工具组合模式可参考；其三，场景化经验（如"多维表格字段格式约定"）没有现成开源成品，按真实使用中的失败案例补写——每个插件的初始 skill 控制在几十行 Markdown，描述最高频的 2-3 个工作流即可。

---

## 三、插件模型与注册表

### 3.1 PluginManifest 类型

注册表为随包静态清单（`src/main/services/plugins/pluginRegistry.ts` 或 manifest JSON），不做运行时远程下发——最小充分复杂度，远程下发是生态成熟后的演进项。单个插件的清单结构：

```text
PluginManifest {
  id: string                 // 如 'feishu-docs'，全局唯一
  name: string               // 展示名，如 '飞书云文档'
  vendor: string             // '飞书' / '钉钉' / 'Notion' / '通用'
  category: 'collaboration' | 'mail' | 'storage' | 'search' | 'notes'
  description: string        // 一句话能力描述
  icon: string               // AppIcon 图标键（官方 logo 重绘，见 4.4）
  mcpServers: McpServerTemplate[]
  skills: string[]           // 模板 skill 目录名（相对 build/plugin-assets/<id>/skills/）
  auth: AuthSpec             // 鉴权方式描述，驱动授权向导形态
  defaultExposure: 'deferred' | 'direct'
  requiresNode?: boolean     // stdio 形态标记，UI 环境检测用
}

McpServerTemplate {
  serverName: string         // 写入 mcp.json 的键，约定 plugin-<id> 或 plugin-<id>-<svc>
  type: 'stdio' | 'http'
  url?: string               // 可含占位符 {{token}}；完整个性化 URL 可由用户粘贴覆盖
  command?: string
  args?: string[]
  env?: Record<string, string>   // 值可含 {{credential}} 占位
}

AuthSpec 为四选一：
  paste-url  —— 飞书式个性化链接，字段：helpUrl / hint / expiresInDays?
  oauth      —— 走内核 signInMcpServer 编排
  api-key    —— 搜索服务、邮箱授权码等，字段：fields[]（key / label / helpUrl?）
  none       —— 预留
```

飞书的拆分决策：飞书官方按云文档/多维表格/妙记/日历/任务分别提供 endpoint。产品形态上**一个"飞书"插件卡片、勾选子能力**（默认全开），每个子能力对应一个 MCP server——避免 5 张卡片轰炸，也保留细粒度控制（用户只想要多维表格时不必连 5 个服务）。manifest 结构上即 `mcpServers` 数组 + 每项 `optional` 标记。

### 3.2 安装、启停与卸载语义

安装（`plugin:install`）：

1. 按 manifest 模板将 MCP server 配置写入 `agentDir/mcp.json`（经现有 `McpConfigService` upsert 路径，exposure 强制显式等既有约束自动继承）；
2. 将 skill 模板从 `build/plugin-assets/<id>/skills/` 复制到 `agentDir/skills/plugin-<id>/`——**模板源不能放在 `build/skills/` 内部**，因为该目录整目录是侧边 Agent 的扫描根，放里面会导致未安装的插件 skill 也被扫描到（与 `multideck-cli` 隔离同理）；安装后落入 `agentDir/skills` 则自然进入扫描范围；
3. electron-store 记录 `agent_plugins`：`{ [pluginId]: { installedAt, version, enabledServers, authCompletedAt?, copiedSkillHashes } }`。

授权（与安装分离的两个状态）：`paste-url` / `api-key` 类在向导中填写后写入 mcp.json 对应字段（url 或 env），标记 `authCompletedAt`；`oauth` 类走 3.3 编排，内核 token 落盘 `mcp-auth.json` 后视为完成。

启停：插件级开关 = 对其名下全部 server 调 `mcp:set-server-enabled` + 对其 skill 调 `agent:set-skill-enabled` 的批量封装。不做"插件安装但 skill 独立启停"的细粒度联动——skill 在 Skill tab 里仍可单独开关，两边状态自然独立，UI 不做交叉一致性承诺（文档化即可）。

卸载（`plugin:uninstall`）：删除名下 MCP server 配置 + 删除 `agentDir/skills/plugin-<id>/` 目录 + 清除 `agent_plugins` 记录。卸载前提示"将移除该插件的服务器连接与技能包"，不触碰用户在其他目录的同名 skill。

skill 版本更新：随包模板升级时（`version` 比对），若文件 hash 与复制时一致（用户未改动）则静默覆盖；不一致则保留用户改动并在插件卡片提示"技能包有更新"，提供手动更新入口。P0 可先只做版本记录与提示，覆盖逻辑 P1 补齐。

### 3.3 鉴权编排：三种形态

**粘贴凭证型（paste-url / api-key）**：授权向导为内联表单——字段说明 + 跳转官方配置页的链接（`shell.openExternal`）+ 输入框 + "测试连接"按钮。测试连接用轻量探针验证 server 可达、tools/list 成功。飞书的个性化 URL 若实测有过期，`expiresInDays` 驱动卡片呈现"授权预计到期时间"，到期前 3 天状态点变黄。

**OAuth 型**：合并实现 `agent-mcp-integration-design.md` 第三阶段——深导入内核 `signInMcpServer` / `createMcpAuthProvider`（走既有 `mcpKernelBridge` 单点桥接），宿主实现登录编排 UI：进度提示、取消、浏览器打开授权页（`openUrl` 已预接线 `shell.openExternal`）、"浏览器不可达时粘贴重定向 URL"回退输入框。loopback 回调服务器由内核持有。同期接线 `credentials` 注入点修正 token 存储路径到 agentDir 内，`mcp-auth.json` 明文风险写入用户文档。钉钉若实测非标准 DCR（见 2.2），在编排层增加静态 client 凭证变体，不改动内核。

**测试连接的实现**：不新建会话做验证（开销大且有副作用）。用 `mcpKernelBridge` 深导入的 `createDefaultTransport` 起一个临时连接做 `initialize` + `tools/list`，成功即关闭。这是纯主进程探针，不进会话生命周期管理，验证后 transport 立即 close，需确认 close 幂等（spike 验证点）。

### 3.4 与 MCP 服务器列表的双视图关系

插件卡片是"友好层"，下方"已配置的 MCP 服务器"列表是"原始层"：插件安装的 server 在原始列表中照常出现（名称即 `plugin-<id>`），用户可进入高级编辑（调 exposure、toolExposure）。约束：**原始层对 `plugin-` 前缀 server 不显示删除按钮**（删除必须走插件卸载，否则 skill 残留），其余编辑能力保留。反向不联动：手动添加的 server 不出现在插件区。

### 3.5 IPC 契约

新增 `plugin:*` 通道族，返回结构统一 `{ success, data?, error? }`：

- `plugin:list` → 全部 manifest + 每个插件的安装/授权/启停/连接聚合状态；
- `plugin:install` `{ id, enabledServers? }`；
- `plugin:uninstall` `{ id }`；
- `plugin:set-enabled` `{ id, enabled }`；
- `plugin:set-credential` `{ id, serverName?, values }`——写入 url/env 占位符；
- `plugin:test-connection` `{ serverName }` → `{ ok, toolCount?, error? }`；
- `plugin:start-oauth` `{ id, serverName }` / `plugin:cancel-oauth` / `plugin:submit-oauth-redirect` `{ url }`——OAuth 编排三件套，进度经事件推送（复用 agent 事件泵或新增 `plugin:oauth-event`）。

同步更新 `src/main/ipcHandlers.ts`、`src/preload/index.ts`、`src/preload/index.d.ts` 与渲染层调用点。

### 3.6 安全与权限继承

- 插件安装的 server 默认**不信任**（沿用"非只读逐次询问"），用户可在原始层标记信任；预设插件不改写权限语义。
- 凭证存储沿用既有决策：mcp.json 本机明文（设计文档已定型，编辑表单需要明文回显），风险等级与用户直接编辑配置文件相同；引导文案建议邮箱授权码/应用密码而非主密码。
- 社区 stdio 包钉死版本号，升级跟随插件版本发布，不做自动最新版——供应链风险控制。
- 项目级 `.pi/mcp.json` 永久不启用的既有决策不受影响，插件只写 agentDir 级配置。

### 3.7 进程放大核算

托管 HTTP 类插件（飞书/钉钉/Notion/搜索）无本地子进程，不计入 N×M 放大。stdio 类（邮箱/网盘）按会话 spawn，计入既有放大模型；量级小（每类至多 1-2 台），在既有验收框架内回归即可，无需新增机制。

---

## 四、设置页改造

### 4.1 结构变更

`SettingsPage.tsx` 中分区 `{ id: 'agent', label: 'Skill和MCP' }`（`src/renderer/src/pages/SettingsPage.tsx:45`）改名为 **"Skill和插件"**，图标沿用 `blocks`。`SkillMcpSettingsPageSection` 内部改为两个 tab：**"Skill"** 与 **"插件"**，默认落"插件"（用户进这个分区的主要动机将随插件上线转移；若实测不符合可调整）。tab 切换为页内分段控件，两页内容常驻 DOM 不丢编辑状态（与设置页现有分页同模式）。

- **Skill tab**：现有 `AgentSkillsSettings` 原样迁入，无功能变更；
- **插件 tab**：自上而下两个分区——"推荐插件"卡片区 + "MCP 服务器"区（现有 `AgentMcpSettings` 原样迁入，含 SectionHeader action 槽的添加按钮）。

### 4.2 插件卡片

卡片元素：官方 logo 图标、名称、一句话描述、状态点（未安装/待授权/已启用/授权到期/连接异常）、操作区。操作区按状态机切换：

- 未安装 → 「开启」按钮；
- 已安装未授权 → 「授权」主按钮 + 「停用」「卸载」次级；
- 已启用 → 「停用」+「卸载」；已停用 → 「启用」+「卸载」。

不在卡片上堆解释性文字（界面文案规范）：鉴权引导放在点击「授权」后的向导内，卡片本身只有状态与动作。飞书这类多 server 插件在卡片内提供子能力勾选（小字标签 + checkbox，默认全选），不展开技术细节。

### 4.3 授权向导

页内展开面板（非弹窗，符合设置页"无二级弹窗"既有模式）。三种形态按 `AuthSpec.kind` 渲染：

- `paste-url`：说明链接（「去飞书生成接入链接」）+ 输入框 + 「测试连接并保存」；
- `api-key`：逐字段输入（邮箱插件为"邮箱地址 / IMAP 授权码 / SMTP 授权码或同上"等）+ 各字段帮助链接 + 测试保存；
- `oauth`：「打开浏览器授权」按钮 + 进度状态 + 「浏览器没反应？粘贴回调链接」回退输入框 + 取消。

测试失败在面板内呈现错误首行（复用 notify 桥接归并逻辑），不阻断保存——用户可能先保存后排查。

### 4.4 图标

插件 logo 必须用**官方品牌 SVG 路径重绘**进 AppIcon 体系（24 viewBox、与 Lucide 一致的 stroke 宽度），禁止凭记忆手绘或热链远程 logo。飞书、钉钉、Notion 官方品牌资产需先查证获取官方 SVG；通用邮箱/网盘/搜索无品牌问题，用 Lucide 语义图标（mail / hard-drive / search）。

---

## 五、资源与打包

- skill 模板源放 `build/plugin-assets/<plugin-id>/skills/`，electron-builder `extraResources` 增加该目录映射到 `resources/plugin-assets/`（与 `build/skills → resources/skill` 同模式）；dev 环境直接读仓库路径。解析逻辑参照 `bundledSkills.ts` 增加 `getPluginAssetsRoot()`。
- 图标 SVG 进 `AppIcon.tsx` 图标库，无额外资源文件。
- manifest 静态编译进主进程代码，不做热更新。

---

## 六、实施分期

### P0：设置页改造 + 注册表 + 粘贴鉴权类插件（预计 1 周）

1. 动工前 spike（半天到一天）：飞书个性化 URL 有效期实测；IMAP/SMTP 与 WebDAV 社区 server 选型实测（维护度、Windows、`node` 直启）；`createDefaultTransport` 测试连接探针与 close 幂等验证；
2. 设置页结构改造（分区改名 + 双 tab + AgentMcpSettings 迁移）；
3. `pluginRegistry` + `PluginService`（安装/卸载/启停/凭证写入/状态聚合）+ IPC + preload；
4. 飞书（单卡片多 server）、搜索（Tavily/Exa）、邮箱/网盘（视 spike 结论）三个粘贴类插件上线；
5. 各插件薄 skill 首版（每个聚焦 2-3 个高频工作流）。

### P1：OAuth 编排 + OAuth 类插件（预计 1 周，含原第三阶段）

1. OAuth 宿主自编排（合并 `agent-mcp-integration-design.md` 第三阶段全部内容：深导入 signInMcpServer、编排 UI、loopback、粘贴回退、credentials 路径修正）；
2. 钉钉（先 spike 其 OAuth 与内核兼容性）、Notion 上线；
3. skill 版本更新覆盖逻辑补齐。

### P2：迭代

按真实使用反馈补 skill 内容；按厂商审批进度评估追加（微软系 Graph MCP、企查查类垂直源）；评估插件包按 Agent Plugins 1.0 格式对外输出的反向价值。

---

## 七、验收标准

开发完成后必须用独立 worker 全面审核（对照本文档逐项核验功能实现与 UI 一致性），发现问题返修后复核，与既有大型功能流程一致。

### P0 验收

1. 设置页分区名称、双 tab 结构、MCP 服务器设置完整迁入"插件"tab 且原有管理功能（添加/编辑/启停/信任/日志）零回归；
2. 飞书插件全流程：未安装 → 一键开启 → 粘贴个性化 URL → 测试连接成功 → 新会话中模型经 deferred 档位调用飞书工具完成真实任务（如读取一篇云文档）；子能力勾选只装部分 server 时行为正确；
3. 搜索插件 API key 流程同上；邮箱/网盘视 spike 结论验收或记录降级决策；
4. 状态机全路径：安装/授权/停用/启用/卸载后，mcp.json、skill 目录、`agent_plugins` 记录、Skill tab 列表四处状态一致；卸载后 skill 不再被扫描；
5. 插件 server 在原始层无删除按钮；手动添加的非插件 server 不出现在插件区；
6. 权限回归：插件工具只读自动放行/写操作逐次询问/destructive 恒询问，与第一阶段矩阵一致；fork/resume/worker 会话中插件工具行为与普通 server 一致；
7. skill 生效验证：安装插件后新会话的 skill 列表出现对应条目，模型在飞书场景任务中实际引用其工作流指导；
8. 打包验证：`pnpm run build` + nsis 安装包环境下 plugin-assets 资源可达、复制与扫描正常；便携模式数据随包迁移；
9. `pnpm run lint`、两侧定向 tsc、`pnpm run build` 全绿。

### P1 验收

1. 钉钉/Notion OAuth 全流程：浏览器授权 → 回调 → token 落盘 agentDir 内 → 调用成功 → token 过期自动刷新；粘贴重定向 URL 回退路径实测；
2. `mcp-auth.json` 不出现在 `%USERPROFILE%\.pi`；明文风险已写入用户文档；
3. OAuth 取消与失败路径不残留悬挂状态。

---

## 八、风险与约束

- **飞书 URL 过期**：若实测确认约 30 天过期，用户需定期重新粘贴，这是平台限制而非实现缺陷——UI 到期提醒是关键缓解，长期跟踪飞书是否开放标准 OAuth。
- **钉钉 OAuth 兼容性**：非标准 DCR 时需编排层支持静态 client 凭证变体，若完全不兼容则降级为个性化 URL 粘贴（接受 30 天过期语义）。
- **社区 stdio 包质量**：邮箱/网盘两个插件完全依赖选型 spike 结论；备选是自研轻量 connector（工作量 2-3 天/个），不在本期承诺。
- **深导入脆弱性**：OAuth 编排加深对 `mcpKernelBridge` 的依赖，pi 升级检查单增加 `signInMcpServer`/`createMcpAuthProvider` 签名漂移项。
- **不做的事**：不做远程插件市场与运行时下发；不做插件沙箱隔离（MCP server 信任模型沿用既有决策）；不做 skill 热更新；不支持 legacy SSE；不恢复任何 Google/企微接入直到外部条件变化。

## 九、推进顺序

1. spike（飞书 URL 有效期 + stdio 选型 + 连接探针 + 钉钉 OAuth 兼容性可提前并行）；
2. 设置页改造（纯 UI，先行落地）；
3. PluginService + IPC + 卡片与向导 UI；
4. 粘贴类插件接入与 skill 首版；
5. P0 验收（独立 worker 审查 + dev/打包实测）；
6. OAuth 编排 → 钉钉/Notion → P1 验收。

每阶段结束更新本文档验收状态；全部落地后归档至 `docs/archive/`。
