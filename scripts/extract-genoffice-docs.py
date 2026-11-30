import os, re, shutil, json, sys

UP = sys.argv[1] if len(sys.argv) > 1 else r"D:\Project\_genoffice-ref"
RROOT = os.path.join(UP, "apps", "docs", "src", "renderer")
SROOT = os.path.join(UP, "apps", "docs", "src")
PKGS = os.path.join(UP, "packages")
# 默认输出：脚本位于 <repo>/scripts/，vendor 树位于 <repo>/src/renderer/vendor/genoffice-docs。
# 注意：worktree 部署下仓库根即本脚本的上一级目录，禁止多退一层（会把树写到 D:\Project\src\...）
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "renderer", "vendor", "genoffice-docs"))

imp_re = re.compile(r"""((?:import|export)[^'"]*?from\s*|import\s*\(\s*)['"]([^'"]+)['"]""")
ASSET_EXT = ('.css','.json','.ttf','.woff','.woff2','.svg','.png','.jpg','.jpeg','.gif','.webp','.otf')

def resolve(base, rel):
    p = os.path.normpath(os.path.join(os.path.dirname(base), rel))
    cands = [p+'.ts', p+'.tsx', p+'.css', p+'.json', os.path.join(p,'index.ts'), os.path.join(p,'index.tsx')]
    if os.path.splitext(p)[1] in ASSET_EXT: cands.insert(0, p)
    for cand in cands:
        if os.path.isfile(cand): return cand
    return None

AI_EXCLUDE = {
    'AiPanel.tsx','EditQueueCard.tsx','MindMapCard.tsx','chat-retention.ts','continuation.ts',
    'docs-skill.ts','files-skill.ts','skills-skill.ts','tools.ts','transport.ts',
    'edit-queue.ts','layout-audit.ts','doc-nav.ts','doc-writer.ts',
    # 模型驱动的语义能力：AI 删除范围（用户的 AI 功能删除要求）
    'grammar.ts','synonyms.ts',
}
# protocol.ts 不在排除集：其 serializeRangeToHtml/parseHtmlFragment 是
# 导出 Markdown/HTML 的序列化内核（非 AI 功能本体），重新纳入；AI 提示词常量与上下文构建
# 属死导出（无消费方，不进产物）。
# redact/redact-view 不在排除集：隐蔽文本是文档标记格式（roundtrip 兼容需要 schema/渲染），
# 上游其唯一入口是 AI 隐私流——UI 入口（ContextMenu 项）裁掉，文件本身保留编译。
# 文档操作库（ops/table-ops/note-ops/field-ops/style-ops/page-setup/floating-ops/
# revision-ops/comment-ops/inherit-formatting/doc-utils/lengths/tab-stops/after-text/
# revision-author）是纯文档几何/序列化操作，无模型调用——菜单命令与格式对话框依赖它们，保留。

# 根级排除：外部控制面（MCP 桥 / control 通道）不是编辑功能，且依赖已删除的 AI 工具链
ROOT_EXCLUDE = {'control.ts', 'mcp-bridge.ts'}
def pruned(path):
    n = os.path.normpath(path) + os.sep
    if os.sep+'zotero'+os.sep in n: return True
    if os.sep+'ai'+os.sep in n and os.path.basename(path) in AI_EXCLUDE: return True
    if os.path.normpath(os.path.dirname(path)) == os.path.normpath(os.path.join(UP, 'apps', 'docs', 'src', 'renderer')) \
            and os.path.basename(path) in ROOT_EXCLUDE:
        return True
    return False

def scan(entries):
    seen=set(); stack=list(entries)
    while stack:
        f=os.path.normpath(stack.pop())
        if f in seen or pruned(f): continue
        seen.add(f)
        if not (f.endswith('.ts') or f.endswith('.tsx')): continue
        srctxt=open(f,encoding='utf-8',errors='ignore').read()
        for m in imp_re.finditer(srctxt):
            rel = m.group(2)
            if not rel or not rel.startswith('.'): continue
            r = resolve(f, rel)
            if r:
                nr=os.path.normpath(r)
                if nr not in seen and not pruned(nr): stack.append(nr)
    return seen

entries = [
    # App.tsx 是全功能编辑表面的编排器；它使整个 UI 闭包（Ribbon/对话框/面板/分页/上下文菜单）
    # 进入提取范围。App.tsx 本身不 vendored——宿主编排器手工移植（见 host/EditorShell），
    # 这里仅作为依赖闭包种子。
    os.path.join(RROOT,'App.tsx'),
    os.path.join(RROOT,'editor','convert.ts'),
    os.path.join(RROOT,'editor','extensions.ts'),
    os.path.join(RROOT,'file-actions.ts'),
    os.path.join(RROOT,'components','Ribbon.tsx'),
    # 粘贴/拖放/Markdown 粘贴链的宿主侧依赖，宿主层照抄上游装配需要它们
    os.path.join(RROOT,'editor','paste-text.ts'),
    os.path.join(RROOT,'editor','markdown-paste.ts'),
    os.path.join(RROOT,'editor','image-drop.ts'),
]
closure = scan(entries)
# App.tsx 本体不复制（编排器经宿主编排层手工移植并深度适配：文件生命周期/多文档/AI 删除），
# 但保持其依赖全在闭包内
closure.discard(os.path.normpath(os.path.join(RROOT,'App.tsx')))

def vend_path(src):
    src = os.path.normpath(src)
    if src.startswith(os.path.normpath(RROOT)):
        return os.path.join(OUT, os.path.relpath(src, RROOT))
    if src.startswith(os.path.normpath(SROOT)):
        return os.path.join(OUT, 'docs-shared', os.path.relpath(src, SROOT))
    pkg_rel = os.path.relpath(src, PKGS)
    if not pkg_rel.startswith('..'):
        parts = pkg_rel.split(os.sep)
        if len(parts) >= 2 and parts[1] == 'src':
            return os.path.join(OUT, 'pkgs', parts[0], *parts[2:])
        return os.path.join(OUT, 'pkgs', *parts)
    raise ValueError('unmapped: '+src)

extra_files = []
fonts_dir = os.path.join(RROOT, 'fonts')
for fn in sorted(os.listdir(fonts_dir)):
    fp = os.path.join(fonts_dir, fn)
    if os.path.isfile(fp): extra_files.append(os.path.normpath(fp))

mapping = {}
for f in sorted(closure):
    mapping[os.path.normpath(f)] = vend_path(f)
for f in extra_files:
    mapping[f] = vend_path(f)

# genoffice/ui closure subset
ui_root = os.path.normpath(os.path.join(PKGS,'ui','src'))
ui_needed = set()
for f in sorted(closure):
    if not (f.endswith('.ts') or f.endswith('.tsx')): continue
    srctxt=open(f,encoding='utf-8',errors='ignore').read()
    for m in imp_re.finditer(srctxt):
        rel=m.group(2)
        if rel and rel.startswith('@genoffice/ui'):
            sub = rel[len('@genoffice/ui'):].strip('/')
            target = os.path.join(ui_root, 'index.ts') if not sub else resolve(os.path.join(ui_root,'x.ts'), './'+sub)
            if target and os.path.isfile(target):
                inner = scan([target])
                for g in inner:
                    if os.path.normpath(g).startswith(ui_root):
                        ui_needed.add(os.path.normpath(g))
for g in sorted(ui_needed):
    mapping[g] = vend_path(g)

if os.path.isdir(OUT):
    shutil.rmtree(OUT)
os.makedirs(OUT)

report = {'copied':0,'bare':set(),'errors':[]}
for src_abs, dst_abs in sorted(mapping.items()):
    os.makedirs(os.path.dirname(dst_abs), exist_ok=True)
    if src_abs.endswith(('.ts','.tsx')):
        text = open(src_abs, encoding='utf-8', errors='ignore').read()
        def repl(m):
            prefix, rel = m.group(1), m.group(2)
            if not rel.startswith('.'):
                if not rel.startswith('node:'):
                    report['bare'].add(rel)
                return m.group(0)
            r = resolve(src_abs, rel)
            if not r:
                report['errors'].append(('unresolved', os.path.basename(src_abs), rel))
                return m.group(0)
            nr = os.path.normpath(r)
            if nr in mapping:
                target = mapping[nr]
            else:
                # refs into pruned territory stay as-is; compile-fix phase will excise them
                report['errors'].append(('pruned-ref', os.path.basename(src_abs), rel))
                return m.group(0)
            newrel = os.path.relpath(target, os.path.dirname(dst_abs)).replace(os.sep, '/')
            if not newrel.startswith('.'):
                newrel = './' + newrel
            for ext in ('.tsx','.ts'):
                if newrel.endswith(ext):
                    newrel = newrel[:-len(ext)]
            return prefix + "'" + newrel + "'"
        text = imp_re.sub(repl, text)
        open(dst_abs, 'w', encoding='utf-8', newline='\n').write(text)
        report['copied'] += 1
    else:
        shutil.copy2(src_abs, dst_abs)
        report['copied'] += 1

# manual wholesale package copies
manual = [
    (os.path.join(PKGS,'font-metrics','src'), os.path.join(OUT,'pkgs','font-metrics','src')),
    (os.path.join(PKGS,'i18n','src'), os.path.join(OUT,'pkgs','i18n')),
    (os.path.join(PKGS,'electron-utils','src','safe-external-url.ts'), os.path.join(OUT,'pkgs','electron-utils','safe-external-url.ts')),
    (os.path.join(PKGS,'agent-core','src','redact-range.ts'), os.path.join(OUT,'pkgs','agent-core','redact-range.ts')),
    (os.path.join(PKGS,'agent-core','src','redact-core.ts'), os.path.join(OUT,'pkgs','agent-core','redact-core.ts')),
    (os.path.join(PKGS,'pptx-render','src','preset-geometry.ts'), os.path.join(OUT,'pkgs','pptx-render','preset-geometry.ts')),
]
for srcp, dstp in manual:
    if os.path.isdir(srcp):
        shutil.copytree(srcp, dstp, dirs_exist_ok=True)
    else:
        os.makedirs(os.path.dirname(dstp), exist_ok=True)
        shutil.copy2(srcp, dstp)
shutil.copy2(os.path.join(PKGS,'font-metrics','word-faces.json'), os.path.join(OUT,'pkgs','font-metrics','word-faces.json'))
shutil.copytree(os.path.join(PKGS,'font-metrics','measurements'), os.path.join(OUT,'pkgs','font-metrics','measurements'), dirs_exist_ok=True)
# pkgs/ui 字体资产：fonts.generated.css 经 url('@genoffice/ui/fonts/Carlito-*.ttf') 引用
UIFONTS = os.path.join(PKGS, 'ui', 'src', 'fonts')
if os.path.isdir(UIFONTS):
    shutil.copytree(UIFONTS, os.path.join(OUT, 'pkgs', 'ui', 'fonts'), dirs_exist_ok=True)

# global css: renderer styles.css + non-AI ui package css (upstream imports them bare in main.tsx;
# the closure scanner only follows relative imports, so copy explicitly)
shutil.copy2(os.path.join(RROOT, 'styles.css'), os.path.join(OUT, 'styles.css'))
UI_CSS = ['tokens.css','color-picker.css','dropdown.css','find-panel.css','image-dialogs.css',
          'image-viewer.css','markdown.css','ribbon-collapse.css','screentip.css']
for css in UI_CSS:
    srcp = os.path.join(PKGS, 'ui', 'src', css)
    if os.path.isfile(srcp):
        shutil.copy2(srcp, os.path.join(OUT, 'pkgs', 'ui', css))
print('css copied:', len(UI_CSS) + 1)

print('copied:', report['copied'], 'ui:', len(ui_needed))
print('bare imports:')
for b in sorted(report['bare']): print('  ', b)
print('errors:', len(report['errors']))
for e in report['errors'][:25]: print('  ', e)


# ================= multichat postprocess adaptations =================
# Everything below is re-applied on every extraction run so vendor tree stays reproducible.

# --- 1. i18n trim: zh/en only ---
KEEP_LANGS = {"zh", "en"}
def trim_lang_blocks(path):
    lines = open(path, encoding="utf-8").read().split("\n")
    out = []
    i = 0
    removed = 0
    while i < len(lines):
        line = lines[i]
        imp = re.match(r"^import .* from .{0,2}\./(?:app|ribbon|ai)/([a-zA-Z-]+)", line)
        if imp and imp.group(1) not in KEEP_LANGS:
            i += 1
            removed += 1
            continue
        m = re.match(r"^(\s+)\'?([a-zA-Z-]+)\'?:\s*\{\s*$", line)
        if m and m.group(2) not in KEEP_LANGS and m.group(2) != "zh-TW":
            depth = 1
            j = i + 1
            while j < len(lines) and depth > 0:
                depth += lines[j].count("{") - lines[j].count("}")
                j += 1
            i = j
            removed += 1
            continue
        out.append(line)
        i += 1
    if removed:
        open(path, "w", encoding="utf-8", newline="\n").write("\n".join(out))
    return removed

I18N = os.path.join(OUT, "i18n")
for fn in ("strings-editor.ts","strings-table.ts","strings-app.ts","strings-ribbon.ts","strings-ai.ts","strings-zotero.ts"):
    fp = os.path.join(I18N, fn)
    if os.path.isfile(fp):
        trim_lang_blocks(fp)
for sub in ("app","ribbon","ai"):
    d = os.path.join(I18N, sub)
    if os.path.isdir(d):
        for f in list(os.listdir(d)):
            stem = f[:-3] if f.endswith(".ts") else f
            if stem not in KEEP_LANGS and os.path.isfile(os.path.join(d,f)):
                os.remove(os.path.join(d,f))
# aggregator rewrite
open(os.path.join(I18N,"strings.ts"),"w",encoding="utf-8",newline="\n").write("""// [multichat-adaptation] 上游聚合 23 个语言；本仓库 UI 双语（zh/en），其余语言块已在各 strings-*.ts 中裁剪，聚合同步裁剪。
import { aiStrings } from './strings-ai'
import { appStrings } from './strings-app'
import { editorStrings } from './strings-editor'
import { ribbonStrings } from './strings-ribbon'
import { tableStrings } from './strings-table'
import { zoteroStrings } from './strings-zotero'

export const strings = {
  zh: {
    ...appStrings.zh,
    ...ribbonStrings.zh,
    ...tableStrings.zh,
    ...editorStrings.zh,
    ...aiStrings.zh,
    ...zoteroStrings.zh,
  },
  en: {
    ...appStrings.en,
    ...ribbonStrings.en,
    ...tableStrings.en,
    ...editorStrings.en,
    ...aiStrings.en,
    ...zoteroStrings.en,
  },
}
""")

# --- 2. shared/ipc.ts types-only rewrite ---
open(os.path.join(OUT,"docs-shared","shared","ipc.ts"),"w",encoding="utf-8",newline="\n").write("""// [multichat-adaptation] 上游 shared/ipc.ts 是应用外壳的完整 IPC 契约（含 ai-provider 运行时
// 再导出与 electron 桥类型）。MultiChat 的 word 编辑自有 IPC（officeedit:*），这里只保留
// vendor 内文件实际引用的 7 个类型定义，全部为编译期类型、无运行时代码。

/** JSON-Schema described tool exposed to the model（agent-core/types.ts 同形裁剪） */
export interface AgentToolDef {
  name: string
  description: string
  /** JSON Schema (object) describing the tool input */
  inputSchema: Record<string, unknown>
}

export type LinkSourceResult =
  | { ok: true; kind: 'document'; name: string; dataUrl: string }
  | {
      ok: true
      kind: 'picture'
      name: string
      base64: string
      mime: 'image/png' | 'image/jpeg' | 'image/gif'
    }
  | { ok: false; reason: 'missing' | 'tooLarge' | 'unsupported' | 'password' | 'failed' }

export interface DocsTabInfo {
  id: string
  title: string
  focused: boolean
}

export interface MergeDataSource {
  path: string
  name: string
  fields: string[]
  records: Record<string, string>[]
}

export type MergeOutputMode = 'single' | 'perRecord' | 'labels' | 'envelopes'

export interface SavedThemeEntry {
  name: string
  xml: string
}

export interface SpellLanguages {
  active: string[]
  available: string[]
}
""")

