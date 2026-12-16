# 开发计划

- [ ] 开发全局深色模式：已找到归档原型 `docs/prototypes/dark-mode-prototype.html`（2026-11-25，v7：顶部纯暗背景、底部晴蓝融粉渐变、深灰高光玻璃卡片）；未找到独立 Markdown 设计稿，`architecture/dark-mode-spec.md` 仅为原型中的模拟路径。

- [ ] 开发插件系统首期（飞书）：开发前先按后续对话修正 `docs/agent/agent-plugin-system-design.md` 中已过时的飞书接入路径——个人 MCP Token 被查证为“不推荐/逐步下线”、新个性化链接据查仅 7 天有效，建议改为 MultiDeck 注册中心应用 + 浏览器 OAuth；确认方向后实现插件注册表、`plugin:*` IPC、设置页“Skill和插件”、飞书一键授权与子能力管理，并补齐 MCP resume/worker/退出场景验收。前置事项：注册飞书开放平台应用并申请权限。
