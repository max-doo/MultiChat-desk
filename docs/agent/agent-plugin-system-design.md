# MultiDeck 插件系统设计：预置办公插件、一键授权与设置页改造

> Created: 2026-12-02 14:12 (Asia/Shanghai, UTC+08:00)；2026-12-02 17:49 经独立 worker 评审后修订——修正飞书/钉钉 endpoint 事实、build/skills 扫描根论证、测试连接探针成本评估与第一阶段验收前提表述，补齐八处状态一致性设计缺口；同日复核后补五处细节（子能力勾选改控 enabled 标志、IPC 命名去撞车、归属判定机制写明、验收记录引用修正）

> Updated: 2026-12-16 12:26 (Asia/Shanghai, UTC+08:00)；补充飞书正式发布的 ISV/商店应用准入、流程与费用，并按“个人开发者、无企业主体”的现实约束调整首期路线：公开商店发布不作为当前个人开发者的可承诺路径，改为自建应用验证 + 官方 CLI 集成并行评估。

本文设计 MultiDeck 的插件系统：把面向办公场景的预置能力（飞书、钉钉、Notion、邮件、网盘、搜索等）做成"一键开启、授权即用"的插件，并把设置页"Skill和MCP"分区改造为"Skill和插件"。核心结论：**插件不是新的运行时，而是现有 MCP 与 Skill 基建之上的预置打包单元**——一个插件 = MCP server 配置模板 + 配套 skill + 鉴权方式描述 + 展示元数据。MCP 接入第一阶段的大部分能力已落地（连接管理、权限分层、进程生命周期、设置 UI），但 resume 路径与 worker 专项验收仍是遗留边界（见 1.3），本文 P0 将其列为前置补齐项。

---

## 一、背景与生态调研结论

### 1.1 协议格局（2026 年 12 月现状）

- **连接层已统一为 MCP**：所有主流 agent 都支持 MCP 接入。pi 内核 1.6.0 内置 `createMcpExtension` 已在本项目完成接线，支持 stdio 与 streamable HTTP 两种传输。
- **打包层标准刚起步**：Agent Plugins 1.0 开放标准于 2026 年 8 月由多家厂商联合发布（署名方与目录格式细节以官方文档为准），但官方目录中办公类插件基本空白，现阶段没有可消费的办公插件生态。
- **ChatGPT/Codex 的"插件"不可移植**：Gmail、Figma 等连接器由 OpenAI 托管、绑定 OpenAI 账号体系，无法用于自有 Agent。
- **当下真实可用的生态是厂商官方 MCP server**：飞书、钉钉、Notion、Dropbox 等已提供官方托管或官方发行的 MCP server，鉴权成熟，这才是预置插件的真实来源。

### 1.2 明确不做的接入

- **Google 系（Gmail/Drive/Docs）**：Google 官方未发布第一方 Workspace MCP server，只能依赖社区实现；且 Gmail/Drive 的 OAuth scope 属敏感/受限范围，以产品名义发布 OAuth client 需走 Google 应用验证（周期数周，受限 scope 可能触发付费安全评估）。成本与收益不匹配，本期不做。邮件与网盘场景改由通用协议（IMAP/SMTP、WebDAV）覆盖。
- **企业微信**：官方文档类 MCP 生态缺失，社区实现以群机器人 webhook 通道为主，无法支撑"读写文档/审批"的预期。本期不做，不为它定制开发。

### 1.3 底座现状与前置补齐项

插件系统直接复用的既有能力（验收状态以 `agent-mcp-integration-design.md` 第五章验收标准下的验收记录为准）：MCP 连接管理与工具暴露分档（`McpConfigService` + `mcpKernelBridge`）、`mcp:list-servers` / `mcp:upsert-server` / `mcp:remove-server` / `mcp:set-server-enabled` / `mcp:set-server-trusted` / `mcp:get-server-log` IPC 族、权限注解分层、按会话 transport 生命周期清理、skill 按名启停（`agent:set-skill-enabled`，electron-store `agent_disabled_skills`）与 skill 目录扫描（`agentDir/skills` 为用户侧默认扫描目录之一）。

**如实限定**：第一阶段验收存在遗留边界——resume 路径 MCP 挂载一致性未实测、worker MCP 专项（白名单交互/审批归因/释放回收）未逐项跑通、退出场景未做端到端破坏式实测。stdio 类插件（邮箱/网盘）恰恰放大 worker 短命会话的进程面，**这三项列入 P0 的前置补齐验收**，不视为已完成地基。