# --- 3. pkgs/ui: delete AI dead files + prune barrel ---
uidir = os.path.join(OUT, "pkgs", "ui")
ui_dead = ["AiComposer.tsx","AiModelPicker.tsx","AiPanelSideButton.tsx","AiQueueStrip.tsx","AiScopeQuote.tsx",
           "AiSkillsMenu.tsx","AiTypingIndicator.tsx","AiUsageChip.tsx","ai-attachments.tsx","ai-model-picker-options.ts",
           "ai-naming-client.ts","ai-panel-prefs-store.ts","ai-panel-width.ts","chat-run-queue.ts","provider-logos.tsx"]
for f in ui_dead:
    fp = os.path.join(uidir, f)
    if os.path.isfile(fp): os.remove(fp)
if os.path.isdir(uidir):
    for f in list(os.listdir(uidir)):
        if f.startswith("strings-ai") and os.path.isfile(os.path.join(uidir,f)):
            os.remove(os.path.join(uidir,f))
# barrel prune: drop re-exports whose target file no longer exists
idx = os.path.join(uidir, "index.ts")
if os.path.isfile(idx):
    lines = open(idx, encoding="utf-8").read().split("\n")
    out = []
    i = 0
    while i < len(lines):
        ln = lines[i]
        if re.match(r"^\s*export\s*\{", ln) and "}" not in ln:
            j = i
            block = []
            while j < len(lines) and (("}" not in lines[j]) or j == i):
                block.append(lines[j]); j += 1
            if j < len(lines): block.append(lines[j])
            m = re.search(r"from\s+.([\w./-]+).", block[-1])
            dead = False
            if m:
                t = os.path.join(uidir, m.group(1))
                if not os.path.isfile(t + ".ts") and not os.path.isfile(t + ".tsx"): dead = True
            if not dead: out.extend(block)
            i = j + 1
            continue
        m = re.search(r"from\s+.([\w./-]+).", ln)
        if m and "export" in ln:
            t = os.path.join(uidir, m.group(1))
            if not os.path.isfile(t + ".ts") and not os.path.isfile(t + ".tsx"):
                i += 1
                continue
        out.append(ln); i += 1
    open(idx, "w", encoding="utf-8", newline="\n").write("\n".join(out))

print("postprocess applied")

# --- 4. defineStrings type relaxation: zh/en-only shards must compile ---
I18NIDX = os.path.join(OUT, "pkgs", "i18n", "index.ts")
if os.path.isfile(I18NIDX):
    t = open(I18NIDX, encoding="utf-8").read()
    old = """export type LangDicts<D extends Record<string, string>> = { zh: D } & {
  [L in Exclude<Lang, 'zh'>]: Record<keyof D, string>
}"""
    new = """// [multichat-adaptation] 本仓库裁剪为 zh/en 双语：非 zh 语言按 key 集合校验但可选提供
export type LangDicts<D extends Record<string, string>> = { zh: D } & {
  [L in Exclude<Lang, 'zh'>]?: Record<keyof D, string>
}"""
    if old in t:
        t = t.replace(old, new)
        open(I18NIDX, "w", encoding="utf-8", newline="\n").write(t)
    else:
        print("WARN: LangDicts anchor not found")

# --- 5. zh-TW leftover keys inside inline trimmed shards: strip trailing zh-TW blocks ---
for fn in ("strings-editor.ts","strings-table.ts","strings-zotero.ts"):
    fp = os.path.join(I18N, fn)
    if not os.path.isfile(fp): continue
    content = open(fp, encoding="utf-8").read()
    lines = content.split("\n")
    out = []
    i = 0
    removed = 0
    while i < len(lines):
        line = lines[i]
        m = re.match(r"^(\s+)\'zh-TW\':\s*\{\s*$", line)
        if m:
            depth = 1
            j = i + 1
            while j < len(lines) and depth > 0:
                depth += lines[j].count("{") - lines[j].count("}")
                j += 1
            i = j
            removed += 1
            continue
        out.append(line)
        i += 1
    if removed:
        open(fp, "w", encoding="utf-8", newline="\n").write("\n".join(out))

# --- 6. hyphen module declarations ---
open(os.path.join(OUT, "hyphen.d.ts"), "w", encoding="utf-8", newline="\n").write("""// [multichat-adaptation] hyphen 包无类型声明；按运行时形状补齐最小声明
declare module 'hyphen' {
  export interface HyphenationSettings {
    hyphenChar?: string
    minWordLength?: number
  }
  export type Hyphenator = (word: string) => string
  export function createHyphenator(
    patterns: unknown,
    settings?: HyphenationSettings
  ): Hyphenator
  const hyphenate: Hyphenator
  export default hyphenate
}
declare module 'hyphen/patterns/*' {
  const patterns: unknown
  export default patterns
}
""")

# --- 7. window.desktop ambient declaration ---
open(os.path.join(OUT, "window-desktop.d.ts"), "w", encoding="utf-8", newline="\n").write("""// [multichat-adaptation] genoffice renderer 经 preload 暴露 window.desktop 桥；
// 全部使用点都是可选链（window.desktop?.x?.()），缺失时优雅降级。
// MultiChat 侧按需在宿主层注入实现（见 components/workbench/docx-edit/host）。
interface GenOfficeDesktopBridge {
  aiChat?: (req: unknown) => Promise<unknown>
  focusDocsTab?: (id: string) => void
  fontAliases?: (families: string[]) => void
  fontMetrics?: (families: string[]) => Promise<Record<string, unknown>>
  getAiSettings?: () => Promise<unknown>
  listDocsTabs?: () => Promise<unknown>
  onLanguageChanged?: (cb: (next: string) => void) => void
  pickDocx?: () => Promise<unknown>
  pickImage?: () => Promise<unknown>
  pickLinkFile?: () => Promise<unknown>
  readLinkSource?: (path: string) => Promise<unknown>
  spellLanguages?: () => Promise<{ active: string[]; available: string[] }>
  spellSetLanguages?: (langs: string[]) => void
  spellIsMisspelled?: (word: string) => boolean
  [key: string]: unknown
}

interface Window {
  desktop?: GenOfficeDesktopBridge
}
""")
print("adaptations 4-7 added")


# --- 8. dir-based shard aggregation shorthand trim (zh/en only) ---
for fn in ("strings-app.ts","strings-ai.ts","strings-ribbon.ts"):
    fp = os.path.join(I18N, fn)
    if not os.path.isfile(fp): continue
    c = open(fp, encoding="utf-8").read()
    c2 = re.sub(r"defineStrings\(\{[\s\S]*?\}\)\s*$", "defineStrings({\n  zh,\n  en,\n})\n", c, count=1)
    if c2 != c:
        open(fp, "w", encoding="utf-8", newline="\n").write(c2)

# --- 9. window.desktop is non-optional in upstream usage (callers invoke directly) ---
wdf = os.path.join(OUT, "window-desktop.d.ts")
if os.path.isfile(wdf):
    t = open(wdf, encoding="utf-8").read()
    t = t.replace("  desktop?: GenOfficeDesktopBridge", "  desktop: GenOfficeDesktopBridge")
    t = t.replace("interface Window {\n  desktop", "interface Window {\n  // 上游调用点不做 undefined 守卫（运行时装配保证注入）；类型与上游语义一致\n  desktop")
    open(wdf, "w", encoding="utf-8", newline="\n").write(t)

# --- 10. pptx-engine/types.ts dead chart type import -> unknown ---
# 相对脚本定位（worktree 可任意命名/迁移；原硬编码 D:\Project\MultiChat-desk-word 会静默失效）
TYPES_TS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "main", "vendor", "genoffice", "pptx-engine", "types.ts"))
if os.path.isfile(TYPES_TS):
    t = open(TYPES_TS, encoding="utf-8").read()
    if "import('./chart').ChartModel" in t:
        t = t.replace("chart: import('./chart').ChartModel", "chart: unknown // [multichat] chart.ts 不在裁剪子集内，类型降级")
        open(TYPES_TS, "w", encoding="utf-8", newline="\n").write(t)
        print("pptx types patched (one-off, not part of vendor-docx extraction)")
print("adaptations 8-10 added")


# --- 11. window-desktop.d.ts loosened to any (vendor-internal strictness noise is not a porting signal) ---
wdf = os.path.join(OUT, "window-desktop.d.ts")
if os.path.isfile(wdf):
    open(wdf, "w", encoding="utf-8", newline="\n").write("""// [multichat-adaptation] genoffice renderer 经 preload 暴露 window.desktop 桥。
// 使用点混合可选链与直接调用；桥方法签名在上游 ipc.ts 中定义，这里宽松声明为 any：
// vendor 树不参与严格类型检查，桥的真实形状由宿主装配层（components/workbench/docx-edit/host）定义。
type GenOfficeDesktopBridge = any

interface Window {
  desktop: GenOfficeDesktopBridge
}
""")

# --- 12. hyphenation typing loosened (hyphen 包类型与用法在运行时一致) ---
HYPH = os.path.join(OUT, "hyphen.d.ts")
if os.path.isfile(HYPH):
    open(HYPH, "w", encoding="utf-8", newline="\n").write("""// [multichat-adaptation] hyphen 包无类型声明；宽松 any 声明（断词核心逻辑运行时验证）
declare module 'hyphen' {
  const createHyphenator: any
  export default createHyphenator
}
declare module 'hyphen/patterns/*' {
  const patterns: any
  export default patterns
}
""")
print("adaptations 11-12 added")


# --- 13. final one-line adaptations (vendor diff documented in ADAPTATIONS.md) ---
# 13a. createI18n en lookup optional under relaxed LangDicts
I18NIDX = os.path.join(OUT, "pkgs", "i18n", "index.ts")
if os.path.isfile(I18NIDX):
    t = open(I18NIDX, encoding="utf-8").read()
    if "dicts[lang]?.[key] ?? dicts.en[key]" in t:
        t = t.replace("dicts[lang]?.[key] ?? dicts.en[key]", "dicts[lang]?.[key] ?? dicts.en?.[key]")
        open(I18NIDX, "w", encoding="utf-8", newline="\n").write(t)

# 13b. spell-marks optional-chain boolean coercion
SPELL = os.path.join(OUT, "editor", "spell-marks.ts")
if os.path.isfile(SPELL):
    t = open(SPELL, encoding="utf-8").read()
    if "wrong = window.desktop?.spellIsMisspelled?.(word) ?? false" in t:
        t = t.replace("wrong = window.desktop?.spellIsMisspelled?.(word) ?? false",
                      "wrong = (window.desktop?.spellIsMisspelled?.(word) ?? false) === true")
        open(SPELL, "w", encoding="utf-8", newline="\n").write(t)

# 13c. implicit-any params in vendored UI files (langs/file/ok/next)
for rel, subs in {
    os.path.join("components","ContextMenu.tsx"): [("(langs) =>", "(langs: SpellLanguages | null) =>")],
    os.path.join("components","LinkDialog.tsx"): [("(file) =>", "(file: { url: string } | null) =>")],
    os.path.join("editor","extensions.ts"): [("void write.then((ok) =>", "void write.then((ok: boolean) =>")],
    os.path.join("i18n","locale.tsx"): [("onLanguageChanged((next) =>", "onLanguageChanged((next: Lang) =>")],
}.items():
    fp = os.path.join(OUT, rel)
    if not os.path.isfile(fp): continue
    t = open(fp, encoding="utf-8").read()
    changed = False
    for old, new in subs:
        if old in t:
            t = t.replace(old, new, 1)
            changed = True
    if changed:
        open(fp, "w", encoding="utf-8", newline="\n").write(t)

# 13d. merged strings object passed to createI18n needs LangDicts shape assertion
LOC = os.path.join(OUT, "i18n", "locale.tsx")
if os.path.isfile(LOC):
    t = open(LOC, encoding="utf-8").read()
    if "const translate = createI18n(strings)" in t:
        t = t.replace("const translate = createI18n(strings)",
                      "// [multichat] zh/en 裁剪后的合并对象与放宽后的 LangDicts 形状相容\nconst translate = createI18n(strings as Parameters<typeof createI18n>[0])")
        open(LOC, "w", encoding="utf-8", newline="\n").write(t)
print("adaptation 13 added")


# --- 14. file-actions.ts: excise AI-rewrite/export/print function bodies not ported ---
# Strategy: replace each target function (from its export/def line to the next top-level def)
# with a same-signature stub. Body-level protocol/tools references disappear with them.
def excise_functions(path, targets):
    t = open(path, encoding="utf-8").read()
    lines = t.split("\n")
    starts = []
    for i, ln in enumerate(lines):
        m = re.match(r"^(?:export )?(?:async )?function (\w+)", ln)
        if m:
            starts.append((i, m.group(1)))
    out = list(lines)
    excised = []
    for idx in range(len(starts) - 1, -1, -1):
        ln_no, name = starts[idx]
        if name not in targets: continue
        # capture signature lines up to first "{" then track brace depth
        depth = 0
        seen_open = False
        j = ln_no
        while j < len(lines):
            line = lines[j]
            for ch in line:
                if ch == "{":
                    depth += 1; seen_open = True
                elif ch == "}":
                    depth -= 1
            j += 1
            if seen_open and depth == 0:
                break
        # j = first line after function end
        sig_lines = lines[ln_no:j]
        # rebuild signature head (everything before first "{")
        sig = "\n".join(sig_lines)
        brace_pos = sig.index("{")
        sig_head = sig[:brace_pos].rstrip()
        stub = sig_head + " {\n  throw new Error('not ported in multichat vendor')\n}\n"
        out[ln_no:j] = stub.splitlines()
        excised.append(name)
    open(path, "w", encoding="utf-8", newline="\n").write("\n".join(out))
    return excised

FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    excised = excise_functions(FA, {
        # AI 内容应用链：模型批量改写文档的应用器（AI 删除范围）
        "aiDocContentNodes", "applyAiDocContent", "stripAiChanged",
    })
    print("excised from file-actions:", sorted(excised))
    # now fix the two remaining import refs: inline isBlankDocument + carryDocSeen
    t = open(FA, encoding="utf-8").read()
    t = t.replace(
        "import { isBlankDocument, parseHtmlFragment, replaceBlockRange } from './ai/protocol'",
        "// [multichat] isBlankDocument 内联（上游 ai/protocol 未移植）\nfunction isBlankDocument(editor: Editor): boolean {\n  const doc = editor.state.doc\n  if (doc.childCount !== 1) return false\n  const first = doc.child(0)\n  return first.type.name === 'docParagraph' && first.content.size === 0\n}"
    )
    t = t.replace(
        "import { carryDocSeen } from './ai/tools'",
        "// [multichat] carryDocSeen 内联（上游 ai/tools 未移植；docBaseline 为模块级 WeakMap）\nconst docBaseline = new WeakMap<Editor, ProseMirrorNode>()\nfunction carryDocSeen(editor: Editor, before: ProseMirrorNode): void {\n  if (docBaseline.get(editor) === before) docBaseline.set(editor, editor.state.doc)\n}"
    )
    open(FA, "w", encoding="utf-8", newline="\n").write(t)

# --- 15. export-markdown.ts 恢复移植（文件菜单导出链）——引用 ai/protocol 的 imports 由后续 postprocess 适配 ---
print("adaptations 14-15 added")


# --- 16. file-actions residual fixes after excision ---
FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    t = open(FA, encoding="utf-8").read()
    # 16a. ProseMirrorNode type import for the inlined carryDocSeen
    if "const docBaseline = new WeakMap<Editor, ProseMirrorNode>()" in t:
        t = t.replace(
            "const docBaseline = new WeakMap<Editor, ProseMirrorNode>()",
            "type ProseMirrorNode = import('@tiptap/pm/model').Node\nconst docBaseline = new WeakMap<Editor, ProseMirrorNode>()"
        )
    # 16b. printJobActive refs: guard behind typeof check (print not ported)
    t = re.sub(r"if \(printJobActive\)", r"if (typeof printJobActive !== 'undefined' && printJobActive)", t)
    open(FA, "w", encoding="utf-8", newline="\n").write(t)

