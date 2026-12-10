> Created: 2026-12-10 17:28 (Asia/Shanghai, UTC+08:00)

# Agent 设置页信息架构改造开发方案

## 1. 文档目的

本文档用于指导 Agent 直接实施 MultiDeck 设置页的信息架构改造。目标是解决当前“个性化”页面同时承载规则、记忆、权限、通知、会话命名和总结提示词，导致分类模糊、页面过长、配置入口难以发现的问题。

本文档只规划设置页的导航、分组和组件挂载调整，不改变 Agent 运行时行为、IPC 通道语义、持久化格式或模型调用协议。第一阶段不是 Agent 设置系统重写：优先复用现有组件，仅调整挂载位置、页面导航和文案。

## 2. 现状与问题

当前一级导航定义在 `src/renderer/src/pages/SettingsPage.tsx`，包含：

- 界面与模式
- 模型和供应商
- 个性化
- Skill 和 MCP
- 快捷操作
- 数据与登录
- 关于

“个性化”当前挂载以下组件：

- `AgentGlobalRulesSettings`
- `AgentGlobalMemorySettings`
- `AgentCommandAllowlistSettings`
- `AgentDiffReviewSettings`
- `AgentNotifySettings`
- `AgentSessionNamingSettings`
- `AgentModelApprovalSettings`
- `SummaryPromptSettings`

这些组件实际属于不同的配置对象：规则与记忆是 Agent 上下文，命令放行与变更审阅是安全策略，通知与自动命名是 Agent 行为，总结提示词属于网页 AI 总结能力。因此继续扩展“个性化”会使信息架构继续恶化。

## 3. 业界原则与本项目取舍

Claude Code、VS Code/Copilot 和 Continue 等 Agent 产品的共同做法是：

1. 将模型/凭证、能力来源、规则/记忆、权限策略分别管理。
2. 将 Skills、MCP、Instructions、Prompts 等 customization 按作用域或来源分组。
3. 将 allow/deny/ask、沙箱、文件变更审批等安全配置独立出来。
4. 不把所有 Agent 配置统称为“个性化”。

MultiDeck 是单用户桌面应用，目前不需要复制团队策略、远程 Agent Host、组织级策略和插件市场的完整复杂度。因此本方案只吸收上述稳定原则，不新增作用域服务或配置后端。

## 4. 目标信息架构

### 4.1 一级导航

最终一级导航为：

```text
通用
Agent
权限与安全
快捷操作
数据与账号
关于与反馈
```

导航 ID 建议改为：

```ts
type SettingsPageId =
  | 'general'
  | 'agent'
  | 'security'
  | 'shortcuts'
  | 'data'
  | 'about'
```

迁移期间必须兼容旧 ID：

```ts
interface LegacySettingsPageMap {
  interface: 'general'
  models: 'agent'
  personalization: 'agent'
  agent: 'agent'
  shortcuts: 'shortcuts'
  data: 'data'
  about: 'about'
}
```

如果直接修改联合类型会影响 `openSettings()` 深链调用，必须提供归一化函数，而不能只替换字符串。旧的 `models`、`agent`、`personalization` 深链不能静默失效。

### 4.2 Agent 页面二级导航

Agent 一级页内部使用二级分段导航或页内标签，不使用一条超长滚动页：

```text
模型与供应商
能力
规则与记忆
行为
```

建议新增本地状态类型：

```ts
type AgentSettingsSection = 'models' | 'capabilities' | 'context' | 'behavior'
```

二级导航只控制组件显示，不改变持久化结构。切换二级页时应将对应滚动容器滚动到顶部。

### 4.3 Agent / 模型与供应商

挂载现有：

- `AgentProviderToolbar`
- `AgentProviderContent`
- `AgentSessionNamingSettings`
- `AgentModelApprovalSettings` 的模型选择部分（第一阶段可保留整个组件）

页面分组顺序：

```text
模型与供应商
  模型目录与凭据
  会话自动命名
  审批模型
```

第一阶段允许继续复用 `AgentSessionNamingSettings` 和 `AgentModelApprovalSettings` 现有组件，不要求拆分其内部逻辑。标题文案统一使用名词：