---

## 二、首批插件清单与选型

### 2.1 选型原则

按优先级：**官方托管远程 MCP（免部署、鉴权清晰）> 官方发行的 stdio 包 > 高维护量的社区实现**；不接逆向未公开 API 的社区 server（随时失效，维护成本隐形）。stdio 形态依赖用户系统 Node 环境（打包版 PATH shim 只有 `node` 没有 `npx`），选型时优先可被 `node` 直接启动的包，或明确在 UI 诊断中呈现环境缺失。

### 2.2 已查证的厂商事实（2026-12-02 web 核验）

**飞书**：个人远程 MCP 已确认的公开服务是**云文档**（官方帮助中心），用户在 `larkfeed.feishu.cn/mcp` 登录后生成**个性化接入链接**，URL 形态为 `https://mcp.feishu.cn/mcp/<token>`（个人）/ `https://mcp.feishu.cn/tenant/<tenant>/mcp/<token>`（企业）。多维表格/妙记/日历/任务的独立 MCP endpoint 公开证据不足——但它们很可能作为工具被云文档 MCP 覆盖或以其他形态提供，**必须在 spike 中实测生成真实链接后枚举可用服务**。URL 有效期官方文档表述模糊，用户反馈指向需要重新生成，同样列入 spike。

**飞书接入路径修正（2026-12-16 核验）**：后续对话已推翻“逐服务粘贴个性化 URL”作为面向普通用户的正式主路径——飞书个人 MCP Token 链路被官方标注为“不推荐”且逐步下线，新链接有效期据查只有 7 天。正式面向不同企业的用户时，应采用飞书商店应用 + 浏览器 OAuth。飞书官方将应用按上架方式分为两类：**企业自建应用**只能在同一企业内发布和使用，**商店应用**由第三方服务商开发、可供不同企业安装；当前开发者是个人且无企业主体，因此不能直接完成商店应用发布所需的 ISV 资质申请。

### 2.2.1 飞书正式发布准入、流程与费用（2026-12-16 官方核验）

**准入条件**：官方 ISV 入驻标准要求申请主体是企业，而不是个人。主要条件包括：企业成立 1 年以上、信息真实有效且无违规记录；具备双端应用开发能力；产品主要服务 B 端用户且已成熟商业化 6 个月以上、服务客户超过 50 家；不少于 3 人团队负责飞书业务对接；完成飞书企业租户认证。申请材料包括营业执照、统一社会信用代码、法人联系方式与身份证、企业客服电话、企业介绍、盖公章的授权证明等，并明确“仅作为企业管理员的正式员工可以为企业申请 ISV 资质”。因此个人开发者无法以个人身份直接满足这些要求。

**发布流程**：先注册/认证飞书企业租户，由企业管理员提交 ISV 资质申请（官方标称 3 个工作日反馈）；取得 ISV 资质后才能创建商店应用；随后提交 PRD 进行方案审核；完成应用配置、权限申请、计费方案（如为付费应用）和测试；进行至少一次灰度发布（首次商店发布只支持灰度，每个应用最多添加 200 个灰度企业）；再申请全量或非公开上架，依次经过资料预检、产品验收、安全验收、合规验收和财务审核；最终与平台约定发布时间。全量/非公开上架的审核时长多为“排期制”，官方没有给出固定总周期，产品验收通过后标称 3 个工作日内返回结果。

**费用**：公开上架的付费应用需要缴纳保证金 **2 万元/应用**；免费应用的付费方案文档可跳过，但 ISV 入驻仍要求企业主体。若接入飞书计费系统，还需填写开户资料并具备支付宝企业账号等收款条件；飞书只提供应用中心计费通道，退款由服务商自行处理。文档未给出 ISV 入驻申请费或商店应用审核费，不能据此推断具体金额；保证金是否可退及退款条件需要签约前向飞书商务确认。

**上架约束**：应用必须面向企业用户、具备完整体验且与飞书有实际集成；登录必须通过飞书 SSO/OAuth，不允许在应用内要求用户输入飞书用户名、密码或使用其他账号体系登录；需要提供用户协议和隐私条款，并遵守数据最小化与授权范围约束。这些要求都指向“正式飞书插件需要一个可审核、可承担数据安全责任的主体”。

### 2.2.2 个人开发者、无企业主体的首期路线

当前不能承诺“正式商店应用 + 一键 OAuth”作为首期交付，因为飞书商店应用需要企业 ISV 资质。首期按两层推进：