# --- 17. ipc.ts: add missing types file-actions needs ---
IPC = os.path.join(OUT, "docs-shared", "shared", "ipc.ts")
if os.path.isfile(IPC):
    t = open(IPC, encoding="utf-8").read()
    additions = """
export interface OpenDocxResult {
  path: string
  name: string
  dataUrl: string
  hash?: string
  encrypted?: boolean
  template?: boolean
}

export interface AiDocContent {
  html: string
  numIds?: Record<string, number>
}

export interface PdfInternalLink {
  page: number
  rect: [number, number, number, number]
  url?: string
  targetPage?: number
}

export interface MarkdownImage {
  name: string
  mime: string
  base64: string
}
"""
    if "OpenDocxResult" not in t:
        open(IPC, "w", encoding="utf-8", newline="\n").write(t + additions)
print("adaptations 16-17 added")

# --- 18. final residual adaptations ---
FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    t = open(FA, encoding="utf-8").read()
    # 18a. suggestFileName -> local null stub (AI naming not ported)
    if "import { suggestFileName } from '@genoffice/ui'" in t:
        t = t.replace(
            "import { suggestFileName } from '@genoffice/ui'",
            "// [multichat] AI 命名未移植：永不给出建议名，退回派生命名\nasync function suggestFileName(_input: { content: string }): Promise<{ name: string | null } | null> { return null }"
        )
    # 18b. aiPanelInitiallyOpen -> false stub (no AI panel)
    if "import { aiPanelInitiallyOpen, shortFileError } from '@genoffice/ui'" in t:
        t = t.replace(
            "import { aiPanelInitiallyOpen, shortFileError } from '@genoffice/ui'",
            "import { shortFileError } from '@genoffice/ui'\n// [multichat] 无 AI 面板\nfunction aiPanelInitiallyOpen(_storageKey: string): boolean { return false }"
        )
    # 18c. fileName possibly undefined (result.name optional in template opens)
    t = t.replace(
        "fileName: result.template ? t('appUntitledDocx') : result.name,",
        "fileName: result.template ? t('appUntitledDocx') : (result.name ?? t('appUntitledDocx')),"
    )
    open(FA, "w", encoding="utf-8", newline="\n").write(t)

# 18d. ipc types: OpenDocxResult recovered/unsaved, PdfInternalLink shape per pdf-internal-links usage
IPC = os.path.join(OUT, "docs-shared", "shared", "ipc.ts")
if os.path.isfile(IPC):
    t = open(IPC, encoding="utf-8").read()
    t = t.replace("""export interface OpenDocxResult {
  path: string
  name: string
  dataUrl: string
  hash?: string
  encrypted?: boolean
  template?: boolean
}""", """export interface OpenDocxResult {
  path: string
  name: string
  dataUrl: string
  hash?: string
  encrypted?: boolean
  template?: boolean
  recovered?: boolean
  unsaved?: boolean
}""")
    t = t.replace("""export interface PdfInternalLink {
  page: number
  rect: [number, number, number, number]
  url?: string
  targetPage?: number
}""", """export interface PdfInternalLink {
  page: number
  x: number
  y: number
  w: number
  h: number
  url?: string
  targetPage?: number
  dest?: unknown
}""")
    open(IPC, "w", encoding="utf-8", newline="\n").write(t)
print("adaptation 18 added")


# --- 19. residual type-shape alignment ---
FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    t = open(FA, encoding="utf-8").read()
    # suggestFileName returns {name}|null wrapper in upstream; stub returns null -> docxNameFromStem(null) is fine upstream? upstream stem is string|null from result
    # our stub returns null directly; upstream passes the whole result? upstream: suggestFileName returns Promise<{name}|null>, then docxNameFromStem(stem.name?) -- align: make stub match upstream shape {name: null}
    t = t.replace(
        "async function suggestFileName(_input: { content: string }): Promise<{ name: string | null } | null> { return null }",
        "async function suggestFileName(_input: { content: string }): Promise<string | null> { return null }"
    )
    open(FA, "w", encoding="utf-8", newline="\n").write(t)

IPC = os.path.join(OUT, "docs-shared", "shared", "ipc.ts")
if os.path.isfile(IPC):
    t = open(IPC, encoding="utf-8").read()
    if "toPage" not in t:
        t = t.replace("  targetPage?: number\n  dest?: unknown", "  targetPage?: number\n  toPage?: number\n  toY?: number\n  dest?: unknown")
        open(IPC, "w", encoding="utf-8", newline="\n").write(t)
print("adaptation 19 added")


# --- 20. two last nullability fixes ---
FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    t = open(FA, encoding="utf-8").read()
    t = t.replace(
        "filePath: result.template ? null : result.path,",
        "filePath: result.template ? null : (result.path ?? null),"
    )
    t = t.replace(
        "return docxNameFromStem(stem) ?? ''",
        "return (stem ? docxNameFromStem(stem) : null) ?? ''"
    )
    open(FA, "w", encoding="utf-8", newline="\n").write(t)
print("adaptation 20 added")


# --- 21. hash is required upstream (sha256 always computed at open) ---
IPC = os.path.join(OUT, "docs-shared", "shared", "ipc.ts")
if os.path.isfile(IPC):
    t = open(IPC, encoding="utf-8").read()
    if "  hash?: string" in t:
        t = t.replace("  hash?: string", "  hash: string")
        open(IPC, "w", encoding="utf-8", newline="\n").write(t)
print("adaptation 21 added")

# --- 22. parse-worker.ts: imported via new URL(import.meta.url) - invisible to static scan ---
PW_SRC = os.path.join(RROOT, "parse-worker.ts")
PW_DST = os.path.join(OUT, "parse-worker.ts")
if os.path.isfile(PW_SRC):
    import shutil as _sh
    _sh.copy2(PW_SRC, PW_DST)
print("adaptation 22 added")

# --- 23. zotero tab: MultiChat 不移植 zotero 集成；删除 tab 组件文件并做运行时中性化 ---
# Ribbon.tsx 仍引用 ZoteroTab 组件（showZotero=false 时不可达），用同签名 null 组件替代。
ZT = os.path.join(OUT, "components", "ribbon-zotero-tab.tsx")
if os.path.isfile(ZT):
    os.remove(ZT)
RIB = os.path.join(OUT, "components", "Ribbon.tsx")
if os.path.isfile(RIB):
    t = open(RIB, encoding="utf-8").read()
    if "import { ZoteroTab } from './ribbon-zotero-tab'" in t:
        t = t.replace(
            "import { ZoteroTab } from './ribbon-zotero-tab'",
            "// [multichat-adaptation] zotero 不移植；tab 由 showZotero=false 隐藏，此分支不可达\nconst ZoteroTab = (_props: { hasDoc: boolean; setDropdown: unknown; zoteroNoteFields?: boolean }) => null",
        )
        open(RIB, "w", encoding="utf-8", newline="\n").write(t)

# --- 24. React 18/19 useRef 类型差：upstream 为 React 19（useRef<T|null> 可赋给 LegacyRef），
# MultiChat 为 React 18，ref callback 类型不兼容；rootRef 赋值处加断言 ---
if os.path.isfile(RIB):
    t = open(RIB, encoding="utf-8").read()
    if "ref={collapse.rootRef}" in t:
        t = t.replace(
            "ref={collapse.rootRef}",
            "ref={collapse.rootRef as unknown as import('react').LegacyRef<HTMLDivElement>} // [multichat-adaptation] React18 ref 类型差",
            1,
        )
        open(RIB, "w", encoding="utf-8", newline="\n").write(t)
print("adaptation 23-24 added")


# --- 25. (全量移植后撤销) 引用/邮件/审阅 tab 已恢复——全功能移植阶段不再隐藏 ---
print("adaptation 25 removed: references/mailings/review tabs restored")


# --- 26. UPSTREAM.md 再生成：rmtree 会连它一起删，必须脚本化重建 ---
open(os.path.join(OUT, "UPSTREAM.md"), "w", encoding="utf-8", newline="\n").write("""# genoffice-docs vendor 说明（渲染层编辑器）

上游：https://github.com/genspark-ai/genoffice
commit：2c17f6a8ece77e646853f80fa29e5d12a93d886b（2026-11-27）
许可：Apache-2.0
vendor 时点：2026-11-28（v1 深移植）；2026-11-30 扩展为全功能提取（全量移植阶段）

## 提取方式（可再生成）

本树由 `scripts/extract-genoffice-docs.py` 从上游参考副本按 import 闭包提取生成：

```
python scripts/extract-genoffice-docs.py [上游仓库根] [输出目录]
```

- 默认上游：`D:\\Project\\_genoffice-ref`（genoffice commit 2c17f6a 的完整克隆）
- 默认输出：本目录
- 入口集合：`App.tsx`（编排器依赖闭包种子，本体不复制）、editor/convert.ts、editor/extensions.ts、
  file-actions.ts、components/Ribbon.tsx、editor/paste-text.ts、editor/markdown-paste.ts、editor/image-drop.ts
- 全量移植边界：全 tab（引用/邮件/审阅）+ 导出/打印链 + 分页/导航/批注/修订面板全部保留；
  AI 功能删除（AiPanel/edit-queue/protocol 执行器/grammar/synonyms/control/mcp-bridge/zotero）；
  i18n 裁 zh/en

**禁止直接手工编辑本树**——一切适配必须固化为脚本 postprocess，重跑脚本会覆盖整树。

## 适配清单索引

脚本 postprocess 各项：i18n 裁剪、ipc.ts 类型补全、pkgs/ui 裁剪、hyphen 声明、window.desktop 宽松化、
zotero null 组件、React18 ref 断言、file-actions AI 应用器裁剪（aiDocContentNodes/applyAiDocContent/stripAiChanged）、
grammar/synonyms 模型调用适配等。
""")
print("adaptation 26 added: UPSTREAM.md regenerated")


# ================= 27-33. AI 删除手术（grammar/synonyms/queue-anchors 删除 + 关联清理） =================

def cut_lines(path, predicates, label):
    """删除命中任一谓词的行；谓词为 (line_text) -> bool 列表。返回删除行数。"""
    if not os.path.isfile(path):
        print("WARN missing for", label, path)
        return 0
    lines = open(path, encoding="utf-8").read().split("\n")
    out = []
    cut = 0
    for ln in lines:
        if any(p(ln) for p in predicates):
            cut += 1
            continue
        out.append(ln)
    if cut:
        open(path, "w", encoding="utf-8", newline="\n").write("\n".join(out))
    print("cut", cut, "lines:", label)
    return cut

def cut_block_containing(path, start_pred, label):
    """删除从命中行开始、按花括号配平到闭合的整块（对象属性/JSX 块级删除）。"""
    if not os.path.isfile(path): return 0
    text = open(path, encoding="utf-8").read()
    lines = text.split("\n")
    out = []
    removed = 0
    i = 0
    while i < len(lines):
        if start_pred(lines[i]):
            depth = 0
            seen = False
            j = i
            while j < len(lines):
                for ch in lines[j]:
                    if ch == "{": depth += 1; seen = True
                    elif ch == "}": depth -= 1
                j += 1
                if seen and depth == 0: break
            # 吃掉尾随逗号行尾（对象字面量项）
            removed += j - i
            i = j
            continue
        out.append(lines[i])
        i += 1
    if removed:
        open(path, "w", encoding="utf-8", newline="\n").write("\n".join(out))
    print("cut-block", removed, "lines:", label)
    return removed

# --- 27. grammar 子系统删除：AI 语法检查随 AI 删除 ---
for rel in (os.path.join("editor", "grammar-marks.ts"),):
    fp = os.path.join(OUT, rel)
    if os.path.isfile(fp):
        os.remove(fp)
        print("removed", rel)

EXT = os.path.join(OUT, "editor", "extensions.ts")
cut_lines(EXT, [
    lambda ln: "import { GrammarMarksExtension } from './grammar-marks'" in ln,
    lambda ln: ln.strip() == "GrammarMarksExtension,",
    lambda ln: "import { AiQueueAnchorsExtension } from './ai-queue-anchors'" in ln,
    lambda ln: ln.strip() == "AiQueueAnchorsExtension,",
], "extensions grammar/aiqueue")
for rel in (os.path.join("editor", "ai-queue-anchors.ts"),):
    fp = os.path.join(OUT, rel)
    if os.path.isfile(fp):
        os.remove(fp)
        print("removed", rel)

MC = os.path.join(OUT, "commands", "menu-commands.ts")
cut_lines(MC, [
    lambda ln: "applyGrammarSuggestion, ignoreGrammarFinding" in ln,
    lambda ln: "'tools-hide-grammar':" in ln,
], "menu-commands grammar import/toggle")

# grammar-replace/ignore/dialog 三个命令整块（对象属性，花括号配平）
cut_block_containing(MC, lambda ln: ln.strip().startswith("'grammar-replace':"), "grammar-replace cmd")
cut_block_containing(MC, lambda ln: ln.strip().startswith("'grammar-ignore':"), "grammar-ignore cmd")
cut_block_containing(MC, lambda ln: ln.strip().startswith("'grammar-dialog':"), "grammar-dialog cmd")

# --- 28. SpellingDialog 替换为纯拼写检查模板 ---
# AI 语法检查（模型调用）随 AI 删除整维移除：grammar 相关 state/effect/UI 深嵌在
# 原组件每个分支里，字符串手术不可靠；模板按上游拼写流程语义重写
# （遍历/忽略/加入词典/替换逻辑逐段对应上游非 grammar 分支）。
SD_TEMPLATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor-templates", "SpellingDialog.tsx")
SD = os.path.join(OUT, "components", "SpellingDialog.tsx")
if os.path.isfile(SD_TEMPLATE):
    shutil.copy2(SD_TEMPLATE, SD)
    print("SpellingDialog replaced with spell-only template (postprocess 28)")

# --- 29. ContextMenu：AI 入口整块删除（synonyms 子菜单/Translate 项/grammar 发现区） ---
# synonyms/translate/grammar 全部是模型调用（AI 删除范围）。redact 项保留——它由宿主
# 可选回调 onRedact/onUnredact 驱动，宿主不接线即自动隐藏（redact 本身是文档标记格式而非 AI 功能）。
def cm_cut_balanced(lines, start_idx):
    depth = 0
    started = False
    i = start_idx
    while i < len(lines):
        for ch in lines[i]:
            if ch in "({[":
                depth += 1
                started = True
            elif ch in ")}]":
                depth -= 1
        if started and depth <= 0:
            return i
        i += 1
    raise RuntimeError("unbalanced block in ContextMenu surgery")

def cm_find(lines, pred, desc):
    for i, ln in enumerate(lines):
        if pred(ln):
            return i
    raise RuntimeError("ContextMenu surgery anchor missing: " + desc)