- “会话自动命名”，不要使用“模型帮我审批”作为区块标题。
- “审批模型”，不要把模型选择和安全策略混称。

### 4.4 Agent / 能力

挂载：

- `AgentSkillsSettings`
- `AgentMcpSettings`

页面分组：

```text
能力
  Skills
  MCP 服务器
```

保留现有 Skills 来源分组和 MCP 的启用/信任/日志行为。不要新增安装市场、作用域管理或新的 IPC。

### 4.5 Agent / 规则与记忆

挂载：

- `AgentGlobalRulesSettings`
- `AgentGlobalMemorySettings`

页面分组：

```text
规则与记忆
  全局规则
  全局记忆
```

两者均属于 Agent 上下文来源。保留现有文件路径展示、保存和自动落盘行为。第一阶段不增加项目级/工作区级编辑器。

### 4.6 Agent / 行为

第一阶段挂载：

- `AgentNotifySettings`

如果会话命名组件在“模型与供应商”中完整挂载，则行为页只显示完成通知。后续若增加命名开关或命名策略，可将“会话自动命名”整体移动到行为页；不要同时在两处显示同一配置。

### 4.7 权限与安全

挂载：

- `AgentCommandAllowlistSettings`
- `AgentDiffReviewSettings`
- `AgentModelApprovalSettings`（第一阶段可暂时保留在 Agent / 模型与供应商，但必须在安全页提供入口或说明）

目标结构：

```text
权限与安全
  执行权限
    命令放行名单
  文件变更
    变更审阅
  自动审批
    审批策略与回落行为
```

第一阶段为了避免拆 IPC 和状态逻辑，推荐将 `AgentModelApprovalSettings` 整体放在“权限与安全 / 自动审批”，并保留其模型选择。若后续需要更精细的架构，再将“审批模型选择”移动到 Agent / 模型与供应商，把安全策略留在此处。

本次实施采用以下明确取舍：

- 优先保持组件完整和行为不变。
- `AgentModelApprovalSettings` 第一阶段归入“权限与安全”。
- Composer 深链直接指向 `security` 页的自动审批锚点。

### 4.8 通用

将现有“界面与模式”改名为“通用”，保留：

- 主页模式入口
- 网页 AI 下拉列表

原“划词工具条”属于平台行为，不依赖 Agent，建议移动到“通用 / 平台行为”。如果为了降低第一阶段风险暂时留在“快捷操作”，必须在文档和代码中保持唯一挂载，不能复制两份。

本方案选择移动到“通用”。

### 4.9 快捷操作

保留：

- 全局快捷键

新增“总结”分组，移动：

- `SummaryPromptSettings`

总结提示词属于网页 AI 总结，不属于本地 Agent 上下文或行为配置。

### 4.10 数据与账号

保留现有：

- 缓存
- 浏览器历史
- 站点登录辅助
- 数据与备份
- 命令行集成

仅将导航文案由“数据与登录”改为“数据与账号”，不修改组件行为。

### 4.11 关于与反馈

合并现有：

- 关于与更新
- 问题反馈

开发工具继续只在 `import.meta.env.DEV` 下显示，不能出现在生产设置页。

## 5. 组件与文件改动清单

### 必改文件

1. `src/renderer/src/pages/SettingsPage.tsx`
   - 更新 `NAV_PAGES`。
   - 增加 Agent 二级导航状态和渲染分组。
   - 将模型、能力、规则与记忆、行为按二级页拆分。
   - 将权限相关组件移动到 `security` 页面。
   - 将 `SummaryPromptSettings` 移到 `shortcuts` 页面。
   - 将“界面与模式”内容归入 `general` 页面。
   - 保持现有组件实例唯一，避免同一组件被两个页面同时挂载。

2. `src/renderer/src/store/appStore.ts`
   - 更新 `SettingsPageId`。
   - 更新 `openSettings` 的类型和归一化逻辑。
   - 保留旧深链 ID 的兼容映射至少一个版本周期。