1. **自建应用验证层**：注册一个飞书租户，在开发者后台创建企业自建应用，配置 OAuth 重定向 URL 与最小权限集，由该租户管理员审核发布。该应用只能在同一企业内使用，用于跑通授权、凭证存储、工具调用、权限分层和 skill 工作流，不作为公开分发方案。
2. **官方 CLI 集成层**：飞书官方 CLI `@larksuite/cli` 明确把“个人开发者在终端里直接使用或搭配自己的 AI Agent”列为推荐路径，提供 `npx @larksuite/cli@latest install`、`lark-cli config init --new`、`lark-cli auth login --recommend` 的浏览器授权与一键创建应用流程，凭证存 OS 密钥链，并自带 26 个 Agent Skill。首期应评估把它作为个人用户过渡方案：由插件向导封装安装、配置和授权步骤，降低用户理解成本；但它仍可能让用户看到“创建应用”等概念，且属于依赖外部 CLI 的生成式能力，需要单独做供应链与安全验收，不能冒充已完成的飞书商店插件。

正式公开分发只有在具备企业主体并满足 ISV 条件后才启动；在此之前，设计中的“飞书正式插件”状态标注为“阻塞：缺少企业主体/ISV 资质”，不得在企业外部宣称可用。

**钉钉**：官方 MCP 网关 `mcp-gw.dingtalk.com` 覆盖文档/AI 表格/待办/日历/机器人消息/通讯录/日志等，**每个服务生成独立的 MCP URL**，分 StreamableHttp 与 SSE 两种形态（本项目只接 StreamableHttp，legacy SSE 沿用既有不支持的决策）。每条 URL 提供两种鉴权：OAuth 2.0 长期授权（refresh token 自动延期）与个人链接（**30 天有效期**）。`dingtalk-mcp` npm 包（stdio 形态）存在性列入 spike 核验。

**Notion**：官方托管 MCP `https://mcp.notion.com/mcp`，OAuth + DCR 的细节列入 spike 核验。

### 2.3 首批清单

| 插件 | 覆盖场景 | 形态 | 鉴权方式 | 分期 |
| --- | --- | --- | --- | --- |
| 飞书 | 国内协作（云文档为已确认能力，其余视 spike 枚举结果） | 企业自建应用 OAuth 或官方 CLI；公开商店应用需企业 ISV 资质 | 自建应用浏览器 OAuth；个人过渡路线为 CLI 浏览器授权 | P0 验证 / 正式发布阻塞 |
| 钉钉 | 国内协作（文档/表格/待办/日历/消息等） | 官方托管 HTTP，每服务一条独立 URL | OAuth 2.0 长期授权为首选；个人链接（30 天过期）为备选 | P1（依赖 OAuth 编排） |
| Notion | 海外笔记/协作 | 官方托管 HTTP `https://mcp.notion.com/mcp` | 标准 OAuth 2.1 | P1 |
| 通用邮箱（IMAP/SMTP） | 邮件收发，通吃 QQ 邮箱/163/Gmail/Outlook 等标准邮箱 | stdio（社区 server，选型待验证） | 邮箱授权码（用户在邮箱设置里生成） | P0/P1 视选型验证结果 |
| WebDAV 网盘 | 坚果云/Nextcloud 等文件读写 | stdio（社区 server，选型待验证） | 应用密码 | 同上 |
| 网页搜索（Tavily 或 Exa 二选一预置） | 资料检索/网页阅读，所有场景的基础能力 | 官方托管 HTTP | API key（用户自助申请） | P0 |

补充说明：

- **飞书与钉钉的授权形态不再相同**：钉钉仍按每服务一条独立 URL 处理；飞书个人 URL 链路已不作为正式主路径，飞书应改按 OAuth 应用或官方 CLI 编排设计（见 3.3、4.3、2.2.1）。
- 钉钉 OAuth 与 pi 内核 `signInMcpServer`（RFC 9728/8414 + DCR 实现）的兼容性需要 spike 验证——若非标准动态注册流程（而是预注册 app 凭证），编排层需支持"静态 client 凭证 + 授权码流程"变体；完全不兼容则降级为个人链接粘贴（接受 30 天过期语义）。
- IMAP/SMTP 与 WebDAV 没有第一方 MCP server，社区实现质量参差，**动工前 spike 必须完成选型实测**（维护活跃度、Windows 可用性、`node` 直启兼容性），版本号在 manifest 中钉死。若选型结论不理想，这两个插件降级为"自研轻量 connector"的演进项，不阻塞其余插件上线。
- 企查查等垂直数据源不预置，留作用户自行添加 HTTP server 的案例，验证"手动添加"路径对预置之外的兼容性。

