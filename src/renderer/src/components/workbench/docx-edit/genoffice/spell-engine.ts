/**
 * workbench genoffice 编辑器的拼写引擎：nspell（hunspell 兼容的纯 JS 实现）。
 *
 * 为什么不用 Electron 原生拼写：上游 genoffice 依赖 webFrame.getWordSuggestions，
 * 其链路为 Chromium 拼写服务——Windows 上优先走系统原生拼写 API（缺失即静默失效），
 * 兜底 hunspell 需 Google CDN 词典且 Chromium 侧在多例环境下不消费预置词典。
 * 两条路径在本机 Windows 上全部不可用，故自举 nspell：词典随包分发（assets/spellcheck），
 * 所有检查同步、离线、确定性。
 *
 * 生命周期：installDesktopBridge 时装配；词典异步加载，就绪前 isMisspelled 保守
 * 返回 false（不误标）；就绪后派发 genoffice:spell-ready 窗口事件，编辑器 shell
 * 监听一次并触发全量重扫（respellNonce 机制）。
 *
 * 词典：dictionary-en@4.0.0（wooorm/dictionaries，约 4.96 万词条），
 * 用户词表/忽略表持久化于 localStorage（实例级隔离）。
 */
import nspellModule from 'nspell'

interface NSpellInstance {
  correct: (word: string) => boolean
  suggest: (word: string) => string[]
  add: (word: string, model?: string) => void
  remove: (word: string) => void
  personal: (dic: string) => void
  dictionary: (dic: Uint8Array | string) => NSpellInstance
}

type NSpellFactory = (aff: Uint8Array | string, dic?: Uint8Array | string) => NSpellInstance

interface SpellEngineState {
  ready: boolean
  checker: NSpellInstance | null
  personalWords: Set<string>
  ignoredWords: Set<string>
}

const PERSONAL_KEY = 'multideck.genoffice-spell-personal-words'
const IGNORED_KEY = 'multideck.genoffice-spell-ignored-words'

function loadWordSet(key: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((w) => typeof w === 'string') : [])
  } catch {
    return new Set()
  }
}

function persistWordSet(key: string, words: Set<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...words]))
  } catch {
    /* 存储失败不阻塞功能 */
  }
}

const state: SpellEngineState = {
  ready: false,
  checker: null,
  personalWords: loadWordSet(PERSONAL_KEY),
  ignoredWords: loadWordSet(IGNORED_KEY),
}

let loadStarted = false

/** 异步加载词典；幂等。就绪后派发事件供编辑器触发全量重扫。 */
async function ensureLoaded(): Promise<void> {
  if (loadStarted) return
  loadStarted = true
  try {
    const [affUrlModule, dicUrlModule] = await Promise.all([
      import('../../../../assets/spellcheck/en-US.aff?url'),
      import('../../../../assets/spellcheck/en-US.dic?url'),
    ])
    const [affResp, dicResp] = await Promise.all([
      fetch(affUrlModule.default as string),
      fetch(dicUrlModule.default as string),
    ])
    if (!affResp.ok || !dicResp.ok) {
      return
    }
    const [affText, dicBytes] = await Promise.all([affResp.text(), dicResp.arrayBuffer()])
    const factory = (nspellModule as unknown as { default?: NSpellFactory }).default ??
      (nspellModule as unknown as NSpellFactory)
    // nspell 构造器用 Node is-buffer 判定 dic 参数：浏览器 Uint8Array 不是 Buffer，
    // 会以 {aff: undefined} 静默建空词典。dic 按文本读取（UTF-8 词典纯 ASCII 可逆）绕过。
    const dicText = new TextDecoder('utf-8').decode(dicBytes)
    const checker = factory(affText, dicText)
    // 恢复持久化的用户词表（ignore 按 hunspell 语义：加入词典即可）
    if (state.personalWords.size > 0) checker.personal([...state.personalWords].join('\n'))
    for (const word of state.ignoredWords) {
      try {
        checker.add(word)
      } catch {
        /* 单词级失败忽略 */
      }
    }
    state.checker = checker
    state.ready = true
    window.dispatchEvent(new CustomEvent('genoffice:spell-ready'))
  } catch {
    /* 加载失败：功能静默不可用，桥接层保守降级 */
  }
}

export function installSpellEngine(): void {
  void ensureLoaded()
}

/** 拼写判定。未就绪时保守 false（不误标）；忽略/学习词永真。 */
export function spellIsMisspelled(word: string): boolean {
  if (!state.ready || !state.checker) return false
  if (state.personalWords.has(word) || state.ignoredWords.has(word)) return false
  try {
    return !state.checker.correct(word)
  } catch {
    return false
  }
}

/** 候选建议。未就绪或无建议时空数组。 */
export function spellSuggestions(word: string): string[] {
  if (!state.ready || !state.checker) return []
  try {
    return state.checker.suggest(word).slice(0, 8)
  } catch {
    return []
  }
}

/** Ignore All：会话级语义在 workbench 落地为实例级持久表（多文档共享，符合 Word 行为近似）。 */
export function spellIgnoreWord(word: string): void {
  if (!word.trim()) return
  state.ignoredWords.add(word)
  persistWordSet(IGNORED_KEY, state.ignoredWords)
  try {
    state.checker?.add(word)
  } catch {
    /* 引擎未就绪时仅持久化，就绪后恢复 */
  }
}

/** Reset Ignored：清空忽略表；学入词典的词不受影响。 */
export function spellResetIgnored(): void {
  for (const word of state.ignoredWords) {
    if (state.personalWords.has(word)) continue
    try {
      state.checker?.remove(word)
    } catch {
      /* 引擎未就绪时仅持久化 */
    }
  }
  state.ignoredWords.clear()
  persistWordSet(IGNORED_KEY, state.ignoredWords)
}

/** Add to Dictionary：永久用户词表。 */
export function spellAddWord(word: string): void {
  if (!word.trim()) return
  state.personalWords.add(word)
  // 若之前被忽略，从忽略表移除（学入优先级更高）
  if (state.ignoredWords.delete(word)) persistWordSet(IGNORED_KEY, state.ignoredWords)
  persistWordSet(PERSONAL_KEY, state.personalWords)
  try {
    state.checker?.add(word)
  } catch {
    /* 同上 */
  }
}

/** 语言信息：当前仅英文词典随包分发。 */
export function spellLanguages(): { active: string[]; available: string[] } {
  return { active: ['en-US'], available: ['en-US'] }
}
