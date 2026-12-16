# MultiDeck 构建快速参考

> 快速查阅常用构建命令和发布流程

---

## 🚀 常用命令

```bash
# 开发
npm run dev                    # 启动开发服务器

# 构建（推荐）
pnpm run build:win             # 构建 Windows 安装版

# 单独构建
pnpm run build:win:nsis        # 只构建 NSIS 安装版
```

---

## 📦 输出文件

| 文件名 | 类型 | 大小 | 推荐 |
|--------|------|------|------|
| `MultiDeck.Setup.<version>.exe` | 安装版 | ~150MB | ⭐⭐⭐⭐⭐ |

---

## 📋 发布检查清单

### 发布前

- [ ] 更新 `package.json` 版本号
- [ ] 更新 `CHANGELOG.md`
- [ ] 提交所有代码更改
- [ ] 创建 Git 标签
- [ ] 运行测试（如果有）

### 构建

#### Bash (Linux/macOS)
```bash
# 1. 清理旧构建
rm -rf dist out

# 2. 构建
pnpm run build:win:nsis

# 3. 验证
ls -lh dist/
```

#### PowerShell (Windows)
```powershell
# 1. 清理旧构建
Remove-Item -Recurse -Force dist, out -ErrorAction SilentlyContinue

# 2. 构建
pnpm run build:win:nsis

# 3. 验证
Get-ChildItem dist
```

### 验证

- [ ] 安装版能正常安装
- [ ] 数据保存在正确位置
- [ ] 核心功能正常工作
- [ ] 快捷方式创建成功

### 发布

- [ ] 创建 GitHub Release
- [ ] 上传安装包
- [ ] 填写 Release Notes
- [ ] 发布并验证

---

## 🔧 快速验证

### 验证安装版

```bash
# 1. 安装后运行
# 2. 按 F12 打开控制台
# 3. 查看日志：
#    [Main] 数据目录: C:\Users\...\AppData\Roaming\MultiDeck

# 4. 验证数据位置
# Win+R → 输入 %APPDATA%\MultiDeck
```

---

## 🐛 常见问题速查

| 问题 | 解决方案 |
|------|---------|
| electron 下载超时 | `npm config set electron_mirror https://npmmirror.com/mirrors/electron/` |
| 构建权限错误 | 以管理员身份运行 / 关闭杀毒软件 |
| 构建太慢 | 使用 pnpm / 禁用压缩（测试时） |

---

## 📚 完整文档

- 📖 **详细打包指南**：[BUILD_GUIDE.md](BUILD_GUIDE.md)
- 📘 **项目说明**：[README.md](../README.md)
- 🔧 **API 配置**：[API_CONFIG_GUIDE.md](API_CONFIG_GUIDE.md)

---

## ⏱️ 预计时间

| 操作 | 耗时 |
|------|------|
| 安装依赖（首次） | 5-10 分钟 |
| 编译代码 | 1-2 分钟 |
| 打包单个版本 | 2-3 分钟 |
| 打包所有版本 | 4-5 分钟 |
| 完整发布流程 | 10-15 分钟 |

---

**最后更新**：2025-12-25