### 2.4 skill 复用策略

不写全家桶式文档。skill 内容三个来源：其一，官方 MCP server 的 tool 描述本身已含用法提示，相当于自带微型 skill，裸接即可用；其二，社区公开 skill 合集（Anthropic skills 仓库、awesome-mcp 清单）的写法与工具组合模式可参考；其三，场景化经验没有现成开源成品，按真实使用中的失败案例补写——每个插件的初始 skill 控制在几十行 Markdown，描述最高频的 2-3 个工作流即可。

---

## 三、插件模型与注册表

### 3.1 PluginManifest 类型

注册表为随包静态清单（`src/main/services/plugins/pluginRegistry.ts`），不做运行时远程下发——最小充分复杂度。单个插件的清单结构：

```text
PluginManifest {
  id: string                 // 如 'feishu'，全局唯一
  name: string               // 展示名，如 '飞书'
  vendor: string             // '飞书' / '钉钉' / 'Notion' / '通用'
  category: 'collaboration' | 'mail' | 'storage' | 'search' | 'notes'
  description: string        // 一句话能力描述
  icon: string               // AppIcon 图标键（官方 logo 重绘，见 4.4）
  mcpServers: McpServerTemplate[]
  skills: string[]           // 模板 skill 目录名（相对 build/skills/plugin-assets/<id>/skills/）
  auth: AuthSpec             // 鉴权方式描述，驱动授权向导形态
  requiresNode?: boolean     // stdio 形态标记，UI 环境检测用
  version: number            // 模板版本，单调递增
}

McpServerTemplate {
  serverName: string         // 写入 mcp.json 的键，约定 plugin-<id>-<svc>，多服务插件每服务一项
  label: string              // 服务子能力名，如 '云文档' / '多维表格'
  type: 'stdio' | 'http'
  url?: string               // stdio 之外的固定 endpoint；paste-url 形态下为空，由用户粘贴填入
  command?: string
  args?: string[]
  env?: Record<string, string>   // 值可含 {{credential}} 占位
  exposure: 'deferred' | 'direct'  // 每 server 独立默认值，通常 deferred
}

AuthSpec 为四选一：
  paste-url  —— 逐服务粘贴个性化链接（适用于钉钉个人 URL 等非飞书服务），字段：helpUrl / hint / expiresInDays?
  oauth      —— 走内核 signInMcpServer 编排
  api-key    —— 搜索服务、邮箱授权码等，字段：fields[]（key / label / helpUrl?）
  none       —— 预留
```

多 server 插件的产品形态：**一张插件卡片 + 子能力勾选**（默认全开），每个子能力对应一个 MCP server。安装时按勾选写入对应 server；**安装后子能力勾选控制的是 server 的 `enabled` 标志而非存在性**——取消勾选即禁用（`enabled: false`），配置与已粘贴的凭证完整保留，重新勾选即恢复。这一语义决策的取舍：个性化 URL 是用户手动粘贴的劳动成果，"取消勾选就连凭证一起销毁"是不可接受的损毁式交互；代价是已禁用子能力的配置条目留存在 mcp.json 中（原始层可见、可管理，语义自洽）。只有卸载插件才整体删除配置。勾选状态的事实源是 mcp.json 中的 `enabled` 字段，不维护独立副本。

### 3.2 安装、启停与卸载语义

安装（`plugin:install`）：

1. **冲突检查先行**：若任一目标 serverName 已存在于 mcp.json 且不属于本插件（见 3.4 归属判定），安装直接报错并提示冲突名称，不做静默覆盖——用户手工配置的 server 是不可覆盖资产；skill 目标目录 `agentDir/skills/plugin-<id>/` 已存在时同理报错；
2. 按 manifest 模板将勾选的 MCP server 配置写入 `agentDir/mcp.json`（经现有 `McpConfigService` upsert 路径，exposure 强制显式等既有约束自动继承）；
3. 将 skill 模板从 `build/skills/plugin-assets/<id>/skills/` 复制到 `agentDir/skills/plugin-<id>/`。模板源放 `build/skills/plugin-assets/`（与 `multideck-cli` 同级）——扫描根是 `build/skills/internal/` 子目录而非 `build/skills/` 本身（`bundledSkills.ts` 注释与实现明确），该位置天然在扫描根之外，且被 electron-builder 现有的 `build/skills → resources/skill` 整目录映射自动覆盖，**无需新增 extraResources 配置**；安装复制进 `agentDir/skills` 后自然进入扫描范围；
4. electron-store 记录 `agent_plugins`：`{ [pluginId]: { installedAt, version } }`——只记录归属与模板版本，**不冗余记录可从 mcp.json 推导的状态**（授权与否、启用与否、子能力勾选，全部以 mcp.json 为唯一事实源实时推导，消除双写不一致）。