3. `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
   - 将“配置模型审批”的深链由 `personalization` 改为 `security`。
   - 锚点改为稳定 ID，例如 `settings-section-auto-approval`。

### 可能需要同步检查的文件

- `src/renderer/src/components/Layout.tsx`
- `src/renderer/src/env.d.ts`
- `src/preload/index.d.ts`
- `src/renderer/src/components/workbench/agent/AgentSettingsDialog.tsx`
- 任何调用 `openSettings('models' | 'personalization' | 'agent')` 的文件

只有在类型错误或深链调用需要时修改这些文件。不要为了统一命名顺手重构不相关组件。

## 6. 深链与兼容策略

### 6.1 旧分页 ID 归一化

新增纯函数：

```ts
function normalizeSettingsPageId(id: SettingsPageId | LegacySettingsPageId): SettingsPageId {
  switch (id) {
    case 'interface': return 'general'
    case 'models':
    case 'personalization':
    case 'agent': return 'agent'
    default: return id
  }
}
```

不要在调用方各自写映射，避免出现一部分深链跳到旧页、一部分跳到新页的情况。

旧锚点也必须兼容：

```ts
const legacyAnchorMap: Record<string, { page: SettingsPageId; anchor: string }> = {
  'settings-section-model-approval': {
    page: 'security',
    anchor: 'settings-section-auto-approval'
  }
}
```

如果实现成本过高，至少在新安全页保留一个不可见但可定位的旧锚点。新的深链状态只存在于内存的一次性 `pendingSettingsPage` / `pendingSettingsAnchor`，不新增持久化 key，也不写入 URL。

### 6.2 锚点

稳定锚点至少包括：

- `settings-section-agent-models`
- `settings-section-agent-capabilities`
- `settings-section-agent-context`
- `settings-section-agent-behavior`
- `settings-section-command-allowlist`
- `settings-section-diff-review`
- `settings-section-auto-approval`

Composer 的审批配置入口必须跳到：

```ts
openSettings('security', 'settings-section-auto-approval')
```

设置页挂载后等待一次渲染，再执行 `scrollIntoView`。现有 60ms 延迟逻辑可以保留，但必须对新锚点做验证。

### 6.3 保留状态

切换一级或二级导航不会清空组件草稿。当前 SettingsPage 通过常驻 DOM 和 `hidden` 保持状态；改造时不要把组件改成条件卸载，除非该组件明确支持重新加载。

二级导航的实现可以使用常驻 DOM 加 `hidden`，也可以使用显式的 section 状态，但必须保证规则编辑器、记忆编辑器、MCP 表单等未完成编辑不因切换而丢失。不要为二级导航新增独立持久化设置。

## 7. UI 实施规则

### 7.1 页面布局

Agent 页使用：

```text
页面标题 + 简短说明
二级导航
当前分组内容
```

低复杂度开关使用设置行，不再为每个开关额外套一张大卡片。以下内容保留独立面板：

- Provider / 模型目录
- Skills 列表
- MCP 列表
- 全局规则编辑器
- 全局记忆编辑器
- 总结提示词模板列表

### 7.2 文案

使用对象名或动作名，不使用拟人化表达：

- `审批模型`，不用 `模型帮我审批`
- `完成通知`，不用长句作为标题
- `权限与安全`，不用继续使用 `个性化`

说明文字只保留无法由控件和层级表达的信息。不要为每个区块写实现机制说明。

### 7.3 设计 token

遵循 `DESIGN.md` 和现有 `SectionHeader`、`glass-panel`、`text-body`、`text-caption` 约定。不要引入新的颜色、圆角、阴影或第三方 UI 组件。

## 8. 实施顺序

### 阶段 A：导航与类型

1. 更新 `SettingsPageId` 和导航文案。
2. 添加旧 ID 归一化函数。
3. 更新所有 `openSettings` 调用点。
4. 保持原页面可编译。

### 阶段 B：页面重排

1. 从旧 `PersonalizationSettingsPageSection` 拆出 Agent 二级内容。
2. 建立 `AgentSettingsPageSection`，内部管理二级导航。
3. 建立 `SecuritySettingsPageSection`。
4. 将 `SummaryPromptSettings` 移到快捷操作页。
5. 将划词工具条移动到通用页。
6. 保证每个组件只挂载一次。

### 阶段 C：锚点与文案

1. 添加稳定锚点。
2. 更新 Composer 深链。
3. 统一区块标题。
4. 检查左侧导航选中态和页面顶部滚动。

### 阶段 D：局部视觉收敛

1. 检查 Agent 页是否仍出现不必要的 `space-y-8` 大间隔。
2. 将简单开关收敛为设置行。
3. 保留大编辑器和列表面板的空间。
4. 确认桌面窄宽度下二级导航不溢出。

## 9. 验收标准

### 导航

- 左侧只显示“通用、Agent、权限与安全、快捷操作、数据与账号、关于与反馈”。
- 旧的“个性化、模型和供应商、Skill 和 MCP”不再作为一级导航显示。
- 旧深链 ID 仍能跳转到对应新页面。
- 旧锚点 `settings-section-model-approval` 仍能定位到新的自动审批区块。

### Agent

- Agent 页有“模型与供应商、能力、规则与记忆、行为”四个二级入口。
- 模型供应商只在“模型与供应商”显示一次。
- Skills 和 MCP 只在“能力”显示一次。
- 全局规则和全局记忆只在“规则与记忆”显示一次。
- 完成通知只在“行为”显示一次。
- 组件切换二级导航后，未保存规则草稿和编辑状态不丢失。

### 权限与安全

- 命令放行名单和变更审阅在“权限与安全”可直接找到。
- Composer 中的“配置模型审批”可以跳转到“权限与安全 / 自动审批”。
- 跳转后自动滚动到正确区块，不停留在页面顶部。
- 模型审批的现有测试、失败回落和保存行为不改变。
- 危险操作文案、人工回落语义和确认流程不改变。

### 其他页面

- 总结提示词只出现在“快捷操作 / 总结”。
- 缓存、浏览器历史、登录、备份、CLI 仍可正常使用。
- 关于、更新、反馈仍可访问。
- 开发工具只在开发环境显示。
- 左侧导航使用正确的 `aria-current`，二级导航和所有交互控件可通过键盘访问。

### 工程质量

- 不新增生产依赖。
- 不修改 IPC 通道名和返回结构。
- 不修改 Agent 配置持久化格式。
- 不修改现有持久化 key，不迁移旧用户配置数据。
- 不改变 Agent IPC 通道、返回结构或配置项语义。
- `pnpm run lint` 通过。
- `pnpm run build` 通过。
- 手动验证设置页导航、深链和未保存编辑状态。

## 10. 风险与回滚

### 风险

- `SettingsPageId` 改名可能遗漏深链调用。
- Agent 二级页条件渲染可能意外卸载编辑器。
- 移动组件时可能重复调用数据加载 effect。
- 锚点滚动依赖挂载时机，过早执行会失效。
- 删除旧锚点会造成已有外部入口失效，必须先完成兼容映射。

### 控制措施

- 先实现旧 ID 归一化，再改调用点。
- 继续保持设置页分区常驻 DOM。
- 每个数据组件只创建一个实例。
- 锚点滚动保留一次 `setTimeout`，并在开发环境用 DOM 检查确认元素存在。

### 回滚

本次改造不改数据格式、不改 IPC、不改服务层。若 UI 验收失败，可以只回滚 `SettingsPage.tsx`、`appStore.ts` 和深链调用点，不会影响 Agent 会话或用户配置数据。

## 11. 不在本次范围内

- 不新增项目级/工作区级规则编辑器。
- 不新增权限策略 DSL。
- 不重写 Agent 组件内部状态管理。
- 不新增设置搜索系统。
- 不引入新的 UI 框架或生产依赖。
- 不修改 Provider、MCP、Skills、Memory 的 IPC 契约。

## 12. 开发完成后的独立验收

开发完成后必须由独立 worker 进行一次验收，至少检查：

1. 需求文档与实际导航是否一致。
2. 每个设置组件是否只挂载一次。
3. 旧深链和新深链是否都能正确定位。
4. Agent 规则/记忆编辑状态是否保持。
5. 模型审批、Skills、MCP、总结提示词是否没有行为回归。
6. UI 是否遵循现有 Design Token，且没有把简单开关继续做成过大的卡片。

独立验收还必须确认 Skills/MCP 的添加、编辑、删除、启用和信任操作仍可用，且隐藏分页不会因重复挂载产生重复请求或副作用。

验收结果写入 `scratch/`，过程文件不得提交。