CM = os.path.join(OUT, "components", "ContextMenu.tsx")
if os.path.isfile(CM):
    lines = open(CM, encoding="utf-8").read().split("\n")

    def cut(i, j):
        del lines[i:j + 1]

    # 1. imports（倒序无关：每次重新查找）
    cut(*[cm_find(lines, lambda ln: "import { fetchSynonyms } from '../ai/synonyms'" in ln, "imp synonyms")] * 2)
    cut(*[cm_find(lines, lambda ln: "grammarFindingAt" in ln and "import" in ln, "imp grammarFindingAt")] * 2)
    # 2. grammar 查找行
    i = cm_find(lines, lambda ln: "grammarFindingAt(editor.state" in ln, "grammar const")
    cut(i, i)
    # 3. lookup/synonym 计算链整块：从 "Word looks up" 注释行到 "const synonyms = ..." 行
    # （连续的 lookup/lookupText/synonymText/synonymReply 状态+effect+归一化，一次性删除）
    i = cm_find(lines, lambda ln: "Word looks up and translates" in ln, "lookup chain start")
    j = cm_find(lines, lambda ln: re.match(r"\s*const synonyms = synonymReply", ln) is not None, "synonyms const")
    assert j > i, "synonyms chain anchors inverted"
    cut(i, j)
    # 4. grammar JSX 区块（{grammar && ( ...配平）
    i = cm_find(lines, lambda ln: re.match(r"\s*\{grammar && \($", ln) is not None, "grammar JSX")
    cut(i, cm_cut_balanced(lines, i))
    # 5. synonyms 菜单项 + 子菜单块
    i = cm_find(lines, lambda ln: ln.strip().startswith("{item(t('appSynonyms')"), "synonyms item")
    cut(i, cm_cut_balanced(lines, i))
    i = cm_find(lines, lambda ln: "submenu === 'synonyms'" in ln, "synonyms submenu")
    cut(i, cm_cut_balanced(lines, i))
    # 6. Translate 菜单项（{item(`${t('appTranslate')}…` 所在 item 块配平删除）
    i = cm_find(lines, lambda ln: "appTranslate" in ln, "translate item")
    while i > 0 and not lines[i].strip().startswith("{item("):
        i -= 1
    cut(i, cm_cut_balanced(lines, i))
    # 7. 由此变空的 {!onPicture && !inTable && ( 容器块（sep + 空 wrap div）：
    # 直接定位"下一行即 </div> 的空 wrap"，向上回溯容器起点后配平删除
    empty_wrap = None
    for k, ln in enumerate(lines):
        if "ctx-item-wrap" in ln and "onMouseLeave" in ln and lines[k + 1].strip() == "</div>":
            empty_wrap = k
            break
    if empty_wrap is not None:
        start = empty_wrap
        while start > 0 and not lines[start].strip().startswith("{!onPicture && !inTable"):
            start -= 1
        if lines[start].strip().startswith("{!onPicture && !inTable"):
            end = cm_cut_balanced(lines, start)
            del lines[start:end + 1]
        else:
            print("WARN: empty synonyms/translate container start not found, left in place")

    open(CM, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
    print("ContextMenu AI entries excised (postprocess 29), lines:", len(lines))

# --- 30. AiAskPopover 删除（AI 功能本体） ---
AAP = os.path.join(OUT, "components", "AiAskPopover.tsx")
if os.path.isfile(AAP):
    os.remove(AAP)
    print("removed AiAskPopover.tsx")

print("adaptations 27-30 added")


# ================= 31-36. 全量移植编译适配 =================

# --- 31. ipc.ts：全量移植需要的类型补全（文件菜单/打印/模板/属性/导出 Markdown） ---
IPC = os.path.join(OUT, "docs-shared", "shared", "ipc.ts")
if os.path.isfile(IPC):
    t = open(IPC, encoding="utf-8").read()
    # MarkdownImage 上游形状是 {name, src}——修正 adaptation 17 的早期猜测形状
    t = t.replace("""export interface MarkdownImage {
  name: string
  mime: string
  base64: string
}""", """export interface MarkdownImage {
  /** file name inside the media folder */
  name: string
  /** data: URL or lazy docx-media URL the main process resolves */
  src: string
}""")
    additions = """
/** Markdown 导出引用图片的目录占位符：写盘时替换为真实 <file>_files 文件夹 */
export const MARKDOWN_MEDIA_DIR_TOKEN = '__genoffice_media__'

export type DocMoveResult =
  { ok: true; path: string } | { ok: false; error: 'missing' | 'badName' | 'exists' | 'failed' }

export interface TemplateEntry {
  /** file name inside the templates folder */
  name: string
  /** the preview picture the template carries, as a data URL */
  thumbnail?: string
}

export type PrintDuplex = 'simplex' | 'longEdge' | 'shortEdge'

export interface PrintPaper {
  widthTwips: number
  heightTwips: number
}

export interface PrinterInfo {
  name: string
  displayName: string
}

export interface DocFileInfo {
  path: string
  sizeBytes: number
  createdMs: number
  modifiedMs: number
}
"""
    if "PrintDuplex" not in t:
        open(IPC, "w", encoding="utf-8", newline="\n").write(t + additions)
        print("ipc.ts types added (postprocess 31)")

# --- 32. commands.ts：AI 删除的命令从注册表移除（grammar 族/translate 族/synonym-replace） ---
CMDS = os.path.join(OUT, "docs-shared", "shared", "commands.ts")
if os.path.isfile(CMDS):
    cut_lines(CMDS, [
        lambda ln: "'tools-hide-grammar':" in ln,
        lambda ln: "'tools-translate-selection':" in ln,
        lambda ln: "'tools-translate-document':" in ln,
        lambda ln: "'tools-thesaurus':" in ln,
        lambda ln: "'synonym-replace':" in ln,
        lambda ln: "'grammar-replace':" in ln,
        lambda ln: "'grammar-ignore':" in ln,
        lambda ln: "'grammar-dialog':" in ln,
    ], "commands.ts AI command ids")

# --- 32b. menu-state.ts/shortcuts.ts：AI 命令的启用状态与快捷键条目同步删除 ---
MS = os.path.join(OUT, "commands", "menu-state.ts")
if os.path.isfile(MS):
    cut_lines(MS, [
        lambda ln: "'tools-translate-selection'," in ln,
        lambda ln: "'tools-translate-document'," in ln,
        lambda ln: "'tools-thesaurus'," in ln,
        lambda ln: "'synonym-replace'," in ln,
        lambda ln: "'grammar-replace'," in ln,
        lambda ln: "'grammar-ignore'," in ln,
        lambda ln: "'grammar-dialog'," in ln,
    ], "menu-state AI command refs")
    t = open(MS, encoding="utf-8").read()
    # grammarHidden 状态字段与 tools-hide-grammar 勾选项随 grammar 子系统删除
    t = re.sub(r"\n\s*/\*\* the grammar marks of the last check are not drawn \*/\n\s*grammarHidden: boolean\n", "\n", t)
    t = re.sub(r"\n\s*if \(input\.grammarHidden\) checked\.push\('tools-hide-grammar'\)\n", "\n", t)
    open(MS, "w", encoding="utf-8", newline="\n").write(t)

SC = os.path.join(OUT, "shortcuts.ts")
if os.path.isfile(SC):
    cut_lines(SC, [
        lambda ln: "'tools-thesaurus'" in ln,
        lambda ln: "'tools-translate-selection'" in ln,
        lambda ln: "'tools-translate-document'" in ln,
    ], "shortcuts AI entries")

# --- 33. menu-commands.ts：AI 命令处理器（translate/synonym/ai-preset/thesaurus）配平删除 ---
MC = os.path.join(OUT, "commands", "menu-commands.ts")
if os.path.isfile(MC):
    def mc_cut_command(key):
        """删除 'key': (...) => { ... }, 整个对象属性（花括号配平+逗号收尾）"""
        lines = open(MC, encoding="utf-8").read().split("\n")
        start = None
        for k, ln in enumerate(lines):
            if ln.strip().startswith("'" + key + "':"):
                start = k
                break
        if start is None:
            print("WARN command not found:", key)
            return False
        depth = 0
        started = False
        end = start
        while end < len(lines):
            for ch in lines[end]:
                if ch == "{":
                    depth += 1
                    started = True
                elif ch == "}":
                    depth -= 1
            if started and depth == 0:
                break
            end += 1
        # 闭合行 "}," 或 "}" 都在 end；属性结束于该行
        del lines[start:end + 1]
        open(MC, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
        return True

    for key in ("synonym-replace", "ai-preset", "tools-thesaurus", "tools-translate-selection", "tools-translate-document"):
        if mc_cut_command(key):
            print("command excised:", key)
    t = open(MC, encoding="utf-8").read()
    # 宿主接口的 AI 方法签名（thesaurus/translate/aiPreset）——宿主不实现，接口同步删除
    t = re.sub(r"\n\s*/\*\* asks the AI for synonyms[^*]*\*/\n\s*thesaurus\(\): void\n", "\n", t)
    t = re.sub(r"\n\s*/\*\* has the AI translate[^*]*\*/\n\s*translate\(scope: 'selection' \| 'document'\): void\n", "\n", t)
    t = re.sub(r"\n\s*/\*\* opens the AI panel and runs the instruction at once \*/\n\s*aiPreset\(instruction: string\): void\n", "\n", t)
    # checkSpelling 的 grammarAt 参数随 grammar 删除收窄为无参
    t = t.replace(
        "/** Word's Spelling and Grammar dialog; with a grammar finding's id it opens at that finding and checks nothing anew */\n  checkSpelling(grammarAt?: string): void",
        "/** Word's Spelling dialog */\n  checkSpelling(): void",
    )
    open(MC, "w", encoding="utf-8", newline="\n").write(t)
    print("menu-commands AI interface members excised (postprocess 33)")

# --- 34. headless-export.ts 删除：外部控制面的无头导出通道（vendored 内无消费方） ---
HE = os.path.join(OUT, "headless-export.ts")
if os.path.isfile(HE):
    os.remove(HE)
    print("removed headless-export.ts (postprocess 34)")

# --- 35. React 18 类型差与宽松桥 implicit-any 修复 ---
# 35a. PaginationPreview inert 属性：@types/react 18 无 inert 声明（React 19 起）；
# 运行时 React DOM 对未知布尔属性原样透传为 HTML inert 属性
PV = os.path.join(OUT, "components", "PaginationPreview.tsx")
if os.path.isfile(PV):
    t = open(PV, encoding="utf-8").read()
    if re.search(r"^\s+inert\s*$", t, re.M):
        # @types/react 18 无 inert 属性声明（React DOM 19 起透传）；改用展开对象绕开 JSX 属性校验，
        # 运行时 React 对未知属性名原样写入 DOM（HTML inert 生效）
        t = re.sub(r"^(\s+)inert\s*$",
                   r"\1{...{ inert: '' } as object} // [multichat-adaptation] React18 类型无 inert（HTML 属性运行时透传）",
                   t, count=1, flags=re.M)
        open(PV, "w", encoding="utf-8", newline="\n").write(t)
        print("PaginationPreview inert adapted (postprocess 35a)")

# 35b. RedactDialog ref nullability（同 adaptation 24 的 React18 ref 类型差）
RD = os.path.join(OUT, "editor", "RedactDialog.tsx")
if os.path.isfile(RD):
    t = open(RD, encoding="utf-8").read()
    changed = False
    if "ref={field.inputRef}" in t:
        t = t.replace("ref={field.inputRef}", "ref={field.inputRef as unknown as import('react').LegacyRef<HTMLInputElement>} // [multichat-adaptation] React18 ref 类型差", 1)
        changed = True
    if changed:
        open(RD, "w", encoding="utf-8", newline="\n").write(t)
        print("RedactDialog ref adapted (postprocess 35b)")

# 35c. 宽松桥（desktop:any）下的 implicit-any 回调参数注解
IMPLICIT_FIXES = {
    os.path.join("components", "MenuDialogs.tsx"): [
        (".then((list) => {\n        if (!live) return\n        setTemplates(list)",
         ".then((list: TemplateEntry[]) => {\n        if (!live) return\n        setTemplates(list)"),
    ],
    os.path.join("components", "PrintDialog.tsx"): [
        (".then((list) => {\n        if (alive) setPrinters(list)\n      })",
         ".then((list: PrinterInfo[]) => {\n        if (alive) setPrinters(list)\n      })"),
    ],
    os.path.join("components", "CustomizeKeyboardDialog.tsx"): [
        (".then((entries) => live && setCatalog(entries))",
         ".then((entries: Array<{ id: string; label: string }>) => live && setCatalog(entries as never))"),
    ],
    os.path.join("components", "ShortcutsDialog.tsx"): [],
    os.path.join("editor", "paste-link.ts"): [
        ("onLinkSourceMark((token) => {", "onLinkSourceMark((token: unknown) => {"),
    ],
}
for rel, subs in IMPLICIT_FIXES.items():
    fp = os.path.join(OUT, rel)
    if not os.path.isfile(fp) or not subs:
        continue
    t = open(fp, encoding="utf-8").read()
    changed = False
    for old, new in subs:
        if old in t:
            t = t.replace(old, new, 1)
            changed = True
        else:
            print("WARN implicit-fix anchor missing:", rel, old[:60])
    if changed:
        open(fp, "w", encoding="utf-8", newline="\n").write(t)
        print("implicit-any fixes applied:", rel)

print("adaptations 31-35 added")


# ================= 36-39. Ribbon/审阅 tab 的 AI 组与命令手术 =================

def cut_braces_block(lines, start_idx):
    """从 start_idx 行开始花括号配平（忽略圆括号），返回闭合行索引。
    用于 JSX/对象 顶层块。调用方保证块内无字符串字面量跨行括号。"""
    depth = 0
    started = False
    i = start_idx
    while i < len(lines):
        # 剥离行内字符串内容以降低误配平概率（保守：单双引号成对即跳过）
        ln = lines[i]
        j = 0
        scrubbed = []
        quote = None
        while j < len(ln):
            ch = ln[j]
            if quote:
                if ch == quote and (j == 0 or ln[j - 1] != "\\"):
                    quote = None
            elif ch in ("'", '"', "`"):
                quote = ch
            else:
                scrubbed.append(ch)
            j += 1
        for ch in "".join(scrubbed):
            if ch == "{":
                depth += 1
                started = True
            elif ch == "}":
                depth -= 1
        if started and depth == 0:
            return i
        i += 1
    raise RuntimeError("unbalanced braces block")

# --- 36. commands.ts/menu-state/shortcuts/ribbon-controls/keybindings：ai-preset/ai-proofread/thesaurus 条目删除 ---
CMDS = os.path.join(OUT, "docs-shared", "shared", "commands.ts")
if os.path.isfile(CMDS):
    cut_lines(CMDS, [
        lambda ln: "'ai-preset':" in ln,
        lambda ln: "'ai-proofread':" in ln,
    ], "commands.ts ai-preset/ai-proofread")
MS = os.path.join(OUT, "commands", "menu-state.ts")
if os.path.isfile(MS):
    cut_lines(MS, [lambda ln: "'ai-proofread'," in ln], "menu-state ai-proofread")
SC = os.path.join(OUT, "shortcuts.ts")
if os.path.isfile(SC):
    cut_lines(SC, [lambda ln: "'ai-proofread'" in ln], "shortcuts ai-proofread")
RC = os.path.join(OUT, "commands", "ribbon-controls.ts")
if os.path.isfile(RC):
    cut_lines(RC, [lambda ln: "'tools-thesaurus':" in ln], "ribbon-controls thesaurus")
KB = os.path.join(OUT, "keybindings.ts")
if os.path.isfile(KB):
    cut_lines(KB, [lambda ln: ln.strip() == "'tools-thesaurus',"], "keybindings thesaurus")

# --- 37. menu-commands.ts：ai-proofread 处理器 + aiProofread 宿主接口删除 ---
MC = os.path.join(OUT, "commands", "menu-commands.ts")
if os.path.isfile(MC):
    lines = open(MC, encoding="utf-8").read().split("\n")
    start = None
    for k, ln in enumerate(lines):
        if ln.strip().startswith("'ai-proofread':"):
            start = k
            break
    if start is not None:
        end = cut_braces_block(lines, start)
        del lines[start:end + 1]
        open(MC, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
        print("menu-commands ai-proofread excised")
    t = open(MC, encoding="utf-8").read()
    t = re.sub(r"\n\s*/\*\*[^*]*AI[^*]*\*/\n\s*aiProofread\(\): void\n", "\n", t)
    if "aiProofread():" in t:
        t = re.sub(r"\n\s*aiProofread\(\): void\n", "\n", t)
    open(MC, "w", encoding="utf-8", newline="\n").write(t)

# --- 38. Ribbon.tsx：Genspark AI 组整块删除（转换/导出组保留） ---
RIB = os.path.join(OUT, "components", "Ribbon.tsx")
if os.path.isfile(RIB):
    lines = open(RIB, encoding="utf-8").read().split("\n")
    # 组起点：Genspark AI 注释行 { /* ---- Genspark AI ... */ }
    start = None
    for k, ln in enumerate(lines):
        if "Genspark AI (first slot" in ln:
            start = k
            break
    if start is not None:
        # 组尾：label 行 <div className="ribbon-group-label">Genspark AI</div> 后的 </div>
        label = None
        for k in range(start, len(lines)):
            if 'ribbon-group-label">Genspark AI<' in lines[k]:
                label = k
                break
        assert label is not None, "Genspark label not found"
        # 组的收尾 </div> 是 label 后一行
        end = label + 1
        assert lines[end].strip() == "</div>", "Genspark group end drifted: " + lines[end]
        # 吃掉紧随其后的空行 + ribbon-sep 分隔符块（若存在）
        tail = end + 1
        consumed_sep = False
        while tail < len(lines) and lines[tail].strip() == "":
            tail += 1
        if tail < len(lines) and lines[tail].strip() == '<div className="ribbon-sep" />':
            consumed_sep = True
            tail += 1
            while tail < len(lines) and lines[tail].strip() == "":
                tail += 1
        del lines[start:tail]
        open(RIB, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
        print("Ribbon Genspark AI group excised (postprocess 38), sep:", consumed_sep)
    else:
        print("WARN: Genspark AI group anchor not found")

    # ReviewTab 的 onAiPreset prop 传递行删除
    lines = open(RIB, encoding="utf-8").read().split("\n")
    out = [ln for ln in lines if "onAiPreset={(text) => runCommand('ai-preset', text)}" not in ln]
    if len(out) != len(lines):
        open(RIB, "w", encoding="utf-8", newline="\n").write("\n".join(out))
        print("Ribbon onAiPreset pass-through excised")

# --- 39. ribbon-tabs.tsx：审阅 tab 的 AI 控件删除（Editor 校对按钮/Translate 下拉/AI 批注/AI 修订按钮） ---
RT = os.path.join(OUT, "components", "ribbon-tabs.tsx")
if os.path.isfile(RT):
    lines = open(RT, encoding="utf-8").read().split("\n")

    def rt_cut_button_containing(needle, desc):
        """删除包含 needle 的 <button ...>...</button> 整块（向上找 <button 起点，按 < >标签配平）"""
        idx = None
        for k, ln in enumerate(lines):
            if needle in ln:
                idx = k
                break
        if idx is None:
            print("WARN ribbon-tabs anchor missing:", desc)
            return False
        # 向上找该 button 的起始行（缩进比 needle 行小的 <button 行）
        start = idx
        while start > 0 and "<button" not in lines[start]:
            start -= 1
        assert "<button" in lines[start], "button start not found for " + desc
        # 标签配平：<button> 到 </button>
        depth = 0
        end = start
        while end < len(lines):
            depth += lines[end].count("<button") - lines[end].count("</button>")
            if depth == 0 and "</button>" in lines[end]:
                break
            end += 1
        assert end < len(lines), "button end not found for " + desc
        del lines[start:end + 1]
        print("ribbon-tabs excised:", desc)
        return True

    # 39a. Editor（AI 校对）大按钮：data-tip 含 ribbonEditorTip
    rt_cut_button_containing("ribbonEditorTip", "AI editor proofread button")
    # 39b. AI 批注按钮：ribbonAiCommentsTip
    rt_cut_button_containing("ribbonAiCommentsTip", "AI comments button")
    # 39c. AI 修订按钮：ribbonAiRevisionsTip
    rt_cut_button_containing("ribbonAiRevisionsTip", "AI revisions button")
    # 39d. Translate 下拉：ribbonTranslateTip 所在 rb-split-wrap 容器
    idx = None
    for k, ln in enumerate(lines):
        if "ribbonTranslateTip" in ln:
            idx = k
            break
    if idx is not None:
        start = idx
        while start > 0 and 'className="rb-split-wrap"' not in lines[start]:
            start -= 1
        assert 'rb-split-wrap' in lines[start], "translate split-wrap start not found"
        # 容器 div 配平（按标签深度跟踪 div）
        depth = 0
        end = start
        started = False
        while end < len(lines):
            ln = lines[end]
            depth += len(re.findall(r"<div[\s>]", ln)) - len(re.findall(r"</div>", ln))
            if "<div" in ln:
                started = True
            if started and depth == 0:
                break
            end += 1
        assert end < len(lines), "translate split-wrap end not found"
        del lines[start:end + 1]
        print("ribbon-tabs excised: translate dropdown")

    # 39e. onAiPreset prop：接口字段/解构/confirmAiRewrite 帮助函数/AI_REWRITE_ACK_KEY
    out = []
    skip_next_type_line = False
    for ln in lines:
        if ln.strip() == "onAiPreset: (instruction: string) => void":
            continue
        if re.match(r"^\s*onAiPreset,\s*$", ln):
            continue
        out.append(ln)
    lines = out
    txt = "\n".join(lines)
    # confirmAiRewrite/hasRangeSelection 帮助函数删除（若无残留引用）
    if "onAiPreset" not in txt:
        txt = re.sub(
            r"\n\s*// With a range selection the rewrite scopes to the selection[^\n]*\n\s*const hasRangeSelection = \(\) => ![^\n]*\n",
            "\n",
            txt,
        )
        m = re.search(r"\n(\s*)const confirmAiRewrite = \(\) => \{[\s\S]*?\n\s*\}\n", txt)
        if m:
            txt = txt[: m.start()] + "\n" + txt[m.end():]
        txt = re.sub(
            r"\n/\*\* One-time \"AI rewrites the whole document\" acknowledgement \*/\nexport const AI_REWRITE_ACK_KEY = 'docs-ai-rewrite-ack'\n",
            "\n",
            txt,
        )
    open(RT, "w", encoding="utf-8", newline="\n").write(txt)
    print("ribbon-tabs AI controls excised (postprocess 39)")

# --- 39z. ribbon-tabs thesaurus 按钮删除（AI 词典是模型调用） ---
RT = os.path.join(OUT, "components", "ribbon-tabs.tsx")
if os.path.isfile(RT):
    txt = open(RT, encoding="utf-8").read()
    txt = txt.replace(
        """            <RbCommand cmd="tools-thesaurus" look="small">
              <IconBook size={14} />
            </RbCommand>
""",
        "",
    )
    open(RT, "w", encoding="utf-8", newline="\n").write(txt)
    print("ribbon-tabs thesaurus button excised (postprocess 39z)")

# --- 39y. ShortcutsDialog entries implicit-any 注解 ---
SD2 = os.path.join(OUT, "components", "ShortcutsDialog.tsx")
if os.path.isfile(SD2):
    t = open(SD2, encoding="utf-8").read()
    if ".then((entries) => live && setCatalog(entries))" in t:
        t = t.replace(
            ".then((entries) => live && setCatalog(entries))",
            ".then((entries: MenuCatalogEntry[]) => live && setCatalog(entries))",
            1,
        )
        open(SD2, "w", encoding="utf-8", newline="\n").write(t)
        print("ShortcutsDialog entries annotated (postprocess 39y)")

print("adaptations 36-39 added")


# --- 40. ai/doc-seen.ts：markDocSeen/carryDocSeen 簿记提取为独立共享模块 ---
# tools.ts 已排除（AI 执行器），但文档基线簿记是纯编辑机制（pending-sections 与
# 分相装载流依赖同一 WeakMap）；file-actions 的 adaptation-14 内联副本统一改引此模块。
DS = os.path.join(OUT, "ai", "doc-seen.ts")
os.makedirs(os.path.dirname(DS), exist_ok=True)
open(DS, "w", encoding="utf-8", newline="\n").write("""// [multichat-adaptation] 提取自上游 ai/tools.ts 的文档基线簿记（纯编辑机制，无 AI 依赖）。
// 上游 tools.ts 已排除（AI 执行器）；pending-sections 的分相装载流与本模块共享同一 WeakMap。
import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

const docBaseline = new WeakMap<Editor, ProseMirrorNode>()

export function markDocSeen(editor: Editor): void {
  docBaseline.set(editor, editor.state.doc)
}

/** A streamed load tail is not a user edit: appending at the end keeps every block index valid. */
export function carryDocSeen(editor: Editor, before: ProseMirrorNode): void {
  if (docBaseline.get(editor) === before) docBaseline.set(editor, editor.state.doc)
}
""")

# 40a. pending-sections 的 tools 导入改指 doc-seen
PS = os.path.join(OUT, "ai", "pending-sections.ts")
if os.path.isfile(PS):
    t = open(PS, encoding="utf-8").read()
    t = t.replace("import { markDocSeen } from './tools'", "import { markDocSeen } from './doc-seen' // [multichat-adaptation] tools 已排除，簿记在 doc-seen")
    open(PS, "w", encoding="utf-8", newline="\n").write(t)
    print("pending-sections re-pointed to doc-seen (postprocess 40a)")

# 40b. file-actions 的 adaptation-14 内联 carryDocSeen 副本移除，统一引 doc-seen
FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    t = open(FA, encoding="utf-8").read()
    inlined = re.search(
        r"// \[multichat\] carryDocSeen 内联[\s\S]*?function carryDocSeen\(editor: Editor, before: ProseMirrorNode\): void \{\n  if \(docBaseline\.get\(editor\) === before\) docBaseline\.set\(editor, editor\.state\.doc\)\n\}\n",
        t,
    )
    if inlined:
        t = t.replace(inlined.group(0), "import { carryDocSeen } from './ai/doc-seen'\n")
        t = re.sub(r"type ProseMirrorNode = import\('@tiptap/pm/model'\)\.Node\n", "", t)
        # 原位替换即可——上游该 import 本来就是独立的单行顶层 import，
        # 替换后的 import 语句落在同一位置完全合法
        open(FA, "w", encoding="utf-8", newline="\n").write(t)
        print("file-actions carryDocSeen unified to doc-seen (postprocess 40b)")

print("adaptation 40 added")


# --- 41. 宿主共生接口清理：AI 面板联动的全面剔除 + workbench 文件身份语义 ---
# file-actions：AI 面板重挂载/开合联动移除；Save As 在 workbench 落到原位保存
FA = os.path.join(OUT, "file-actions.ts")
if os.path.isfile(FA):
    t = open(FA, encoding="utf-8").read()
    t = t.replace("  setShowAi: (show: boolean) => void\n", "", 1)
    t = t.replace("  setAiPanelKey: Dispatch<SetStateAction<number>>\n", "", 1)
    t = t.replace("    ctx.setAiPanelKey((k) => k + 1)\n", "", 2)
    t = t.replace("    // same rule as the first render, so the \"open in new documents\" setting holds for Cmd+N too\n    ctx.setShowAi(aiPanelInitiallyOpen('aidocs.showAi'))\n", "", 1)
    t = t.replace("    ctx.setShowAi(aiPanelInitiallyOpen('aidocs.showAi'))\n", "", 1)
    t = t.replace("// [multichat] 无 AI 面板\nfunction aiPanelInitiallyOpen(_storageKey: string): boolean { return false }\n\n", "", 1)
    # adaptation-14 的 aiPanelInitiallyOpen 内联 shim 已无消费方，一并移除
    old_branch = "    } else if (saveAs || !savedPath) {"
    if old_branch in t:
        t = t.replace(old_branch, """    } else if ((saveAs && !doc.filePath) || !savedPath) {
      // [multichat-adaptation] workbench 文档身份固定于当前文件：Save As 不进此分支，
      // 落到下方的原位保存（导出副本走独立导出管线，不在保存路径上改名换址）""", 1)
    open(FA, "w", encoding="utf-8", newline="\n").write(t)
    print("file-actions host-integration cleaned (postprocess 41a)")

# menu-commands：AI 命令条目与接口成员移除
MC = os.path.join(OUT, "commands", "menu-commands.ts")
if os.path.isfile(MC):
    t = open(MC, encoding="utf-8").read()
    t = t.replace("  nameWithAi(): void\n", "", 1)
    t = t.replace("  toggleAi(): void\n", "", 1)
    t = t.replace("  /** draws the grammar marks of the last check, or stops drawing them; the findings are kept */\n  toggleGrammarMarks(): void\n", "", 1)
    t = t.replace("  'name-with-ai': (host) => host.nameWithAi(),\n", "", 1)
    t = t.replace("  'toggle-ai': (host) => host.toggleAi(),\n", "", 1)
    open(MC, "w", encoding="utf-8", newline="\n").write(t)
    print("menu-commands AI entries removed (postprocess 41b)")

# commands.ts：命令 id 移除
CD = os.path.join(OUT, "docs-shared", "shared", "commands.ts")
if os.path.isfile(CD):
    t = open(CD, encoding="utf-8").read()
    t = t.replace("  'name-with-ai': {},\n", "", 1)
    t = t.replace("  'toggle-ai': { menuKey: 'menuAiSidebar', toggle: true },\n", "", 1)
    open(CD, "w", encoding="utf-8", newline="\n").write(t)
    print("commands.ts AI ids removed (postprocess 41c)")

# menu-state：aiSidebar/toggle-ai/grammarHidden 字段移除（AI 侧栏与语法标记 UI 均已删）
MS = os.path.join(OUT, "commands", "menu-state.ts")
if os.path.isfile(MS):
    t = open(MS, encoding="utf-8").read()
    t = t.replace("  aiSidebar: boolean\n", "", 1)
    t = t.replace("  if (input.aiSidebar) checked.push('toggle-ai')\n", "", 1)
    t = t.replace("  'toggle-ai',\n", "", 1)
    # grammarHidden 上游存在：hide-grammar 命令删除后同步移除
    t = t.replace("  grammarHidden: boolean\n", "", 1)
    t = t.replace("  if (input.grammarHidden) checked.push('tools-hide-grammar')\n", "", 1)
    open(MS, "w", encoding="utf-8", newline="\n").write(t)
    print("menu-state cleaned (postprocess 41d)")

# ribbon-controls：toggle-ai 控件与 showAi 视图态移除
RC = os.path.join(OUT, "commands", "ribbon-controls.ts")
if os.path.isfile(RC):
    t = open(RC, encoding="utf-8").read()
    t = t.replace("  'toggle-ai': { tip: 'aiOpenAssistant' },\n", "", 1)
    t = t.replace("  showAi: boolean\n", "", 1)
    t = t.replace("    case 'toggle-ai':\n      return view.showAi\n", "", 1)
    open(RC, "w", encoding="utf-8", newline="\n").write(t)
    print("ribbon-controls cleaned (postprocess 41e)")

# Ribbon.tsx：showAi/onNameWithAi/aiEntry + AI 命名/文件菜单 Open/Save As 按钮移除
RB = os.path.join(OUT, "components", "Ribbon.tsx")
if os.path.isfile(RB):
    t = open(RB, encoding="utf-8").read()
    t = t.replace("  /** File ▸ Name with AI…: ask the model for a name and offer it in the dialog */\n  onNameWithAi: () => void\n  showAi: boolean\n", "", 1)
    t = t.replace("  onNameWithAi,\n", "", 1)
    t = re.sub(r"^\s+showAi,\n", "", t, count=3, flags=re.M)
    t = t.replace("  const aiEntry = useRibbonCommand('toggle-ai')\n", "", 1)
    m = re.search(r'[ \t]*<button\n[ \t]*className="qa-name-with-ai"[\s\S]*?</button>\n', t)
    if m:
        t = t[:m.start()] + t[m.end():]
    m = re.search(r"[ \t]*<button\n[ \t]*disabled=\{!hasDoc\}\n[ \t]*onClick=\{\(\) => \{\n[ \t]*setDropdown\(null\)\n[ \t]*onSaveAs\(\)\n[ \t]*\}\}\n[ \t]*>\n[ \t]*\{t\('ribbonSaveAs'\)\}[\s\S]*?</button>\n", t)
    if m:
        t = t[:m.start()] + t[m.end():]
    m = re.search(r"[ \t]*<button\n[ \t]*onClick=\{\(\) => \{\n[ \t]*setDropdown\(null\)\n[ \t]*onOpen\(\)\n[ \t]*\}\}\n[ \t]*>\n[ \t]*\{t\('ribbonOpen'\)\}[^\n]*\n[ \t]*</button>\n", t)
    if m:
        t = t[:m.start()] + t[m.end():]
    open(RB, "w", encoding="utf-8", newline="\n").write(t)
    print("Ribbon cleaned (postprocess 41f)")

# doc-keymaps：thesaurus 菜单键位标题（命令已删）
DK = os.path.join(OUT, "doc-keymaps.ts")
if os.path.isfile(DK):
    t = open(DK, encoding="utf-8").read()
    t = t.replace("  'tools-thesaurus': 'ToolsThesaurus',\n", "", 1)
    open(DK, "w", encoding="utf-8", newline="\n").write(t)
    print("doc-keymaps cleaned (postprocess 41g)")

print("adaptation 41 added")

# --- 42. CSS 宿主共生：全局规则收敛到 .app 作用域 + workbench 打印藏 chrome ---
ST = os.path.join(OUT, "styles.css")
if os.path.isfile(ST):
    t = open(ST, encoding="utf-8").read()
    t = t.replace(":root {\n  --word-blue: #185abd;", ".app {\n  --word-blue: #185abd;", 1)
    t = t.replace(":root,\n.page-dark .doc-textbox-filled {", ".app,\n.page-dark .doc-textbox-filled {", 1)
    t = t.replace("* {\n  box-sizing: border-box;\n}", ".app,\n.app * {\n  box-sizing: border-box;\n}", 1)
    t = t.replace("byte-identical */\n:root {\n  --ui-cjk: 'PingFang SC', 'Microsoft YaHei';\n}", "byte-identical\n * [multichat] :root 收敛为 .app：vendor 树嵌入 workbench 宿主，不污染全局 */\n.app {\n  --ui-cjk: 'PingFang SC', 'Microsoft YaHei';\n}", 1)
    t = t.replace(":root:lang(ja) {", ":root:lang(ja) .app, .app:lang(ja) {", 1)
    t = t.replace(":root:lang(ko) {", ":root:lang(ko) .app, .app:lang(ko) {", 1)
    t = t.replace(":root:lang(zh-TW) {", ":root:lang(zh-TW) .app, .app:lang(zh-TW) {", 1)
    old_global = """html,
body,
#root {
  height: 100%;
  margin: 0;
}

body {
  font-family:
    'Segoe UI',
    -apple-system,
    BlinkMacSystemFont,
    var(--ui-cjk),
    sans-serif;
  color: var(--text);
  background: var(--chrome-bg);
  font-size: 13px;
  -webkit-font-smoothing: antialiased;
  /* The document itself never scrolls: a too-wide ribbon (or any other
     overflowing chrome) must scroll inside its own container, not drag the
     whole page sideways. */
  overflow: hidden;
}"""
    new_global = """/* [multichat] html/body/#root 全局规则收敛为 .app 自身（宿主 workbench 拥有文档流） */
.app {
  margin: 0;
  font-family:
    'Segoe UI',
    -apple-system,
    BlinkMacSystemFont,
    var(--ui-cjk),
    sans-serif;
  color: var(--text);
  background: var(--chrome-bg);
  font-size: 13px;
  -webkit-font-smoothing: antialiased;
  /* The document itself never scrolls: a too-wide ribbon (or any other
     overflowing chrome) must scroll inside its own container, not drag the
     whole page sideways. */
  overflow: hidden;
}"""
    if old_global in t:
        t = t.replace(old_global, new_global, 1)
    t = t.replace("button {\n  font-family: inherit;\n}", ".app button,\n.app textarea,\n.app input {\n  font-family: inherit;\n}", 1)
    print_anchor = """  .ribbon,
  .status-bar,
  .ai-dock,
  .nav-pane,
  .paste-chip,
  .ai-ask-pop,
  .ruler,
  .ruler-bar,
  .vruler-bar,
  .find-panel {
    display: none !important;
  }"""
    if print_anchor in t and "body *:not(:has(.app))" not in t:
        t = t.replace(print_anchor, print_anchor + """

  /* [multichat] workbench 宿主共存：打印输出只含文档。既不是编辑器祖先、也不是编辑器
     内部内容的元素全部退场；透传祖先容器只作布局通道（背景/描边清空）。 */
  body *:not(:has(.app)):not(.app):not(.app *) {
    display: none !important;
  }
  body *:not(.app):not(.app *) {
    background: transparent !important;
    border-color: transparent !important;
    box-shadow: none !important;
  }""", 1)
    open(ST, "w", encoding="utf-8", newline="\n").write(t)
    print("styles.css scoped (postprocess 42a)")

TK = os.path.join(OUT, "pkgs", "ui", "tokens.css")
if os.path.isfile(TK):
    t = open(TK, encoding="utf-8").read()
    t = t.replace(":root {\n  /* Interface scale", "/* [multichat] :root 收敛为 .app：vendor 树嵌入 workbench 宿主 */\n.app {\n  /* Interface scale", 1)
    t = t.replace("\n[data-theme='dark'] {", "\n.app[data-theme='dark'], [data-theme='dark'] .app {", 1)
    t = t.replace(":root:not([data-theme='light']):not([data-theme='dark']) {", ".app:not([data-theme='light']):not([data-theme='dark']) {", 1)
    open(TK, "w", encoding="utf-8", newline="\n").write(t)
    print("tokens.css scoped (postprocess 42b)")

print("adaptation 42 added")

# --- 43. ribbon-tabs「切换窗口」链删除：workbench 无多窗口/tab 模型，桥 listDocsTabs 恒 []，
# 点击展开的是空白菜单（静默死端）。连锁移除专用 state/hook/import；split view 保留（真实功能）。
RT = os.path.join(OUT, "components", "ribbon-tabs.tsx")
if os.path.isfile(RT):
    txt = open(RT, encoding="utf-8").read()
    txt = txt.replace(
        """  const [winMenuOpen, setWinMenuOpen] = useState(false)
  const [windows, setWindows] = useState<DocsTabInfo[]>([])
  /** wrap holding both the switch-tabs trigger and its menu */
  const winMenuRef = useRef<HTMLDivElement>(null)

  const toggleWinMenu = async () => {
    if (!winMenuOpen) setWindows(await window.desktop.listDocsTabs())
    setWinMenuOpen((v) => !v)
  }

  // presses inside the wrap (trigger + menu) are handled by their own onClick;
  // anything else — including window blur / shell chrome presses — closes it
  useDismissablePopover(winMenuOpen, () => setWinMenuOpen(false), {
    inside: () => [winMenuRef.current],
  })

""",
        "",
    )
    txt = txt.replace(
        """          <div className="rb-split-wrap" ref={winMenuRef}>
            <button
              className="rb-big"
              data-tip={t('ribbonSwitchTabsTip')}
              onClick={() => void toggleWinMenu()}
            >
              <span className="rb-big-icon">
                <IconSwitchWindows size={BIG} />
                <IconCaret />
              </span>
              <span>{t('ribbonSwitchTabs')}</span>
            </button>
            {winMenuOpen && (
              <div className="layout-menu align-right">
                {windows.map((w) => (
                  <button
                    key={w.id}
                    onClick={() => {
                      void window.desktop.focusDocsTab(w.id)
                      setWinMenuOpen(false)
                    }}
                  >
                    {w.focused ? '✓ ' : ''}
                    {w.title || 'GenOffice Docs'}
                  </button>
                ))}
              </div>
            )}
          </div>
""",
        "",
    )
    txt = txt.replace("  IconSwitchWindows,\n", "", 1)
    txt = txt.replace("import type { DocsTabInfo } from '../docs-shared/shared/ipc'\n", "", 1)
    txt = txt.replace("  useDismissablePopover,\n", "", 1)
    # useState/useRef 在文件中仅此一处消费：整行 import 一并移除
    txt = txt.replace("import { useRef, useState } from 'react'\n", "", 1)
    # 同组多窗口模型死按钮一并清理：新建标签/全部重排/合并所有窗口的桥均为 inert，
    # 点击无任何效果。split view（拆分）是真实功能，保留。
    txt = txt.replace(
        """          <button
            className="rb-big"
            data-tip={t('ribbonNewTabTip')}
            onClick={() => runCommand('new-window')}
          >
            <span className="rb-big-icon">
              <IconNewWindow size={BIG} />
            </span>
            <span>{t('ribbonNewTab')}</span>
          </button>
          <RbCommand cmd="view-arrange-all" look="big">
            <IconArrangeAll size={BIG} />
          </RbCommand>
          <RbCommand cmd="view-merge-windows" look="big">
            <IconMergeWindows size={BIG} />
          </RbCommand>
""",
        "",
    )
    txt = txt.replace("  IconNewWindow,\n", "", 1)
    txt = txt.replace("  IconArrangeAll,\n", "", 1)
    txt = txt.replace("  IconMergeWindows,\n", "", 1)
    open(RT, "w", encoding="utf-8", newline="\n").write(txt)
    print("ribbon-tabs switch-windows chain excised (postprocess 43)")

print("adaptation 43 added")

# --- 44. 邮件合并整链删除（用户决策：邮件功能全部砍掉） ---
# Mailings ribbon tab、MailMergePanel、RecipientDialogs、merge-preview extension、
# mail-merge/ 目录（recipients/rules/range/layout/output/label-sheet/template）整链移除；
# 连锁清理命令 id、menu-state 置灰输入、ribbon-controls、快捷键、ipc 类型。
# labelTableIndex 判定逻辑内联进 file-actions：settings.xml 的 w:mailMerge 标签主文档类型
# 仍需往返保真（与创建/更新标签的功能性 UI 无关）。
PP44 = {
    'commands/menu-commands.ts': [
        ('updateLabels import', "import { updateLabels } from '../mail-merge/label-sheet'\n", ''),
        ('recipients helper', "/** the recipient dialogs work on a list: without one, the list is asked for first */\nconst recipients =\n  (dialog: 'recipients' | 'filterRecipients' | 'findRecipient'): Handler =>\n  (host) => {\n    if (!host.hasDoc) return\n    if (host.hasMergeSource) host.openDialog(dialog)\n    else host.pickMergeDataSource()\n  }\n\n", ''),
        ('insert-merge-field', "  'insert-merge-field': (host) => {\n    if (formatTarget(host)) host.showMergeFields()\n  },\n", ''),
        ('mailings-update-labels', "  'mailings-update-labels': (host) => {\n    if (host.editor && host.hasDoc && host.editor.isEditable) updateLabels(host.editor)\n  },\n", ''),
        ('mailings-rules', "  'mailings-rules': inserting((_, rule, host) => {\n    const plain = Object.entries(PLAIN_RULES).find(([name]) => name === rule)?.[1]\n    if (plain) return host.insertField(plain)\n    const asked = MERGE_RULES.find((r) => r === rule)\n    if (!asked) return\n    if (host.hasMergeSource || !ruleNeedsList(asked)) host.openRuleDialog(asked)\n    else host.pickMergeDataSource()\n  }),\n", ''),
        ('mailings-select-recipients', "  'mailings-select-recipients': (host) => {\n    if (host.hasDoc) host.pickMergeDataSource()\n  },\n  'mailings-edit-recipients': recipients('recipients'),\n  // with no list yet there is nothing to preview: ask for one, as the other list commands do\n  'mailings-preview-results': (host) => {\n    if (!host.hasDoc) return\n    if (host.hasMergeSource) host.toggleMergePreview()\n    else host.pickMergeDataSource()\n  },\n  'mailings-filter-recipients': recipients('filterRecipients'),\n  'mailings-find-recipient': recipients('findRecipient'),\n", ''),
        ('mailings-finish-merge', "  // the merge panel on one document of every record, Word's Edit Individual Documents\n  'mailings-finish-merge': (host) => {\n    if (host.hasDoc) host.openMailMerge(host.labelMainDocument ? 'labels' : 'single')\n  },\n", ''),
        ('mailings-start+envelopes+labels', "  'mailings-start': (host) => {\n    if (host.hasDoc) host.openMailMerge(host.labelMainDocument ? 'labels' : 'perRecord')\n  },\n  'tools-envelopes': (host) => {\n    if (host.hasDoc) host.openMailMerge('envelopes')\n  },\n  'tools-labels': (host) => {\n    if (host.hasDoc) host.openMailMerge('labels')\n  },\n", ''),
        ('iface pickMergeDataSource', "  /** opens the file dialog for the mail merge recipient list */\n  pickMergeDataSource(): void\n  /** the merge fields show the current recipient's values, or their names again */\n  toggleMergePreview(): void\n", ''),
        ('iface openRuleDialog+hasMergeSource', '  /** asks for the condition of a Skip Record If or If…Then…Else rule */\n  openRuleDialog(rule: MergeRule): void\n  /** a recipient list has been picked */\n  hasMergeSource: boolean\n', ''),
        ('iface showMergeFields', '  /** the Mailings tab with the list of merge fields open; nothing without a recipient list */\n  showMergeFields(): void\n', ''),
        ('iface openMailMerge+labelMainDocument', '  /** the mail merge panel, on the kind of output asked for */\n  openMailMerge(mode: MergeOutputMode): void\n  /** the file says it is a labels main document (settings.xml w:mailMerge) */\n  labelMainDocument: boolean\n', ''),
        ('merge rules import', "import { MERGE_RULES, PLAIN_RULES, ruleNeedsList, type MergeRule } from '../mail-merge/rules'\n", ''),
        ('MergeOutputMode import', "import type { MergeOutputMode } from '../docs-shared/shared/ipc'\n", ''),
        ('dialog recipients union', "      | 'recipients'\n      | 'filterRecipients'\n      | 'findRecipient'\n", ''),
    ],
    'docs-shared/shared/commands.ts': [
        ('mailings ids', "  'mailings-start': {},\n  'mailings-select-recipients': {},\n  'mailings-edit-recipients': {},\n  'mailings-filter-recipients': {},\n  'mailings-rules': {},\n  'mailings-update-labels': {},\n  'mailings-preview-results': {},\n  'mailings-find-recipient': {},\n  'mailings-finish-merge': {},\n", ''),
        ('insert-merge-field id', "  'insert-merge-field': {},\n", ''),
        ('tools envelopes+labels ids', "  'tools-envelopes': { menuKey: 'menuEnvelopes' },\n  'tools-labels': { menuKey: 'menuLabels' },\n", ''),
    ],
    'commands/menu-state.ts': [
        ('iface hasMergeSource', '  /** a mail-merge recipient list is attached */\n  hasMergeSource: boolean\n', ''),
        ('iface labelSheet', '  /** the document is a sheet of mail-merge labels */\n  labelSheet: boolean\n', ''),
        ('edits mailings 1', "  'mailings-start',\n  'mailings-select-recipients',\n  'mailings-edit-recipients',\n", ''),
        ('edits mailings 2', "  'mailings-filter-recipients',\n  'mailings-find-recipient',\n", ''),
        ('edits finish-merge', "  'mailings-finish-merge',\n", ''),
        ('edits envelopes+labels', "  'tools-envelopes',\n  'tools-labels',\n", ''),
        ('edits update-labels', "  'mailings-update-labels',\n", ''),
        ('edits rules', "  'mailings-rules',\n", ''),
        ('NEEDS_MERGE_SOURCE set', "/** work on the recipient list, so Word greys them until one is attached */\nconst NEEDS_MERGE_SOURCE: ReadonlySet<CommandId> = new Set([\n  'mailings-edit-recipients',\n  'mailings-filter-recipients',\n  'mailings-find-recipient',\n  'mailings-rules',\n  'mailings-preview-results',\n  'mailings-finish-merge',\n])\n\n", ''),
        ('pick labelSheet', "  | 'labelSheet'\n", ''),
        ('pick hasMergeSource', "  | 'hasMergeSource'\n", ''),
        ('offByDocument labelSheet', "    (!input.labelSheet && id === 'mailings-update-labels') ||\n", ''),
        ('offByDocument merge source', '    (!input.hasMergeSource && NEEDS_MERGE_SOURCE.has(id)) ||\n', ''),
    ],
    'commands/ribbon-controls.ts': [
        ('envelopes+labels', "  'tools-envelopes': { tip: 'ribbonEnvelopes', caption: 'ribbonEnvelopes' },\n  'tools-labels': { tip: 'ribbonLabels', caption: 'ribbonLabels' },\n", ''),
        ('mailings blocks', "  'mailings-select-recipients': {\n    tip: 'ribbonSelectRecipients',\n    caption: 'ribbonSelectRecipients',\n  },\n  'mailings-edit-recipients': {\n    tip: 'ribbonEditRecipientList',\n    caption: 'ribbonEditRecipientList',\n  },\n  'mailings-filter-recipients': {\n    tip: 'ribbonFilterRecipients',\n    caption: 'ribbonFilterRecipients',\n  },\n  'mailings-rules': { tip: 'ribbonRules', caption: 'ribbonRules' },\n  'mailings-update-labels': { tip: 'ribbonUpdateLabels', caption: 'ribbonUpdateLabels' },\n  'mailings-preview-results': { tip: 'ribbonPreviewResults', caption: 'ribbonPreviewResults' },\n  'mailings-find-recipient': { tip: 'ribbonFindRecipient', caption: 'ribbonFindRecipient' },\n  'mailings-finish-merge': { tip: 'ribbonFinishMerge', caption: 'ribbonFinishMerge' },\n", ''),
        ('view mergePreview', '  mergePreview: boolean\n', ''),
        ('view hasMergeSource', '  hasMergeSource: boolean\n', ''),
        ('pressed case', "    case 'mailings-preview-results':\n      return view.mergePreview\n", ''),
    ],
    'components/Ribbon.tsx': [
        ('MergeDataSource import', "import type { MergeDataSource } from '../docs-shared/shared/ipc'\n", ''),
        ('MergeRange import', "import type { MergeRange } from '../mail-merge/range'\n", ''),
        ('MailingsTab import', '  MailingsTab,\n', ''),
        ('mergePreview prop', '  /** Mailings > Preview Results is on (its button shows pressed) */\n  mergePreview?: boolean\n', ''),
        ('mergeSource props', '  /** Mailings: the data source the user picked, null when there is none yet */\n  mergeSource: MergeDataSource | null\n  /** Mailings: the record the preview shows */\n  mergeRecordIndex: number\n  onMergeRecordIndex: (index: number | ((index: number) => number)) => void\n  mergeRange: MergeRange\n  onMergeRange: (range: MergeRange) => void\n', ''),
        ('mac tab list', "? ['home', 'insert', 'draw', 'design', 'layout', 'references', 'mailings', 'review', 'view']", "? ['home', 'insert', 'draw', 'design', 'layout', 'references', 'review', 'view']"),
        ('win tab list', "        'references',\n        'mailings',\n        'review',", "        'references',\n        'review',"),
        ('tab label', "  mailings: 'ribbonTabMailings',\n", ''),
        ('destructure merge', '  mergeSource,\n  mergeRecordIndex,\n  onMergeRecordIndex,\n  mergeRange,\n  onMergeRange,\n', ''),
        ('mailings branch', "        ) : tab === 'mailings' ? (\n          <MailingsTab\n            hasDoc={canEdit}\n            dropdown={dropdown}\n            setDropdown={setDropdown}\n            source={mergeSource}\n            recordIndex={mergeRecordIndex}\n            onRecordIndex={onMergeRecordIndex}\n            range={mergeRange}\n            onRange={onMergeRange}\n          />\n", ''),
        ('rwc destructure mergePreview', '    mergePreview,\n', ''),
        ('rwc destructure mergeSource', '    mergeSource,\n', ''),
        ('rwc hasMergeSource const', '  const hasMergeSource = !!mergeSource\n', ''),
        ('rwc view mergePreview', '        mergePreview: !!mergePreview,\n', ''),
        ('rwc view hasMergeSource', '        hasMergeSource,\n', ''),
        ('rwc dep mergePreview', '    mergePreview,\n', ''),
        ('rwc dep hasMergeSource', '      hasMergeSource,\n', ''),
    ],
    'components/ribbon-tabs.tsx': [
        ('MailingsTab re-export', "export { MailingsTab } from './ribbon-mailings-tab'\n", ''),
    ],
    'components/ribbon-command.tsx': [
        ('labelSheet feed', '      labelSheet: format.labelSheet,\n', ''),
        ('hasMergeSource feed', '      hasMergeSource: view.hasMergeSource,\n', ''),
    ],
    'components/ribbon-format-state.ts': [
        ('hasLabelSheet import', "import { hasLabelSheet } from '../mail-merge/label-sheet'\n", ''),
        ('iface labelSheet', '  /** the body holds a mail-merge label table (Update Labels has something to update) */\n  labelSheet: boolean\n', ''),
        ('default labelSheet', '  labelSheet: false,\n', ''),
        ('labelSheetOf cached', 'const labelSheetOf = cachedByDoc(hasLabelSheet)\n\n', ''),
        ('compute labelSheet', '    labelSheet: labelSheetOf(editor.state.doc),\n', ''),
    ],
    'editor/extensions.ts': [
        ('merge-preview import', "import { MergePreviewExtension } from './merge-preview'\n", ''),
        ('merge-preview register', '  MergePreviewExtension,\n', ''),
    ],
    'shortcuts.ts': [
        ('merge-field shortcut', "  word('merge-field', 'insert-merge-field', 'insert', 'ribbonMailingsInsertField', '⌃⇧F'),\n", ''),
        ('edit-recipients shortcut', "  word('edit-recipients', 'mailings-edit-recipients', 'review', 'ribbonEditRecipientList', '⌃⇧E'),\n", ''),
        ('finish-merge shortcut', "  word('finish-merge', 'mailings-finish-merge', 'review', 'ribbonFinishMerge', '⌃⇧N'),\n", ''),
    ],
    'docs-shared/shared/ipc.ts': [
        ('MergeDataSource', 'export interface MergeDataSource {\n  path: string\n  name: string\n  fields: string[]\n  records: Record<string, string>[]\n}\n\n', ''),
        ('MergeOutputMode', "export type MergeOutputMode = 'single' | 'perRecord' | 'labels' | 'envelopes'\n\n", ''),
    ],
    'file-actions.ts': [
        ('labelTableIndex inline', "import { labelTableIndex } from './mail-merge/label-sheet'\n", "// [multichat-adaptation] 邮件合并已删；labelTableIndex 原在 mail-merge/label-sheet.ts，\n// 此处内联其判定逻辑——settings.xml 的 w:mailMerge 标签主文档类型仍需往返保真\nconst NEXT_RE = /^\\s*NEXT\\s*$/i\n\nconst isNext = (node: PmNode): boolean =>\n  node.type === 'text' &&\n  (node.marks ?? []).some(\n    (m) => m.type === 'instrField' && NEXT_RE.test(String(m.attrs?.instr ?? '')),\n  )\n\nconst hasNext = (node: PmNode): boolean => isNext(node) || (node.content ?? []).some(hasNext)\n\n/** the cells that carry labels: as wide as the first one (gutter cells and gutter rows are not) */\nfunction labelCells(table: PmNode): PmNode[] {\n  const cells = (table.content ?? []).flatMap((row) => row.content ?? [])\n  const width = (cell: PmNode) => (cell.attrs?.colwidth as number[] | null | undefined)?.[0] ?? null\n  const first = cells.find((cell) => Number(cell.attrs?.colspan ?? 1) === 1)\n  if (!first) return []\n  const w = width(first)\n  return cells.filter(\n    (cell) =>\n      Number(cell.attrs?.colspan ?? 1) === 1 &&\n      (w === null || width(cell) === null || Math.abs((width(cell) as number) - w) <= 2),\n  )\n}\n\n/** index of the body's label table: the first table with a NEXT field past its first label */\nfunction labelTableIndex(doc: PmNode): number {\n  return (doc.content ?? []).findIndex(\n    (block) => block.type === 'docTable' && labelCells(block).slice(1).some(hasNext),\n  )\n}\n"),
    ],
}
for _rel, _subs in PP44.items():
    _fp = os.path.join(OUT, *_rel.split('/'))
    if not os.path.isfile(_fp):
        print('WARN pp44 file missing:', _rel)
        continue
    _t = open(_fp, encoding='utf-8').read()
    _missed = []
    for _label, _old, _new in _subs:
        if _old in _t:
            _t = _t.replace(_old, _new, 1)
        else:
            _missed.append(_label)
    if _missed:
        print('WARN pp44 anchors missing:', _rel, _missed)
    open(_fp, 'w', encoding='utf-8', newline='\n').write(_t)

for _rel in ('components/ribbon-mailings-tab.tsx', 'components/MailMergePanel.tsx', 'components/RecipientDialogs.tsx', 'editor/merge-preview.ts'):
    _fp = os.path.join(OUT, *_rel.split('/'))
    if os.path.isfile(_fp):
        os.remove(_fp)
_mm = os.path.join(OUT, 'mail-merge')
if os.path.isdir(_mm):
    shutil.rmtree(_mm)
print('mail merge chain excised (postprocess 44)')

# --- 45. 重叠 UI 入口删除（统一 UI 语义裁决） ---
# a. ribbon 右上角「编辑▾」三态 docMode 下拉：与宿主预览/编辑 pills 功能重叠；
#    viewing 档位即只读切换（host readOnly 已覆盖），editing/reviewing 是修订开关
#    （审阅 tab 的修订按钮仍在）；其 viewing 触达的 readMode 会改变页面渲染形态
#    （隐藏页边距/编辑痕），与「统一表面」语义冲突——整链删除（postprocess 45a）。
# b. 开始 tab 首位的「转换」组：与文件菜单的导出项逐项相同（同一 convertItems
#    节点渲染两处）——删除 home 组，文件菜单导出入口保留（45b）。
# c. 视图 tab「阅读模式」大按钮（45c）与状态栏阅读模式按钮（shell 宿主侧处理）：
#    readMode 渲染形态与统一表面冲突。
RB = os.path.join(OUT, "components", "Ribbon.tsx")
if os.path.isfile(RB):
    t = open(RB, encoding="utf-8").read()
    t = t.replace("""          <div className="mode-menu-wrap">
            <button
              type="button"
              className={`ribbon-mode-btn ${dropdown === 'docMode' ? 'open' : ''}`}
              disabled={!hasDoc}
              onClick={() => setDropdown((v) => (v === 'docMode' ? null : 'docMode'))}
            >
              <span className="ribbon-mode-text">{t(DOC_MODE_KEYS[docMode])}</span>
              <span className="ribbon-mode-caret">▾</span>
            </button>
            {dropdown === 'docMode' && (
              <div data-rb-panel="" className="file-menu mode-menu">
                {(['editing', 'reviewing', 'viewing'] as const).map((m) => (
                  <button
                    key={m}
                    // Editing needs the recorder off (impossible under forced track changes);
                    // Reviewing records changes, so it needs an editable document
                    disabled={
                      m === 'editing'
                        ? !fs.editable || trackChangesForced
                        : m === 'reviewing'
                          ? !fs.editable
                          : false
                    }
                    onClick={() => {
                      setDropdown(null)
                      applyDocMode(m)
                    }}
                  >
                    <span className="mode-menu-check">{docMode === m ? '✓' : ''}</span>
                    {t(DOC_MODE_KEYS[m])}
                  </button>
                ))}
              </div>
            )}
          </div>
""", "", 1)
    t = t.replace("""  const docMode = docModeOf(readMode, trackChanges)
  const applyDocMode = (m: DocMode) => {
    if (m === 'viewing') {
      onReadMode(true)
      return
    }
    if (readMode) onReadMode(false)
    if (m === 'reviewing') {
      if (!trackChanges) onTrackChanges(true)
    } else if (trackChanges && !trackChangesForced) {
      onTrackChanges(false)
    }
  }
""", "", 1)
    t = t.replace("""const DOC_MODE_KEYS = {
  editing: 'ribbonModeEditing',
  reviewing: 'ribbonModeReviewing',
  viewing: 'ribbonModeViewing',
} as const

""", "", 1)
    t = t.replace("""            <div className="ribbon-group" data-tight="1000">
              <div className="ribbon-group-items">
                <div className="rb-split-wrap">
                  <button
                    className={`rb-big${dropdown === 'convert' ? ' active' : ''}`}
                    disabled={!hasDoc}
                    data-tip={t('ribbonConvertTip')}
                    aria-expanded={dropdown === 'convert'}
                    onClick={() => setDropdown((v) => (v === 'convert' ? null : 'convert'))}
                  >
                    <span className="rb-big-icon">
                      <IconConvert size={22} />
                      <IconCaret />
                    </span>
                    <span>{t('ribbonConvert')}</span>
                  </button>
                  {dropdown === 'convert' && (
                    <div data-rb-panel="" className="spacing-menu paste-menu" role="menu">
                      {convertItems}
                    </div>
                  )}
                </div>
              </div>
              <div className="ribbon-group-label">{t('ribbonConvert')}</div>
            </div>

            <div className="ribbon-sep" />

""", "", 1)
    open(RB, "w", encoding="utf-8", newline="\n").write(t)
    print("Ribbon docMode dropdown + convert group excised (postprocess 45ab)")

RT = os.path.join(OUT, "components", "ribbon-tabs.tsx")
if os.path.isfile(RT):
    t = open(RT, encoding="utf-8").read()
    t = t.replace("""          <button
            className={`rb-big ${readMode ? 'active' : ''}`}
            disabled={!hasDoc}
            data-tip={t('ribbonReadModeTip')}
            onClick={() => runCommand('read-mode')}
          >
            <span className="rb-big-icon">
              <IconReadMode size={BIG} />
            </span>
            <span>{t('ribbonReadMode')}</span>
          </button>
""", "", 1)
    open(RT, "w", encoding="utf-8", newline="\n").write(t)
    print("ribbon-tabs read-mode button excised (postprocess 45c)")

print("adaptation 45 added")

# --- 46. 标签行 UI 微调（用户标注截图裁决） ---
# a. ribbon 标签行右上角「显示批注▾ + trailingActions」簇原被 .ribbon-tabs-spacer
#    推到最右端：spacer 移到簇后，簇紧贴「视图」tab（末位 tab）。
# b. 视图 tab 竖排三按钮列（标尺/网格线/导航窗格、整页/多页/页宽）溢出：
#    宿主全局 line-height 24px 使 .rb-small 高达 30px，3×30+2×2=94px 超出 ribbon
#    items 区（组标签隐藏后可用高恰为 68px）。压缩后 3×20+2×1=62px 内收。
RB = os.path.join(OUT, "components", "Ribbon.tsx")
if os.path.isfile(RB):
    t = open(RB, encoding="utf-8").read()
    old_cluster = """        <span className="ribbon-tabs-spacer" />
        <div className="ribbon-mode-cluster">
"""
    new_cluster = """        <div className="ribbon-mode-cluster">
"""
    if old_cluster in t:
        t = t.replace(old_cluster, new_cluster, 1)
        old_tail = """        {trailingActions}
      </div>

      <div className="ribbon-body" data-ribbon-body="" ref={bodyRef}>
"""
        new_tail = """        {/* [multichat-adaptation] spacer 移到簇后：批注/模式簇紧贴「视图」tab，不再推到最右端 */}
        {trailingActions}
        <span className="ribbon-tabs-spacer" />
      </div>

      <div className="ribbon-body" data-ribbon-body="" ref={bodyRef}>
"""
        if old_tail in t:
            t = t.replace(old_tail, new_tail, 1)
        else:
            print("WARN pp46a trailingActions anchor missing")
    else:
        print("WARN pp46a spacer-cluster anchor missing")
    open(RB, "w", encoding="utf-8", newline="\n").write(t)
    print("Ribbon tab-row cluster repositioned (postprocess 46a)")

ST = os.path.join(OUT, "styles.css")
if os.path.isfile(ST):
    t = open(ST, encoding="utf-8").read()
    rb_pair_anchor = """/* Word: two controls share the band's height where three would crowd it */
.rb-col.rb-pair {
  justify-content: center;
  gap: 6px;
}
"""
    rb_compact = rb_pair_anchor + """
/* [multichat-adaptation] 竖排三按钮列压缩：宿主全局 line-height 24px 使 .rb-small
   高达 30px，3×30+2×2=94px 溢出 ribbon items 区（组标签隐藏后可用高恰为 68px）。
   压 line-height/纵向 padding/gap 后 3×20+2×1=62px 内收。 */
.rb-col:not(.rb-pair):not(.rb-col-wide) {
  gap: 1px;
}

.rb-col:not(.rb-pair):not(.rb-col-wide) > .rb-small {
  padding: 1px 8px;
  line-height: 18px;
}
"""
    if rb_pair_anchor in t:
        t = t.replace(rb_pair_anchor, rb_compact, 1)
    else:
        print("WARN pp46b rb-pair anchor missing")
    cluster_anchor = """.ribbon-mode-cluster {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-right: 6px;
}
"""
    cluster_new = """.ribbon-mode-cluster {
  display: flex;
  align-items: center;
  gap: 4px;
  /* [multichat-adaptation] 簇紧贴末位 tab 后需拉开视觉分组间距（tab 行 gap 仅 2px） */
  margin-left: 16px;
  margin-right: 6px;
}
"""
    if cluster_anchor in t:
        t = t.replace(cluster_anchor, cluster_new, 1)
    else:
        print("WARN pp46c cluster anchor missing")
    open(ST, "w", encoding="utf-8", newline="\n").write(t)
    print("styles.css vertical 3-stack compacted (postprocess 46b)")

print("adaptation 46 added")

# --- 47. 统一右键菜单扩展 + 标签行重构 + 折叠按钮 + 窄面板布局（workbench 宿主适配） ---
# 背景：宿主右键菜单统一为 vendor 菜单（AI 条目作为宿主注入区），标签行需要右侧控件
# （批注簇/宿主 pills/折叠按钮）在任意窄面板下常驻可达。手工修改会随重跑脚本丢失，
# 因此全部固化为下列变换。

# 47a. context-menu-model.ts: CtxEntry 增加宿主注入通道（onRun 直调 + sparkle 徽章）
CM = os.path.join(OUT, "components", "context-menu-model.ts")
if os.path.isfile(CM):
    t = open(CM, encoding="utf-8").read()
    anchor = """  children?: CtxEntry[]
}
export type CtxRow = CtxEntry | 'sep'
"""
    repl = """  children?: CtxEntry[]
  // [multichat-adaptation] 宿主注入条目的直接回调（command 表之外的宿主动作，如选区发 AI）
  onRun?: () => void
  // [multichat-adaptation] AI 类条目加闪烁徽章（沿用 vendor copilot-badge 视觉语言）
  sparkle?: boolean
}
export type CtxRow = CtxEntry | 'sep'
"""
    if anchor in t and "onRun?: () => void" not in t:
        t = t.replace(anchor, repl, 1)
    else:
        print("WARN pp47a CtxEntry anchor missing")
    open(CM, "w", encoding="utf-8", newline="\n").write(t)
    print("context-menu-model host rows extended (postprocess 47a)")

# 47b. ContextMenu.tsx: extraRows prop + onRun/sparkle 渲染
CX = os.path.join(OUT, "components", "ContextMenu.tsx")
if os.path.isfile(CX):
    t = open(CX, encoding="utf-8").read()
    a_props = """  /** comment thread under the pointer (Word: Reply / Delete / Resolve stay listed, greyed off a comment) */
  comment?: CommentTarget | null
}
"""
    r_props = """  /** comment thread under the pointer (Word: Reply / Delete / Resolve stay listed, greyed off a comment) */
  comment?: CommentTarget | null
  // [multichat-adaptation] 宿主注入的附加条目区（如选区发 AI），渲染在剪贴板段之后；
  // 宿主自行决定内容与置灰，传 undefined/空数组即完全不渲染
  extraRows?: CtxRow[]
}
"""
    if a_props in t and "extraRows?: CtxRow[]" not in t:
        t = t.replace(a_props, r_props, 1)
    else:
        print("WARN pp47b props anchor missing")
    a_destr = """  revisions,
  comment,
}: EditorContextMenuProps) {
"""
    r_destr = """  revisions,
  comment,
  extraRows,
}: EditorContextMenuProps) {
"""
    if a_destr in t and "  extraRows,\n" not in t:
        t = t.replace(a_destr, r_destr, 1)
    else:
        print("WARN pp47b destructure anchor missing")
    a_click = """      onClick={row.command ? run(() => onCommand(row.command!, row.payload)) : undefined}
    >
      <span className="ctx-label">
        {row.label ?? (row.labelKey ? t(row.labelKey) : '')}
        {row.ellipsis ? '…' : ''}
      </span>
      {submenuKey && <span className="ctx-arrow">›</span>}
"""
    r_click = """      onClick={
        row.onRun
          ? run(row.onRun)
          : row.command
            ? run(() => onCommand(row.command!, row.payload))
            : undefined
      }
    >
      <span className="ctx-label">
        {row.label ?? (row.labelKey ? t(row.labelKey) : '')}
        {row.ellipsis ? '…' : ''}
      </span>
      {row.sparkle && (
        <span className="copilot-badge copilot-badge-menu">
          <IconSparkle size={10} />
        </span>
      )}
      {submenuKey && <span className="ctx-arrow">›</span>}
"""
    if a_click in t and "row.onRun" not in t:
        t = t.replace(a_click, r_click, 1)
    else:
        print("WARN pp47b entry-click anchor missing")
    a_section = """        !headingFold &&
        item(t('appPasteSpecial'), {
          disabled: !canEdit,
          onClick: run(() => onCommand('edit-paste-special')),
        })}
      {!onPicture && headingFold && (
"""
    r_section = """        !headingFold &&
        item(t('appPasteSpecial'), {
          disabled: !canEdit,
          onClick: run(() => onCommand('edit-paste-special')),
        })}
      {/* [multichat-adaptation] 宿主附加条目区（选区发 AI 等），图片专属菜单不适用 */}
      {!onPicture && extraRows && extraRows.length > 0 && (
        <>
          <div className="ctx-sep" />
          {rows(extraRows)}
        </>
      )}
      {!onPicture && headingFold && (
"""
    if a_section in t and "extraRows.length" not in t:
        t = t.replace(a_section, r_section, 1)
    else:
        print("WARN pp47b extraRows section anchor missing")
    open(CX, "w", encoding="utf-8", newline="\n").write(t)
    print("ContextMenu host extra rows wired (postprocess 47b)")

# 47c. Ribbon.tsx: 标签行重构（滚动条带 + 右固定区）+ 常驻折叠按钮
RB2 = os.path.join(OUT, "components", "Ribbon.tsx")
if os.path.isfile(RB2):
    t = open(RB2, encoding="utf-8").read()
    a_imp = """  useRibbonCollapse,
  useScrollWindow,
} from '@genoffice/ui'
"""
    r_imp = """  useRibbonCollapse,
  useScrollWindow,
  RIBBON_TOGGLE_SHORTCUT,
} from '@genoffice/ui'
"""
    if a_imp in t and "RIBBON_TOGGLE_SHORTCUT" not in t:
        t = t.replace(a_imp, r_imp, 1)
    else:
        print("WARN pp47c import anchor missing")
    a_open = """      <div
        className={`ribbon-tabs ${IN_TAB ? '' : IS_MAC ? 'ribbon-tabs-mac' : 'ribbon-tabs-win'}`}
        onDoubleClick={collapse.onTabsDoubleClick}
      >
        {!IS_MAC && (
"""
    r_open = """      <div
        className={`ribbon-tabs ${IN_TAB ? '' : IS_MAC ? 'ribbon-tabs-mac' : 'ribbon-tabs-win'}`}
        onDoubleClick={collapse.onTabsDoubleClick}
      >
        {/* [multichat-adaptation] 滚动条带/固定区分区：宿主编辑器面板可任意窄，
            右侧控件（批注簇/宿主 pills/折叠按钮）必须始终可达——它们钉在滚动区外，
            溢出时只有 tab 区横向滚动。 */}
        <div className="ribbon-tabs-strip">
        {!IS_MAC && (
"""
    if a_open in t and "ribbon-tabs-strip" not in t:
        t = t.replace(a_open, r_open, 1)
    else:
        print("WARN pp47c strip-open anchor missing")
    # pp46a 已把 spacer 移到簇后；pp47c 再把 spacer 挪进条带末尾（tab 之后），
    # trailingActions/折叠按钮钉在条带外，并在行尾插入常驻折叠按钮。
    a_tail = """          ))}
        <div className="ribbon-mode-cluster">
"""
    r_tail = """          ))}
          <span className="ribbon-tabs-spacer" />
        </div>
        <div className="ribbon-mode-cluster">
"""
    if a_tail in t and "<span className=\"ribbon-tabs-spacer\" />\n        </div>\n        <div className=\"ribbon-mode-cluster\">" not in t:
        t = t.replace(a_tail, r_tail, 1)
    else:
        print("WARN pp47c strip-close anchor missing")
    a_end = """        {/* [multichat-adaptation] spacer 移到簇后：批注/模式簇紧贴「视图」tab，不再推到最右端 */}
        {trailingActions}
        <span className="ribbon-tabs-spacer" />
      </div>

      <div className="ribbon-body" data-ribbon-body="" ref={bodyRef}>
"""
    r_end = """        {/* [multichat-adaptation] 右侧固定区：批注簇/宿主 pills/折叠按钮钉在滚动条带外 */}
        {trailingActions}
        {/* [multichat-adaptation] Word 式折叠按钮：常驻标签行右端，折叠/展开双向可见。
            内置 RibbonCollapseButton 只在展开态出现且锚定 band 角落，标签行布局下不可达。 */}
        <button
          type="button"
          className="ribbon-collapse-btn ribbon-collapse-tabrow"
          data-tip={`${collapse.collapsed ? t('ribbonExpand') : t('ribbonCollapse')} (${RIBBON_TOGGLE_SHORTCUT})`}
          aria-label={collapse.collapsed ? t('ribbonExpand') : t('ribbonCollapse')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={collapse.toggle}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            {collapse.collapsed ? (
              <path
                d="M2.5 4.5 6 8l3.5-3.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : (
              <path
                d="M2.5 7.5 6 4l3.5 3.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </button>
      </div>

      <div className="ribbon-body" data-ribbon-body="" ref={bodyRef}>
"""
    if a_end in t and "ribbon-collapse-tabrow" not in t:
        t = t.replace(a_end, r_end, 1)
    else:
        print("WARN pp47c collapse-button anchor missing")
    open(RB2, "w", encoding="utf-8", newline="\n").write(t)
    print("Ribbon tab-strip restructure + collapse button (postprocess 47c)")

# 47d. styles.css: 条带样式 + flex-shrink 规则 + 标签行 padding 0 + 折叠按钮流内覆盖
ST2 = os.path.join(OUT, "styles.css")
if os.path.isfile(ST2):
    t = open(ST2, encoding="utf-8").read()
    a_tabs = """.ribbon-tabs {
  display: flex;
  align-items: center;
  /* same tab-row metrics as PowerPoint's ribbon (slides app): 5px top inset,
     no bottom padding — the active tab's underline sits on the row's edge */
  padding: 5px 10px 0;
  gap: 2px;
  /* the title-bar row was removed; the tab row doubles as the frameless-window drag area */
  -webkit-app-region: drag;
  user-select: none;
}
"""
    r_tabs = """.ribbon-tabs {
  display: flex;
  align-items: center;
  /* same tab-row metrics as PowerPoint's ribbon (slides app): 5px top inset,
     no bottom padding — the active tab's underline sits on the row's edge */
  padding: 5px 10px 0;
  gap: 2px;
  /* the title-bar row was removed; the tab row doubles as the frameless-window drag area */
  -webkit-app-region: drag;
  user-select: none;
  /* [multichat-adaptation] 宿主编辑器面板可任意窄（自由工作台分栏）：tab 可被压缩到
     min-content 宽度后 CJK 标签逐字换行，把行高撑成两行并溢出窗口。子项禁止压缩，
     横向滚动兜在条带子容器上，spacer 最小 0 让折叠按钮始终可达。 */
  flex-wrap: nowrap;
}

/* [multichat-adaptation] 滚动条带：只包 tab 区（文件/quickActions/各 tab），溢出时
   横向滚动；右侧固定区（批注簇/宿主 pills/折叠按钮）在条带外常驻。 */
.ribbon-tabs-strip {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1 1 0;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  align-self: stretch;
}

.ribbon-tabs-strip::-webkit-scrollbar {
  display: none;
}

.ribbon-tabs-strip > *:not(.ribbon-tabs-spacer),
.ribbon-tabs > *:not(.ribbon-tabs-strip) {
  flex-shrink: 0;
}

.ribbon-tabs-spacer {
  min-width: 0;
}
"""
    if a_tabs in t and ".ribbon-tabs-strip {" not in t:
        t = t.replace(a_tabs, r_tabs, 1)
    else:
        print("WARN pp47d ribbon-tabs anchor missing")
    a_win = """.ribbon-tabs-win {
  padding-right: 150px; /* room for windows caption buttons overlay */
}
"""
    r_win = """.ribbon-tabs-win {
  /* [multichat-adaptation] 原为 Windows 标题栏按钮预留 150px——宿主是 workbench 嵌入表面，
     窗口标题栏在外层，这 150px 纯浪费且窄面板下会把右侧控件挤出视野 */
  padding-right: 0;
}
"""
    if a_win in t:
        t = t.replace(a_win, r_win, 1)
    else:
        print("WARN pp47d ribbon-tabs-win anchor missing")
    a_spacer = """.ribbon-tabs-spacer {
  flex: 1;
}

/* Word-style top-right cluster: Comments toggle + Editing/Reviewing/Viewing mode */
"""
    r_spacer = """.ribbon-tabs-spacer {
  flex: 1;
}

/* [multichat-adaptation] 折叠按钮放在标签行右端（ribbon-collapse.css 的绝对定位是
   band 角落锚定版，标签行内嵌套时覆盖为流内布局） */
.ribbon-collapse-btn.ribbon-collapse-tabrow {
  position: static;
  flex: none;
  align-self: center;
  margin-inline-end: 6px;
}

/* Word-style top-right cluster: Comments toggle + Editing/Reviewing/Viewing mode */
"""
    if a_spacer in t and ".ribbon-collapse-btn.ribbon-collapse-tabrow" not in t:
        t = t.replace(a_spacer, r_spacer, 1)
    else:
        print("WARN pp47d spacer anchor missing")
    open(ST2, "w", encoding="utf-8", newline="\n").write(t)
    print("styles.css tab-strip layout rules (postprocess 47d)")

print("adaptation 47 added")

# --- 48. AI 条目标识视觉瘦身：copilot-badge 渐变方块太重（像占位按钮），
# 改为裸闪光图标（品牌紫 #6a5cff），悬停行蓝底时转白保持可读。 ---
CX2 = os.path.join(OUT, "components", "ContextMenu.tsx")
if os.path.isfile(CX2):
    t = open(CX2, encoding="utf-8").read()
    a_mark = """      {row.sparkle && (
        <span className="copilot-badge copilot-badge-menu">
          <IconSparkle size={10} />
        </span>
      )}
"""
    r_mark = """      {row.sparkle && (
        <span className="ctx-ai-mark">
          <IconSparkle size={12} />
        </span>
      )}
"""
    if a_mark in t and "ctx-ai-mark" not in t:
        t = t.replace(a_mark, r_mark, 1)
    else:
        print("WARN pp48a ai-mark anchor missing")
    open(CX2, "w", encoding="utf-8", newline="\n").write(t)
    print("ContextMenu ai mark slimmed (postprocess 48a)")

ST3 = os.path.join(OUT, "styles.css")
if os.path.isfile(ST3):
    t = open(ST3, encoding="utf-8").read()
    a_key = """.ctx-key {
  color: var(--text-dim);
  font-size: 12px;
}

.ctx-arrow {
"""
    r_key = """.ctx-key {
  color: var(--text-dim);
  font-size: 12px;
}

/* [multichat-adaptation] AI 条目标识：裸闪光图标（品牌紫），不套渐变方底——
   copilot-badge 的 16px 渐变方块在行内太重、像占位按钮。悬停行蓝底时转白保持一致可读。 */
.ctx-ai-mark {
  display: inline-flex;
  align-items: center;
  margin-left: 8px;
  flex-shrink: 0;
  color: #6a5cff;
}

.ctx-item:hover:not(:disabled) .ctx-ai-mark {
  color: var(--docs-on-accent);
}

.ctx-arrow {
"""
    if a_key in t and ".ctx-ai-mark {" not in t:
        t = t.replace(a_key, r_key, 1)
    else:
        print("WARN pp48b ctx-key anchor missing")
    open(ST3, "w", encoding="utf-8", newline="\n").write(t)
    print("styles.css ai mark rules (postprocess 48b)")

print("adaptation 48 added")