授权状态推导：`paste-url` 类 = 对应 server 的 url 字段非空；`api-key` 类 = env 占位符全部替换；`oauth` 类 = 内核 token 落盘。卡片"待授权/已授权"全部由推导得出，用户在任何入口（向导/原始层/手改配置文件）修改凭证后状态自然正确，无需维护 `authCompletedAt`。

启停：插件级开关 = 对其名下全部 server 批量调 `mcp:set-server-enabled` + 对其 skill 调 `agent:set-skill-enabled`。**部分启用语义**：个别 server enabled 不一致时卡片呈现"部分启用"，操作按钮的语义是"向目标态拉齐"（点「启用」全部启用，点「停用」全部停用）；卡片启用态显示以 mcp.json 实时状态为准，用户在原始层单独启停某 server 后卡片如实反映，不做反向纠正。skill 在 Skill tab 里可单独开关，两边状态独立，UI 不做交叉一致性承诺（文档化）。

卸载（`plugin:uninstall`）：删除名下 MCP server 配置 + 删除 `agentDir/skills/plugin-<id>/` 目录 + 清除 `agent_plugins` 记录 + **同步清理 `agent_disabled_skills` 中属于该插件 skill 的条目**（否则重装后 skill 以禁用态复活）。卸载前提示"将移除该插件的服务器连接与技能包"，不触碰用户在其他目录的同名 skill。

版本升级：P0 只记录安装时的模板 `version`。skill 更新提示、hash 比对覆盖、mcpServers 模板迁移全部推迟到出现真实升级案例再设计——初始 skill 仅几十行、模板变更概率低，提前做迁移机制是过度设计；文档化已知限制"插件模板的后续变更不影响已安装实例，如需更新请卸载重装"。

### 3.3 鉴权编排：三种形态与连接验证

**粘贴凭证型（paste-url / api-key）**：授权向导为内联表单，**多 server 插件逐服务一组输入**（每组：子能力名 + 跳转官方配置页的链接 + 输入框），未勾选的子服务不出现。保存后写盘，授权状态按 3.2 推导。

**连接验证**：`plugin:test-connection` 接受**未落盘的内联配置**（完整 server 配置对象而非 serverName），避免向导被迫先写半成品配置（凭证不全的 server 落盘后会参与所有新会话连接、产生噪音 notify）。验证实现的成本必须如实评估：`createDefaultTransport` 返回的是裸 transport（`start/send/onMessage/close` 级），**不含 MCP 客户端协议状态机**——initialize 握手、版本协商、`tools/list` 请求配对需要在 JSON-RPC 层手写，这是项目第一段自研 MCP 客户端代码，与集成文档"不重写连接状态机"的选型立场存在张力。因此分两步走：

- spike 首先检查内核 `dist/extensions/mcp` 内部是否存在可深导入复用的客户端类（连接管理器必然要 initialize + tools/list，只是未必导出）——若存在，探针成本骤降，按探针方案实施；
- 若不存在，P0 降级为**"保存后由新会话连接状态验证"**（状态聚合三层拼合已存在，设置页服务器列表实时可见连接结果），向导只负责写盘与提示"新会话生效后可查看连接状态"，不做内联测试按钮。测试连接探针列为 P1 的可选增强项，stdio 探针的进程收尸（崩溃/超时路径）是其设计的一部分。

**OAuth 型**：合并实现 `agent-mcp-integration-design.md` 第三阶段——深导入内核 `signInMcpServer` / `createMcpAuthProvider`（走既有 `mcpKernelBridge` 单点桥接），宿主实现登录编排 UI：进度提示、取消、浏览器打开授权页（`openUrl` 已预接线 `shell.openExternal`）、"浏览器不可达时粘贴重定向 URL"回退输入框。loopback 回调服务器由内核持有。同期接线 `credentials` 注入点修正 token 存储路径到 agentDir 内，`mcp-auth.json` 明文风险写入用户文档。**两个继承义务不得遗漏**：其一，资源工具（`list_mcp_resources` 等三个）的去留在第三阶段定型并文档化（集成文档第三阶段验收第 3 条）；其二，**先用一台标准 OAuth server（如 Sentry）完成全流程验证再接厂商**——钉钉自认非标 DCR 风险，跳过标准先行会导致调不通时无法区分编排层 bug 与厂商兼容问题。钉钉若实测需静态 client 凭证，在编排层增加变体，不改动内核。

### 3.4 与 MCP 服务器列表的双视图关系

插件卡片是"友好层"，下方"已配置的 MCP 服务器"列表是"原始层"：插件安装的 server 在原始列表中照常出现，用户可进入高级编辑（调 exposure、toolExposure、凭证）。约束与归属判定：

- **server 归属判定的实际机制**：`agent_plugins` 只记录 `{ installedAt, version }`，不含 server 列表；归属判定 = 插件已安装（`agent_plugins` 有记录）**且** serverName 命中该插件 manifest 声明的 `plugin-<id>-<svc>` 模板名集合。原始层删除按钮的隐藏、卸载时的删除范围都按此判定。已知边缘：用户手工创建与模板同名的 server 会被误认为插件子能力（概率极低，后果限于卸载时被一并删除），文档化接受不处理；
- 原始层对归属插件的 server 不显示删除按钮（删除必须走插件卸载，否则 skill 残留），其余编辑能力保留；
- 反向不联动：手动添加的 server 不出现在插件区；
- **对账容错**：用户手工编辑 mcp.json 删除插件 server 是合法操作（配置文件本来就是用户资产），卡片状态全部实时推导，server 缺失时相应子能力呈现"未启用"并可重新勾选安装，不存在需要自愈的腐化状态。

### 3.5 IPC 契约

新增 `plugin:*` 通道族，返回结构统一 `{ success, data?, error? }`：

- `plugin:list` → 全部 manifest + 每个插件的实时推导状态（安装/授权/启停/连接聚合/子能力勾选）；
- `plugin:install` `{ id, servers: string[] }`——servers 为勾选的子能力 serverName 列表；
- `plugin:uninstall` `{ id }`；
- `plugin:set-enabled` `{ id, enabled }`；
- `plugin:set-capability` `{ id, serverName, enabled }`——安装后子能力勾选（切换 server 的 enabled 标志；与 `mcp:set-server-enabled` 语义不同故不复用其名）；
- `plugin:set-credential` `{ id, serverName, values }`——写入 url/env；
- `plugin:test-connection` `{ serverConfig }`——接受完整内联配置对象（视 3.3 spike 结论实现或推迟）；
- `plugin:start-oauth` `{ id, serverName }` / `plugin:cancel-oauth` / `plugin:submit-oauth-redirect` `{ url }`——OAuth 编排三件套，进度经事件推送（复用 agent 事件泵或新增 `plugin:oauth-event`）。

同步更新 `src/main/ipcHandlers.ts`、`src/preload/index.ts`、`src/preload/index.d.ts` 与渲染层调用点。

### 3.6 安全与权限继承

- 插件安装的 server 默认**不信任**（沿用"非只读逐次询问"），用户可在原始层标记信任；预设插件不改写权限语义。
- 凭证存储沿用既有决策：mcp.json 本机明文（集成文档已定型，编辑表单需要明文回显），风险等级与用户直接编辑配置文件相同；引导文案建议邮箱授权码/应用密码而非主密码。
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

卡片元素：官方 logo 图标、名称、一句话描述、状态标签、操作区。状态用**确定性文字标签**承载而非颜色语义——"未安装/待授权/已启用/部分启用/授权已到期/连接异常"直接显示文字（界面文案规范：语义不清的标签不进界面，颜色只作辅助强调不作唯一载体）。操作区按状态机切换：

- 未安装 → 「开启」按钮；
- 已安装未授权 → 「授权」主按钮 + 「停用」「卸载」次级；
- 已启用/部分启用 → 「停用」+「卸载」；已停用 → 「启用」+「卸载」。

不在卡片上堆解释性文字：鉴权引导放在点击「授权」后的向导内，卡片本身只有状态与动作。多 server 插件在卡片展开面板中提供子能力勾选（每项：子能力名 + checkbox + 该服务的连接状态），勾选即时切换该 server 的 enabled 标志，安装前后同一入口。

### 4.3 授权向导

页内展开面板（非弹窗，符合设置页"无二级弹窗"既有模式）。三种形态按 `AuthSpec.kind` 渲染：

- `paste-url`：**逐服务一组**「去生成接入链接」+ 输入框（适用于钉钉个人 URL 等非飞书服务；飞书不再采用此形态）；底部「保存」；若测试连接探针落地（3.3）则每组附带「测试」，否则保存后提示"新会话生效后可在下方服务器列表查看连接状态"；
- `api-key`：逐字段输入（邮箱插件为"邮箱地址 / IMAP 授权码 / SMTP 授权码或同上"等）+ 各字段帮助链接 + 保存；
- `oauth`：「打开浏览器授权」按钮 + 进度状态 + 「浏览器没反应？粘贴回调链接」回退输入框 + 取消。

授权到期（钉钉个人链接已确认 30 天；飞书不再以个性化链接作为正式路径）：卡片呈现"授权已到期"文字标签 + 「重新授权」入口，导向同一向导。到期判定依据：`expiresInDays` + 授权写入时间（凭证写入时间戳随 credential 一并记录，这是 credential 值的伴生元数据）。已知边缘：用户在原始层或手改配置文件轮换 token 时该时间戳不更新，到期标签可能失真——影响限于提醒时机偏差，文档化接受。

### 4.4 图标

插件 logo 必须用**官方品牌 SVG 路径重绘**进 AppIcon 体系（24 viewBox、与 Lucide 一致的 stroke 宽度），禁止凭记忆手绘或热链远程 logo。飞书、钉钉、Notion 官方品牌资产需先查证获取官方 SVG；通用邮箱/网盘/搜索无品牌问题，用 Lucide 语义图标（mail / hard-drive / search）。

---

## 五、资源与打包

- skill 模板源放 `build/skills/plugin-assets/<plugin-id>/skills/`（在扫描根 `internal/` 之外，与 `multideck-cli` 同级隔离），随 electron-builder 现有的 `build/skills → resources/skill` 整目录映射自动进入安装包，**无需新增 extraResources 配置**；运行时经 `getBundledSkillsRoot()` 的同级推导定位（`resources/skill/plugin-assets/`），dev 环境直接读仓库路径。
- 图标 SVG 进 `AppIcon.tsx` 图标库，无额外资源文件。
- manifest 静态编译进主进程代码，不做热更新。

---

## 六、实施分期

### P0：设置页改造 + 注册表 + 非 OAuth 插件与飞书验证路径（预计 1 周）

1. 动工前 spike（一天）：飞书自建应用 OAuth 与官方 CLI 两条验证路径实测（枚举可用能力、确认 CLI 的 Windows 与打包形态）；钉钉服务清单与 URL 形态核验；IMAP/SMTP 与 WebDAV 社区 server 选型实测；内核 dist 内可复用客户端类检查（决定测试连接探针去留）；**并行补齐第一阶段遗留验收**（resume 路径 MCP 挂载一致性、worker MCP 专项、退出场景端到端实测）；
2. 设置页结构改造（分区改名 + 双 tab + AgentMcpSettings 迁移）；
3. `pluginRegistry` + `PluginService`（安装/卸载/启停/凭证写入/状态推导/冲突检查）+ IPC + preload；
4. 搜索（Tavily/Exa）、邮箱/网盘（视 spike 结论）插件上线；飞书以自建应用或 CLI 形态完成开发态端到端验证，正式商店发布待企业 ISV 资质；
5. 各插件薄 skill 首版（每个聚焦 2-3 个高频工作流）。

### P1：OAuth 编排 + OAuth 类插件（预计 1 周，含原第三阶段）

1. OAuth 宿主自编排（集成文档第三阶段全部内容：深导入 signInMcpServer、编排 UI、loopback、粘贴回退、credentials 路径修正、**资源工具去留定型**）；**先用标准 OAuth server（如 Sentry）全流程验证**；
2. 钉钉（先 spike 其 OAuth 与内核兼容性，不兼容则降级个人链接粘贴形态提前进 P0）、Notion 上线；
3. 可选增强：测试连接探针（若 P0 未做）。

### P2：迭代

按真实使用反馈补 skill 内容；出现真实模板升级案例时设计更新机制；按厂商审批进度评估追加（微软系 Graph MCP、垂直数据源）；评估插件包按 Agent Plugins 1.0 格式对外输出的反向价值。

---

## 七、验收标准

开发完成后必须用独立 worker 全面审核（对照本文档逐项核验功能实现与 UI 一致性），发现问题返修后复核，与既有大型功能流程一致。

### P0 验收

1. 设置页分区名称、双 tab 结构、MCP 服务器设置完整迁入"插件"tab 且原有管理功能（添加/编辑/启停/信任/日志）零回归；
2. 飞书验证路径全流程：未安装 → 一键开启 → 自建应用浏览器 OAuth 或官方 CLI 浏览器授权 → 新会话中模型经 deferred 档位调用飞书工具完成真实任务（如读取一篇云文档）；子能力勾选切换正确反映为 server enabled 标志变化，且取消勾选后重新勾选凭证不丢失；正式商店发布验收在企业 ISV 资质具备后另行执行；
3. 搜索插件 API key 流程同上；邮箱/网盘视 spike 结论验收或记录降级决策；
4. 状态一致性全路径：安装/授权/停用/启用/部分启用/卸载后，卡片状态与 mcp.json 实时一致；卸载后 MCP 配置、skill 目录、`agent_plugins` 记录、`agent_disabled_skills` 残留条目四处全部清净，重装后 skill 以启用态出现；
5. 冲突保护：预先手工配置同名 server 后安装插件报错且不覆盖；原始层对插件 server 无删除按钮、其余编辑可用；手改 mcp.json 删除插件 server 后卡片如实呈现且可重装；
6. 权限回归：插件工具只读自动放行/写操作逐次询问/destructive 恒询问；**fork/resume/worker 会话行为逐项实测**（继承第一阶段遗留补齐项，resume 与 worker 专项不再豁免）；
7. skill 生效验证：安装插件后新会话的 skill 列表出现对应条目，模型在飞书场景任务中实际引用其工作流指导；
8. 打包验证：`pnpm run build` + nsis 安装包环境下 plugin-assets 资源可达、复制与扫描正常；便携模式数据随包迁移；
9. `pnpm run lint`、两侧定向 tsc、`pnpm run build` 全绿。

### P1 验收

1. 标准 OAuth server（Sentry 或同类）全流程先行通过：浏览器授权 → 回调 → token 落盘 agentDir 内 → 调用成功 → token 过期自动刷新；粘贴重定向 URL 回退路径实测；
2. 钉钉/Notion OAuth 全流程同上；钉钉若降级为粘贴形态则按 P0 标准验收；
3. `mcp-auth.json` 不出现在 `%USERPROFILE%\.pi`；明文风险已写入用户文档；
4. 资源工具去留结论定型并文档化；
5. OAuth 取消与失败路径不残留悬挂状态。

---

## 八、风险与约束

- **飞书正式发布主体阻塞**：个人开发者、无企业主体无法满足 ISV 入驻标准和材料要求，因此“飞书商店应用正式发布”不是当前可承诺交付；必须用自建应用或 CLI 路径完成技术验证，公开分发等待企业主体或合作服务商；

- **飞书服务能力不确定**：已确认的只有云文档 MCP，清单其余能力以 spike 枚举结果为准——若多维表格等无独立 MCP，插件范围如实收窄，不承诺未验证的能力；
- **个性化 URL 过期**：钉钉个人链接已确认 30 天有效；飞书个人 URL 链路不作为正式方案，到期提醒仅对仍使用该链路的用户有意义；
- **钉钉 OAuth 兼容性**：非标准 DCR 时需编排层支持静态 client 凭证变体，完全不兼容则降级为个人链接粘贴（进 P0 而非 P1）；
- **社区 stdio 包质量**：邮箱/网盘两个插件完全依赖选型 spike 结论；备选是自研轻量 connector（工作量 2-3 天/个），不在本期承诺；
- **深导入脆弱性**：OAuth 编排与潜在的连接探针加深对 `mcpKernelBridge` 的依赖，pi 升级检查单增加 `signInMcpServer`/`createMcpAuthProvider` 及客户端类签名漂移项；
- **不做的事**：不做远程插件市场与运行时下发；不做插件沙箱隔离（MCP server 信任模型沿用既有决策）；不做 skill/模板热更新迁移机制（出现真实案例再设计）；不支持 legacy SSE；不恢复任何 Google/企微接入直到外部条件变化。

## 九、推进顺序

1. spike（飞书/钉钉 endpoint 实测 + stdio 选型 + 内核客户端类检查 + 第一阶段遗留验收补齐）；
2. 设置页改造（纯 UI，先行落地）；
3. PluginService + IPC + 卡片与向导 UI；
4. 粘贴类插件接入与 skill 首版；
5. P0 验收（独立 worker 审查 + dev/打包实测）;
6. OAuth 编排（标准 server 先行）→ 钉钉/Notion → P1 验收。

每阶段结束更新本文档验收状态；全部落地后归档至 `docs/archive/`。
