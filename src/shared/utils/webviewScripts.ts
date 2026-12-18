import type { ModelSelector } from '../config/selectors'
import { getHtmlToMarkdownScript } from './htmlToMarkdown'
import { noteMessageSelectors, generationStopSelectors, authWallSelectors, mindmapCodeSelectors, responseMessageSelectors, fileUploadSelectors, type AssistantReplyConfig } from '../config/selectors'
import { MINDMAP_TAGS } from './mindmap'
import { MINDMAP_EDIT_TAGS, MINDMAP_REWRITE_TAGS } from './mindmapEdits'
import { NOTE_CLICK_PREFIX, NOTE_DISMISS_PREFIX } from '../types/notes'

const IS_DEV = process.env.NODE_ENV !== 'production'

/** 浏览器历史 SPA 判定：在当前文档捕获最近一次用户手势时间。 */
export const BROWSER_HISTORY_GESTURE_INSTALL_SCRIPT = String.raw`
  (() => {
    if (window.__multideckBrowserHistoryGesture) return
    const state = { lastAt: 0 }
    Object.defineProperty(window, '__multideckBrowserHistoryGesture', {
      value: state,
      configurable: true
    })
    const mark = () => { state.lastAt = performance.now() }
    for (const type of ['pointerdown', 'keydown', 'submit']) {
      window.addEventListener(type, mark, { capture: true, passive: true })
    }
  })()
`

export const BROWSER_HISTORY_GESTURE_QUERY_SCRIPT = String.raw`
  (() => {
    const state = window.__multideckBrowserHistoryGesture
    return {
      gestureAt: state && typeof state.lastAt === 'number' ? state.lastAt : 0,
      now: performance.now()
    }
  })()
`

type ResearchModeConfig = NonNullable<ModelSelector['researchMode']>

export interface FileUploadData {
  filePath: string
  fileName: string
  mimeType: string
  size: number
}

/** 获取文件拖拽上传的目标坐标。 */
export function generateFileDropPointScript(selectors: ModelSelector): string {
  return `
      (function () {
        const textareaSelectors = ${JSON.stringify(selectors.textarea || [])};
        const visible = el => {
          if (!el || !el.getClientRects().length) return false;
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
        };
        const usable = el => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
        let target = null;
        for (const selector of textareaSelectors) {
          try {
            target = Array.from(document.querySelectorAll(selector)).find(usable) || null;
          } catch {
            target = null;
          }
          if (target) break;
        }
        if (!target) return { found: false, x: 0, y: 0 };
        try { target.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
        const rect = target.getBoundingClientRect ? target.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
        if (!rect || rect.width < 2 || rect.height < 2) return { found: false, x: 0, y: 0 };
        const x = Math.min(Math.max(rect.left + rect.width / 2, 1), Math.max(1, window.innerWidth - 2));
        const y = Math.min(Math.max(rect.top + rect.height / 2, 1), Math.max(1, window.innerHeight - 2));
        return { found: true, x, y };
      })();
    `
}

/**
 * 粘贴式附件上传：注入 bytes 构造 File + DataTransfer 派发 paste，走平台原生解析链路。
 * 优于 CDP 拖拽：不依赖 drop 监听、不挑落点；主流输入框都监听 paste 处理附件。
 * 返回值只确认事件已派发，附件就绪由 generateFileUploadStateScript 轮询确认。
 */
export function generatePasteFileUploadScript(selectors: ModelSelector, fileName: string, mime: string, base64: string): string {
  return `
    (async function () {
      try {
        const fileName = ${JSON.stringify(fileName)};
        const mime = ${JSON.stringify(mime)};
        const base64 = ${JSON.stringify(base64)};
        const textareaSelectors = ${JSON.stringify(selectors.textarea || [])};

        const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
        let input = null;
        for (const sel of textareaSelectors) {
          const cand = Array.from(document.querySelectorAll(sel)).find(visible);
          if (cand) { input = cand; break; }
        }
        if (!input) return { success: false, error: '未找到输入框' };

        const byteChars = atob(base64);
        const bytes = new Uint8Array(byteChars.length);
        for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
        const file = new File([bytes], fileName, { type: mime || 'application/octet-stream' });

        const dt = new DataTransfer();
        dt.items.add(file);

        input.focus();
        const pasteEvent = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        // 某些平台监听 paste 在更深的 editor 节点或 document 上——双派发保险。
        input.dispatchEvent(pasteEvent);
        const deepEditor = input.closest('[contenteditable="true"],[role="textbox"],form,[class*="editor" i],[class*="composer" i]') || input;
        if (deepEditor !== input) {
          const ev2 = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
          deepEditor.dispatchEvent(ev2);
        }
        // input 命中纯 textarea 时，paste 里的 File 会被静默丢弃；
        // 豆包等平台真实图片监听挂在并存的 contenteditable 编辑器上，
        // 需对兄弟/同级 contenteditable 编辑器再派发一次兜底。
        const ceCandidates = Array.from(
          document.querySelectorAll('[contenteditable="true"],[role="textbox"]')
        ).filter(el => el !== input && el !== deepEditor && visible(el));
        // 就近优先：同 composer/form 容器内的 contenteditable 编辑器排最前。
        const scope = input.closest('form,[class*="composer" i],[class*="editor" i],[class*="input" i],[class*="chat" i]') || input.parentElement || document.body;
        const scored = ceCandidates
          .map(el => ({ el, inScope: scope.contains(el) }))
          .sort((a, b) => (b.inScope ? 1 : 0) - (a.inScope ? 1 : 0));
        for (const target of scored.map(s => s.el).slice(0, 3)) {
          const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
          try { target.dispatchEvent(ev); } catch (e) {}
        }

        return { success: true };
      } catch (error) {
        return { success: false, error: String(error && error.message ? error.message : error) };
      }
    })();
  `
}

/** 辅助确认上传文件名是否出现；未命中不影响主进程拖拽结果。 */
export function generateDetectUploadedFileScript(fileName: string, timeoutMs = 2500): string {
  return `
      (async function () {
        const fileName = ${JSON.stringify(fileName)};
        const deadline = Date.now() + ${Math.max(500, timeoutMs)};
        while (Date.now() < deadline) {
          const bodyText = (document.body && (document.body.innerText || document.body.textContent)) || '';
          if (bodyText && bodyText.includes(fileName)) return true;
          const nodes = document.querySelectorAll('[aria-label],[title],[data-file-name]');
          for (const node of nodes) {
            const aria = (node.getAttribute && node.getAttribute('aria-label')) || '';
            const title = (node.getAttribute && node.getAttribute('title')) || '';
            const dataName = (node.getAttribute && node.getAttribute('data-file-name')) || '';
            if ((aria && aria.includes(fileName)) || (title && title.includes(fileName)) || (dataName && dataName.includes(fileName))) {
              return true;
            }
          }
          await new Promise(r => setTimeout(r, 200));
        }
        return false;
      })();
    `
}

/** 限定在当前输入区附近，检查本轮附件与上传状态；多文件名时按名单逐个核对。 */
export function generateFileUploadStateScript(
  selectors: ModelSelector,
  fileName: string | string[]
): string {
  return String.raw`(function () {
    const config = ${JSON.stringify(fileUploadSelectors)};
    const fileNames = ${JSON.stringify(fileName)};
    const nameList = Array.isArray(fileNames) ? fileNames : [fileNames];
    const fileName = nameList[0] || '';
    const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const find = (list, root = document, enabledOnly = false) => {
      for (const selector of list) {
        try { const el = Array.from(root.querySelectorAll(selector)).find(el => visible(el) && (!enabledOnly || (!el.disabled && el.getAttribute('aria-disabled') !== 'true'))); if (el) return el; } catch {}
      }
      return null;
    };
    const input = find(${JSON.stringify(selectors.textarea)});
    const empty = () => ({ found: false, busy: false, sendReady: false, nameMatched: false, attachmentCount: 0, matchedNames: [], missingNames: nameList.slice() });
    if (!input) return empty();
    const ignored = el => !el || input.contains(el) || !!el.closest(config.ignored);
    // 文件名匹配放宽：图片类附件常只渲染缩略图不落全文件名。
    // 依次尝试 全名 → 去扩展名主干 → 主干前 16 字符前缀（chip 截断显示的兼容）。
    const matchers = nameList.map(name => {
      const stem = name.replace(/\\.[^.]+$/, '');
      const namePrefix = stem.slice(0, Math.min(16, stem.length));
      return text => {
        if (!text) return false;
        if (text.includes(name)) return true;
        if (stem && stem !== name && text.includes(stem)) return true;
        if (namePrefix && namePrefix.length >= 8 && text.includes(namePrefix)) return true;
        return false;
      };
    });
    const matchFile = (text, matcher) => {
      if (!text) return false;
      return matcher(text);
    };
    const readText = root => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const parts = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!ignored(node.parentElement) && visible(node.parentElement)) parts.push(node.textContent || '');
      }
      return parts.join('\n');
    };
    // 返回每个待查文件名的命中下标：-1 = 未命中。
    const matchFilesIn = root => {
      const hits = matchers.map(() => -1);
      const texts = [readText(root)];
      const metaEls = [root, ...root.querySelectorAll(config.metadata)].filter(el => !ignored(el) && visible(el));
      for (const el of metaEls) {
        for (const key of ['aria-label','title','data-file-name']) {
          const v = el.getAttribute(key);
          if (v) texts.push(v);
        }
      }
      for (let i = 0; i < matchers.length; i++) {
        hits[i] = texts.some(t => matchFile(t, matchers[i])) ? 1 : -1;
      }
      return hits;
    };
    const containsFile = root => {
      return matchFilesIn(root).some(h => h === 1);
    };
    // 非文件名兜底信号：图片附件常只出缩略图/附件 chip，不落任何文件名文本。
    // 在 composer 子树找可见"附件缩略图"或"附件容器"节点（排除 input 自身与按钮图标）。
    const countAttachmentNodes = root => {
      let count = 0;
      const attachSel = '[data-testid*="attach"],[data-testid*="upload-item"],[data-testid*="file-item"],[class*="attachment" i],[class*="file-item" i],[class*="upload-item" i],[class*="image-item" i],[class*="attach-item" i]';
      const nodes = root.querySelectorAll(attachSel);
      for (const el of nodes) {
        if (ignored(el) || !visible(el)) continue;
        if (el.matches('input,textarea,[contenteditable="true"]')) continue;
        count++;
      }
      const imgs = root.querySelectorAll('img');
      for (const im of imgs) {
        if (ignored(im) || !visible(im)) continue;
        if (im.closest('button,[role="button"],input')) continue;
        const nw = im.naturalWidth || 0;
        if (nw && nw < 24) continue;
        if ((im.currentSrc || im.src || '').startsWith('data:image/svg')) continue;
        count++;
      }
      return count;
    };
    let composer = input.parentElement;
    let fileRoot = null;
    let nameMatched = false;
    let attachmentCount = 0;
    const matchedIdx = new Set();
    const sendSelectors = ${JSON.stringify(selectors.sendButton)};
    while (composer) {
      const hits = matchFilesIn(composer);
      const matched = hits.some(h => h === 1);
      hits.forEach((h, i) => { if (h === 1) matchedIdx.add(i); });
      const count = countAttachmentNodes(composer);
      if (matched || count > 0) {
        fileRoot ||= composer;
        nameMatched ||= matched;
        attachmentCount = Math.max(attachmentCount, count);
        if (find(sendSelectors, composer)) break;
      }
      composer = composer.parentElement;
    }
    composer ||= fileRoot;
    if (!composer) return empty();
    const statuses = readText(composer);
    const busy = [composer, ...composer.querySelectorAll(config.progress)].some(el => el.matches(config.progress) && !ignored(el) && visible(el)) || new RegExp(config.uploading, 'i').test(statuses);
    const error = new RegExp(config.failed, 'i').test(statuses) ? '平台报告附件上传或解析失败' : undefined;
    const send = find(sendSelectors, composer, true);
    const matchedNames = nameList.filter((_, i) => matchedIdx.has(i));
    const missingNames = nameList.filter((_, i) => !matchedIdx.has(i));
    return { found: true, busy, error, sendFound: !!find(sendSelectors, composer), sendReady: !!send, nameMatched, attachmentCount, matchedNames, missingNames };
  })();`
}

function buildFindTextareaScript(selectors: ModelSelector): string {
  return `
    const textareaSelectors = ${JSON.stringify(selectors.textarea)};
    let textarea = null;

    function isElementVisible(el) {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    for (let attempt = 0; attempt < 20 && !textarea; attempt++) {
      for (const selector of textareaSelectors) {
        const candidates = document.querySelectorAll(selector);
        if (!candidates || candidates.length === 0) continue;

        let best = null;

        for (const el of candidates) {
          if (!isElementVisible(el)) continue;

          const isEditable =
            el.tagName === 'TEXTAREA' ||
            el.tagName === 'INPUT' ||
            el.getAttribute('contenteditable') === 'true' ||
            el.contentEditable === 'true';

          if (!isEditable) continue;

          best = el;

          const isLexical = el.getAttribute('data-lexical-editor') === 'true' || el.dataset?.lexicalEditor === 'true';
          if (isLexical) break;
        }

        if (best) {
          textarea = best;
          break;
        }
      }

      if (!textarea) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    
    if (!textarea) {
      return { success: false, error: '未找到输入框' };
    }
  `
}

function buildContentEditableInputScript(messageText: string): string {
  return `
    if (textarea.contentEditable === 'true' || textarea.getAttribute('contenteditable') === 'true') {
      textarea.focus();

      const isProseMirror = textarea.classList && textarea.classList.contains('ProseMirror');
      const isLexical = textarea.getAttribute('data-lexical-editor') === 'true' || textarea.dataset?.lexicalEditor === 'true';
      const isSlate = textarea.getAttribute('data-slate-editor') === 'true' || textarea.dataset?.slateEditor === 'true';

      if (isSlate) {
        const expectedText = ${JSON.stringify(messageText)};
        function normalizeText(s) {
          return (s || '').replace(/\\u200B/g, '').trim();
        }

        let inserted = false;
        const expectedTrimmed = normalizeText(expectedText);
        function setSlateDomValue(textValue) {
          try {
            while (textarea.firstChild) {
              textarea.removeChild(textarea.firstChild);
            }
            const element = document.createElement('div');
            element.setAttribute('data-slate-node', 'element');
            const text = document.createElement('span');
            text.setAttribute('data-slate-node', 'text');
            const leaf = document.createElement('span');
            leaf.setAttribute('data-slate-leaf', 'true');
            const str = document.createElement('span');
            str.setAttribute('data-slate-string', 'true');
            str.textContent = textValue;
            leaf.appendChild(str);
            text.appendChild(leaf);
            element.appendChild(text);
            textarea.appendChild(element);
          } catch (e) {
            if (textarea.textContent !== undefined) {
              textarea.textContent = textValue;
            }
          }
        }

        function dispatchSlateValueEvents(textValue) {
          try {
            const beforeInputEvent = new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              data: textValue,
              inputType: 'insertText'
            });
            textarea.dispatchEvent(beforeInputEvent);
          } catch (e) {}

          try {
            const inputEvent = new InputEvent('input', {
              bubbles: true,
              cancelable: true,
              data: textValue,
              inputType: 'insertText'
            });
            textarea.dispatchEvent(inputEvent);
          } catch (e) {
            textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
          }

          try {
            textarea.dispatchEvent(new CompositionEvent('compositionend', {
              bubbles: true,
              data: textValue
            }));
          } catch (e) {}

          textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        }

        // execCommand('insertText') 插入含 \\n 文本会绕过 Slate 的 paste 拦截，
        // 破坏 model/DOM 一致性（"Cannot resolve a Slate node from DOM node"）；
        // 派发 paste 让 Slate 原生 handler 按 \\n 拆 block。返回 true = 事件被 Slate 拦截接管。
        function dispatchPasteEvent(textValue) {
          try {
            const dt = new DataTransfer();
            dt.setData('text/plain', textValue);
            const pasteEvent = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt
            });
            const notPrevented = textarea.dispatchEvent(pasteEvent);
            // Slate 拦截 paste 会 preventDefault；未拦截说明 Slate 没接管
            return !notPrevented;
          } catch (e) {
            return false;
          }
        }

        for (let attempt = 0; attempt < 4 && !inserted; attempt++) {
          try {
            textarea.focus();
            if (textarea.click) textarea.click();
          } catch (e) {}

          await new Promise(resolve => setTimeout(resolve, 30));

          // 清空已有内容（不涉及 \\n，安全）
          if (document.execCommand) {
            try {
              document.execCommand('selectAll', false, null);
              document.execCommand('delete', false, null);
            } catch (e) {}
          }

          const pasteHandled = dispatchPasteEvent(expectedText);

          // paste 未被接管时，退回 execCommand（单行可用，多行可能失败）
          let execOk = false;
          if (!pasteHandled && document.execCommand) {
            try {
              execOk = document.execCommand('insertText', false, expectedText);
            } catch (e) {}
          }

          // 都失败才手搓 DOM（兜底，可能触发 Slate 报错）
          if (!pasteHandled && !execOk) {
            setSlateDomValue(expectedText);
          }

          // paste 接管时不补发 insertText 事件（Slate 已自行处理），避免干扰
          if (!pasteHandled) {
            dispatchSlateValueEvents(expectedText);
          }

          await new Promise(resolve => setTimeout(resolve, 60));
          const currentText = normalizeText(textarea.innerText || textarea.textContent || '');
          inserted = expectedTrimmed ? currentText === expectedTrimmed : currentText === '';

          if (!inserted) {
            await new Promise(resolve => setTimeout(resolve, 140));
          }
        }

        textarea.blur();
        await new Promise(resolve => setTimeout(resolve, 10));
        textarea.focus();
      } else
      if (isLexical) {
        const expectedText = ${JSON.stringify(messageText)};

        try {
          const range = document.createRange();
          range.selectNodeContents(textarea);
          range.collapse(false);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } catch (e) {}

        function normalizeText(s) {
          return (s || '').replace(/\\u200B/g, '').trim();
        }

        const expectedTrimmed = normalizeText(expectedText);
        let inserted = false;

        for (let attempt = 0; attempt < 8 && !inserted; attempt++) {
          try {
            textarea.focus();
            if (textarea.click) textarea.click();
          } catch (e) {}

          await new Promise(resolve => setTimeout(resolve, 40));

          if (document.execCommand) {
            try {
              document.execCommand('selectAll', false, null);
              document.execCommand('insertText', false, expectedText);
            } catch (e) {}
          }

          textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
          textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));

          await new Promise(resolve => setTimeout(resolve, 60));
          const currentText = normalizeText(textarea.textContent || textarea.innerText || '');
          inserted = expectedTrimmed ? currentText === expectedTrimmed : currentText === '';

          if (!inserted) {
            await new Promise(resolve => setTimeout(resolve, 120));
          }
        }

        if (!inserted && expectedTrimmed) {
          while (textarea.firstChild) {
            textarea.removeChild(textarea.firstChild);
          }
          const p = document.createElement('p');
          p.setAttribute('dir', 'auto');
          const span = document.createElement('span');
          span.setAttribute('data-lexical-text', 'true');
          span.textContent = expectedText;
          p.appendChild(span);
          textarea.appendChild(p);

          textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
          textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
          await new Promise(resolve => setTimeout(resolve, 50));
        }

        textarea.blur();
        await new Promise(resolve => setTimeout(resolve, 10));
        textarea.focus();
      } else {
        if (isProseMirror) {
          try {
            const range = document.createRange();
            range.selectNodeContents(textarea);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          } catch (e) {
            console.log('选中内容失败:', e);
          }
        } else {
          if (document.execCommand) {
            try {
              document.execCommand('selectAll', false, null);
            } catch (e) {}
          }
        }

        let inserted = false;
        if (document.execCommand) {
          try {
            inserted = document.execCommand('insertText', false, ${JSON.stringify(messageText)});
          } catch (e) {
            console.log('execCommand 失败，使用备选方案:', e);
          }
        }

        if (!inserted) {
          if (isProseMirror) {
            try {
              const selection = window.getSelection();
              if (selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                range.deleteContents();
                const textNode = document.createTextNode(${JSON.stringify(messageText)});
                range.insertNode(textNode);
                range.setStartAfter(textNode);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
              } else {
                const textNode = document.createTextNode(${JSON.stringify(messageText)});
                textarea.appendChild(textNode);
              }
            } catch (e) {
              console.log('Selection API 插入失败，使用 textContent:', e);
              textarea.textContent = ${JSON.stringify(messageText)};
            }
          } else {
            while (textarea.firstChild) {
              textarea.removeChild(textarea.firstChild);
            }
            if (textarea.textContent !== undefined) {
              textarea.textContent = ${JSON.stringify(messageText)};
            }
          }
        }

        if (isProseMirror) {
          const beforeInputEvent = new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            data: ${JSON.stringify(messageText)},
            inputType: 'insertText'
          });
          textarea.dispatchEvent(beforeInputEvent);

          const inputEvent = new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            data: ${JSON.stringify(messageText)},
            inputType: 'insertText'
          });
          textarea.dispatchEvent(inputEvent);
        } else {
          textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        }

        textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      }
    }
  `
}

/**
 * 生成处理 textarea/input 元素的脚本片段
 */
function buildTextareaInputScript(messageText: string, modelId: string): string {
  return `
    else if (textarea.tagName === 'TEXTAREA' || textarea.tagName === 'INPUT') {
      // 对于 textarea/input 元素
      textarea.focus();

      // 针对豆包和千问和 DeepSeek：模拟完整的用户输入流程，兼容 React/Semi/Ant Design 受控组件
      if (${JSON.stringify(modelId)} === 'doubao' || ${JSON.stringify(modelId)} === 'qwen' || ${JSON.stringify(modelId)} === 'deepseek') {
        // 选中所有现有内容
        textarea.select();

        // 完整输入序列缺一不可：beforeinput→原生 setter→input/change 同步 React/Semi/AntD
        // 受控状态，compositionend 供 Semi 输入法收尾，blur/focus 强制框架重读值。
        const beforeInputEvent = new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data: ${JSON.stringify(messageText)},
          inputType: 'insertText'
        });
        textarea.dispatchEvent(beforeInputEvent);

        const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype, 'value'
        )?.set;

        if (nativeInputValueSetter) {
          nativeInputValueSetter.call(textarea, ${JSON.stringify(messageText)});
        } else {
          textarea.value = ${JSON.stringify(messageText)};
        }

        const inputEvent = new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          data: ${JSON.stringify(messageText)},
          inputType: 'insertText'
        });
        textarea.dispatchEvent(inputEvent);

        textarea.dispatchEvent(new Event('change', { bubbles: true }));
        textarea.dispatchEvent(new CompositionEvent('compositionend', {
          bubbles: true,
          data: ${JSON.stringify(messageText)}
        }));

        textarea.blur();
        await new Promise(resolve => setTimeout(resolve, 50));
        textarea.focus();
      } else {
        textarea.value = ${JSON.stringify(messageText)};
        textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      }
    }
  `
}

function buildFindSendButtonScript(selectors: ModelSelector): string {
  return `
    const buttonSelectors = ${JSON.stringify(selectors.sendButton)};
    let button = null;
    
    for (const selector of buttonSelectors) {
      const candidates = document.querySelectorAll(selector);
      for (const btn of candidates) {
        const isVisible = btn.offsetParent !== null && 
                         btn.offsetWidth > 0 && 
                         btn.offsetHeight > 0;
        const isEnabled = !btn.disabled && 
                         btn.getAttribute('aria-disabled') !== 'true';
        
        if (isVisible && isEnabled) {
          button = btn;
          break;
        }
      }
      if (button) break;
    }
  `
}

// 发送动作现在统一带"提交确认 + 新鲜节点重试"：
// 豆包 tiptap（ProseMirror）编辑器与发送按钮在文本注入后会触发 React/PM 高频重渲染，
// 注入阶段开头抓取的快照节点可能在 clickDelay（最高 500ms）期间被替换为 detached 节点——
// 点击过期节点无任何效果，表现为"文本进了输入框但消息从未发出"（2026-11 豆包实测根因）。
// 对策：动作前重新查询新鲜节点（isConnected 校验），动作后轮询确认提交生效
// （输入框清空或会话 URL 变化），未确认则用新鲜节点重试一次。
// 重试不再注入文本，且输入已清空时按钮禁用/Enter 空输入均为 no-op，误重试风险可控。
function buildSimulateEnterKeyScript(modelId: string, selectors: ModelSelector): string {
  return `
    // 输入框里确实要有东西才谈得上发送：空输入时点击/Enter 都是 no-op，
    // 而空输入又会被误判为"提交后已清空"，必须先拦下。
    if (!normalizeText(readCurrentInputValue())) {
      return { success: false, error: '注入后输入框内容为空，发送中止' };
    }

    const initialHref = location.href;

    function readElValue(el) {
      try {
        if (el && el.value !== undefined) return el.value;
      } catch (e) {}
      return el ? (el.innerText || el.textContent || '') : '';
    }

    function freshInput() {
      if (textarea && textarea.isConnected) return textarea;
      for (const selector of ${JSON.stringify(selectors.textarea)}) {
        const hit = Array.from(document.querySelectorAll(selector)).find(isElementVisible);
        if (hit) return hit;
      }
      return null;
    }

    function freshButton() {
      for (const selector of ${JSON.stringify(selectors.sendButton)}) {
        for (const btn of document.querySelectorAll(selector)) {
          const isVisible = btn.offsetParent !== null && btn.offsetWidth > 0 && btn.offsetHeight > 0;
          const isEnabled = !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
          if (isVisible && isEnabled) return btn;
        }
      }
      return null;
    }

    // 提交生效信号：输入框清空（各平台发送后均清空输入区）或 SPA 跳出了新会话地址
    function isSubmitted() {
      const el = freshInput();
      if (!el) return false;
      if (!normalizeText(readElValue(el))) return true;
      return location.href !== initialHref;
    }

    async function dispatchEnter(el) {
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      await new Promise(resolve => setTimeout(resolve, 10));
      el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      await new Promise(resolve => setTimeout(resolve, 10));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }

    async function attemptSend() {
      const input = freshInput();
      if (!input) return { acted: false, reason: 'no-input' };
      if (!normalizeText(readElValue(input))) return { acted: false, reason: 'input-empty' };
      const btn = freshButton();
      if (btn) {
        // Angular Material 按钮需要先 focus
        btn.focus();
        const clickDelay = (${JSON.stringify(modelId)} === 'doubao' || ${JSON.stringify(modelId)} === 'qwen' || ${JSON.stringify(modelId)} === 'deepseek') ? 500 : 50;
        await new Promise(resolve => setTimeout(resolve, clickDelay));
        // clickDelay 期间节点可能已被重渲染替换，过期节点点击无效 → 交给确认重试兜底
        if (!btn.isConnected) return { acted: false, reason: 'button-detached' };
        btn.click();
        return { acted: true, method: 'button' };
      }
      await dispatchEnter(input);
      return { acted: true, method: 'enter' };
    }

    async function awaitSubmission(timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (isSubmitted()) return true;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      return isSubmitted();
    }

    let result = await attemptSend();
    // 2026-11 实测：webview 内 Angular/受控组件收敛存在秒级延迟
    //（free 面板 gemini 清空输入耗时 ~2.5s，quick 同页面仅 0.4s），
    // 确认窗口必须留出余量；两次尝试各 4s，失败总耗时封顶 ~9s。
    let confirmed = result.acted ? await awaitSubmission(4000) : false;
    let retried = false;
    if (!confirmed) {
      retried = true;
      result = await attemptSend();
      if (result.acted) confirmed = await awaitSubmission(4000);
    }

    if (!confirmed) {
      return { success: false, error: '已尝试发送，但未确认输入框清空，请查看生成网页；不会继续重发' };
    }
    return { success: true, method: result.method || (retried ? 'retry' : 'button'), retried };
  `
}

function buildClearContentEditableScript(): string {
  return `
    if (textarea.contentEditable === 'true' || textarea.getAttribute('contenteditable') === 'true') {
      textarea.focus();
      
      const isLexical = textarea.getAttribute('data-lexical-editor') === 'true' || textarea.dataset?.lexicalEditor === 'true';

      let cleared = false;
      function selectAllContents() {
        try {
          if (document.execCommand) {
            document.execCommand('selectAll', false, null);
            return;
          }
        } catch (e) {}

        try {
          const range = document.createRange();
          range.selectNodeContents(textarea);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } catch (e) {}
      }

      for (let attempt = 0; attempt < 3 && !cleared; attempt++) {
        selectAllContents();

        if (isLexical) {
          try {
            const beforeInputEvent = new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              inputType: 'deleteContentBackward',
              data: null
            });
            textarea.dispatchEvent(beforeInputEvent);
          } catch (e) {}
        }

        if (document.execCommand) {
          try {
            document.execCommand('delete', false, null);
          } catch (e) {}
          try {
            document.execCommand('insertText', false, '');
          } catch (e) {}
        }

        try {
          const selection = window.getSelection();
          selection?.deleteFromDocument?.();
        } catch (e) {}

        await new Promise(resolve => setTimeout(resolve, 30));
        cleared = (textarea.textContent || '').trim() === '';
      }
      
      if (!cleared) {
        if (isLexical) {
          textarea.innerHTML = '<p dir="auto"><br></p>';
          cleared = (textarea.textContent || '').trim() === '';
        }
        if (!cleared) {
          while (textarea.firstChild) {
            textarea.removeChild(textarea.firstChild);
          }
          if (textarea.textContent !== undefined) {
            textarea.textContent = '';
          }
        }
      }

      if (isLexical) {
        try {
          const inputEvent = new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'deleteContentBackward',
            data: null
          });
          textarea.dispatchEvent(inputEvent);
        } catch (e) {
          textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        }

        textarea.blur();
        await new Promise(resolve => setTimeout(resolve, 10));
        textarea.focus();
      } else {
        try {
          const inputEvent = new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'deleteContentBackward',
            data: null
          });
          textarea.dispatchEvent(inputEvent);
        } catch (e) {
          textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        }
      }
      
      textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));

    }
  `
}

function buildClearTextareaScript(): string {
  return `
    else if (textarea.tagName === 'TEXTAREA' || textarea.tagName === 'INPUT') {
      textarea.value = '';
      textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      if (textarea.textContent !== undefined) {
        textarea.textContent = '';
      }
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `
}

function buildDeepResearchHelperFunctions(): string {
  return `
    function normalizeClickable(el, exact) {
      if (!el) return el;
      if (exact) return el;
      if (el.tagName === 'BUTTON') return el;
      try {
        var clickable = el.closest && el.closest('button,[role="button"],[role="radio"],[role="menuitem"],[role="menuitemradio"]');
        return clickable || el;
      } catch (e) {
        return el;
      }
    }

    function findElement(selector, text, opts) {
      // opts 兼容旧 boolean（exact）与新 step 对象
      var o = (opts && typeof opts === 'object') ? opts : { exact: !!opts };

      // 统一文本匹配：regex 优先，否则 text includes；先过 exclude
      function matchText(content, ariaLabel) {
        var flags = o.caseSensitive ? '' : 'i';
        var targets = o.regex
          ? [o.regex]
          : (text != null ? (Array.isArray(text) ? text : [text]) : []);
        var excludeList = o.exclude || [];
        // exclude 命中任一即否（区分 Search/Research 的关键）
        for (var ei = 0; ei < excludeList.length; ei++) {
          try { if (new RegExp(excludeList[ei], flags).test(content) || new RegExp(excludeList[ei], flags).test(ariaLabel)) return false; } catch (e) {}
        }
        for (var ti = 0; ti < targets.length; ti++) {
          var t = targets[ti];
          if (o.regex) {
            var pat = t;
            if (o.wordBoundary !== false) {
              if (!/^\\^/.test(pat)) pat = '\\b(?:' + pat + ')';
              if (!/\\$$/.test(pat)) pat = pat + '\\b';
            }
            try {
              var re = new RegExp(pat, flags);
              if (re.test(content) || re.test(ariaLabel)) return true;
            } catch (e) {}
          } else if (o.exact) {
            if (content === t || ariaLabel === t) return true;
          } else {
            var lc = (content || '').toLowerCase();
            var la = (ariaLabel || '').toLowerCase();
            var lt = String(t).toLowerCase();
            if (lc.includes(lt) || la.includes(lt)) return true;
          }
        }
        return false;
      }

      var selectorList = Array.isArray(selector) ? selector : [selector];
      for (var si = 0; si < selectorList.length; si++) {
        var sel = selectorList[si];
        var elements = null;
        try {
          elements = document.querySelectorAll(sel);
        } catch (e) {
          continue;
        }
      
        if (!text && !o.regex) {
          for (var vi = 0; vi < elements.length; vi++) {
            var vel = elements[vi];
            if (vel.getBoundingClientRect().width > 0 || vel.offsetParent !== null) {
              return normalizeClickable(vel, o.exact);
            }
          }
          if (elements && elements[0]) return normalizeClickable(elements[0], o.exact);
          continue;
        }
      
        for (var mi = 0; mi < elements.length; mi++) {
          var el = elements[mi];
          if (el.getBoundingClientRect().width === 0 && el.offsetParent === null) {
            continue;
          }
          var content = (el.innerText || el.textContent || '').trim();
          var ariaLabel = el.getAttribute('aria-label') || el.getAttribute('title') || '';
          if (matchText(content, ariaLabel)) {
            return normalizeClickable(el, o.exact);
          }
        }
      }

      // 静态选择器全部失效且指定了目标文本时，遍历全局交互类语义元素兜底
      if (text || (o && o.regex)) {
        var semanticSelectors = 'button, [role="button"], [role="radio"], [role="switch"], [role="checkbox"], [role="menuitem"], [role="menuitemradio"], [role="tab"], label, input[type="checkbox"], input[type="radio"]';
        var semanticElements = [];
        try {
          semanticElements = document.querySelectorAll(semanticSelectors);
        } catch (e) {}

        for (var sei = 0; sei < semanticElements.length; sei++) {
          var sel2 = semanticElements[sei];
          if (sel2.getBoundingClientRect().width === 0 && sel2.offsetParent === null) {
            continue;
          }
          var content2 = (sel2.innerText || sel2.textContent || '').trim();
          var ariaLabel2 = sel2.getAttribute('aria-label') || sel2.getAttribute('title') || '';
          if (matchText(content2, ariaLabel2)) {
            return normalizeClickable(sel2, o.exact);
          }
        }
      }

       return null;
    }
    
    function simulateClick(el) {
      try {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
        el.dispatchEvent(new PointerEvent('pointerdown', opts));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new PointerEvent('pointerup', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
      } catch (e) {}
      el.click();
    }

    // 幂等守卫：目标已是期望状态时跳过点击。
    // 用于"点一次取反"的开关按钮（qianwen.com 的"研究"），重复执行不会把状态翻回去。
    function alreadyInState(step, el) {
      if (!step || !el) return false;
      // 元素存在即视为已达目标状态（例如 kimi 的 .tool-switch.open 出现 = 深度研究已开启）
      if (step.skipIfExists) return true;
      if (!el.getAttribute) return false;
      var pressed = el.getAttribute('aria-pressed');
      if (pressed === null) return false;
      if (step.skipIfPressed && pressed === String(step.skipIfPressed)) return true;
      if (step.skipIfReleased && pressed === String(step.skipIfReleased)) return true;
      return false;
    }

    // 跨步菜单兜底：按语义找开菜单按钮
    function findMenuOpener() {
      var openerRegex = /\\+|plus|more|tools?|menu|菜单|更多|工具|附加|添加/i;
      var all = document.querySelectorAll('[aria-haspopup="menu"], [aria-haspopup="true"], button, [role="button"]');
      var candidates = [];
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (el.getBoundingClientRect().width === 0 && el.offsetParent === null) continue;
        var aria = el.getAttribute('aria-label') || el.getAttribute('title') || '';
        var txt = (el.innerText || el.textContent || '').trim();
        var hasMenu = /^(menu|true)$/i.test(el.getAttribute('aria-haspopup') || '');
        var score = (hasMenu ? 2 : 0) + (openerRegex.test(aria) ? 2 : 0) + (openerRegex.test(txt) ? 1 : 0);
        if (score > 0) candidates.push({ el: el, score: score, top: el.getBoundingClientRect().top });
      }
      if (!candidates.length) return null;
      candidates.sort(function(a, b) { return b.score - a.score || (b.top - a.top); });
      return normalizeClickable(candidates[0].el, false);
    }
  `
}

function buildDeepResearchStepsScript(_steps: unknown[]): string {
  return `
    if (config.steps && config.steps.length > 0) {
      let didSuccessStep = false;
      for (const step of config.steps) {
         let element = null;
         let attempts = 0;
         const maxAttempts = 10;
         
         while (!element && attempts < maxAttempts) {
           element = findElement(step.selector, step.text, step);
           if (!element) {
             await new Promise(r => setTimeout(r, 200));
             attempts++;
           }
         }
         
         if (!element && step && step.menuOpenerFallback) {
           element = findMenuOpener();
         }
         if (!element) {
           if (step && step.optional) {
             continue;
           }
           return { success: false, error: '步骤执行失败: 未找到元素 ' + step.selector };
         }

         if (alreadyInState(step, element)) {
           if (!step || step.countsAsSuccess !== false) {
             didSuccessStep = true;
           }
           continue;
         }
         
         element.scrollIntoView({ block: 'center', inline: 'center' });
         element.focus();
         simulateClick(element);
         if (!step || step.countsAsSuccess !== false) {
           didSuccessStep = true;
         }
         
         const delay = step.delay || 500;
         await new Promise(r => setTimeout(r, delay));

         if (element.getAttribute('aria-haspopup') === 'menu') {
           let checks = 0;
           while (checks < 10 && element.getAttribute('aria-expanded') !== 'true') {
             await new Promise(r => setTimeout(r, 100));
             checks++;
           }
         }
      }
      if (!didSuccessStep) {
        return { success: false, error: '未完成目标操作' };
      }
      return { success: true };
    }
  `
}

function buildFindSourceListFunction(): string {
  return `
    function findSourceList(element) {
      if (!element) return null;
      
      let sourceList = element.querySelector('.source-list, .used-sources');
      if (sourceList) return sourceList;
      
      let sibling = element.nextElementSibling;
      let searchCount = 0;
      while (sibling && searchCount < 5) {
        if (sibling.classList && (sibling.classList.contains('source-list') || sibling.classList.contains('used-sources'))) {
          return sibling;
        }
        sourceList = sibling.querySelector('.source-list, .used-sources');
        if (sourceList) return sourceList;
        sibling = sibling.nextElementSibling;
        searchCount++;
      }
      
      let parent = element.parentElement;
      let parentCount = 0;
      while (parent && parentCount < 5) {
        sourceList = parent.querySelector('.source-list, .used-sources');
        if (sourceList && !element.contains(sourceList)) {
          return sourceList;
        }
        parent = parent.parentElement;
        parentCount++;
      }
      
      const allSourceLists = document.querySelectorAll('.source-list, .used-sources');
      if (allSourceLists.length > 0) {
        return allSourceLists[allSourceLists.length - 1];
      }
      
      return null;
    }
  `
}

function buildGeminiSourceLinksScript(): string {
  return `
    if (!content.includes('参考来源') && !content.includes('📚')) {
      const sourceList = findSourceList(lastMessage);
      if (sourceList) {
        const sourceItems = sourceList.querySelectorAll('browse-web-item');
        if (sourceItems.length > 0) {
          let sourcesMarkdown = '\\n\\n---\\n\\n**📚 参考来源：**\\n\\n';
          sourceItems.forEach((item) => {
            const link = item.querySelector('a[href]');
            if (!link) return;

            const href = link.getAttribute('href') || '';
            if (!href || href.startsWith('javascript:')) return;

            const displayName = item.querySelector('.display-name, [data-test-id="domain-name"]');
            const domainText = displayName ? displayName.textContent.trim() : '';

            const subTitle = item.querySelector('.sub-title, [data-test-id="sub-title"]');
            const titleText = subTitle ? subTitle.textContent.trim() : '';

            const linkText = titleText || domainText || href;
            sourcesMarkdown += '- [' + linkText + '](' + href + ')' + (domainText && titleText ? ' - ' + domainText : '') + '\\n';
          });

          if (sourcesMarkdown.includes('[')) {
            content += sourcesMarkdown;
          }
        }
      }
    }
  `
}

/**
 * 千问(Qwen) 引用来源链接脚本。正文上标 <span data-index="6"> 已在 htmlToMarkdown 转成 [6]；
 * 来源详情只在悬停上标后以 .source-card-item tooltip 渲染到 document（不在回复容器内），
 * 故全局扫描 tooltip、按标题前缀 "N. " 与正文 [N] 配对拼列表。非千问页面自然 miss。
 */
function buildQwenSourceLinksScript(): string {
  return `
    // 正文已含 [N] 上标；此处扫描悬停 tooltip 补来源列表。仅在尚未追加时执行，避免重复。
    if (!content.includes('参考来源') && !content.includes('📚')) {
      try {
        // 注意：tooltip 来源卡 class 为 source-card-item-<hash>（如 source-card-item-mo9ULH），
        // 不能用精确 .source-card-item（会因 hash 后缀 miss），必须用 [class*="source-card-item"]。
        var tooltipItems = document.querySelectorAll('[class*="source-card-item"]');
        if (tooltipItems && tooltipItems.length > 0) {
          var entries = {};
          var order = [];
          for (var ti = 0; ti < tooltipItems.length; ti++) {
            var card = tooltipItems[ti];
            var titleEl = card.querySelector('.content-title, [class*="content-title"]');
            var urlEl = card.querySelector('.content-url, [class*="content-url"]');
            var titleText = titleEl ? (titleEl.textContent || '').trim() : '';
            var domainText = urlEl ? (urlEl.textContent || '').trim() : '';
            if (!titleText && !domainText) continue;
            var numMatch = titleText.match(/^\\s*(\\d+)\\s*[.、)]?/);
            var num = numMatch ? numMatch[1] : '';
            var cleanTitle = titleText.replace(/^\\s*\\d+\\s*[.、)]?\\s*/, '').trim();
            var key = num || (cleanTitle || domainText);
            if (!entries[key]) {
              entries[key] = { num: num, title: cleanTitle, domain: domainText };
              order.push(key);
            } else if (!entries[key].domain && domainText) {
              entries[key].domain = domainText;
            }
          }
          if (order.length > 0) {
            order.sort(function(a, b) {
              var na = parseInt(a, 10), nb = parseInt(b, 10);
              if (isNaN(na) && isNaN(nb)) return 0;
              if (isNaN(na)) return 1;
              if (isNaN(nb)) return -1;
              return na - nb;
            });
            var sourcesMarkdown = '\\n\\n---\\n\\n**📚 参考来源：**\\n\\n';
            for (var oi = 0; oi < order.length; oi++) {
              var e = entries[order[oi]];
              var label = e.num ? ('[' + e.num + '] ') : '';
              var main = e.title || e.domain || '';
              if (e.domain && e.title && e.title.indexOf(e.domain) === -1) {
                main = e.title + ' - ' + e.domain;
              } else if (!e.title) {
                main = e.domain;
              }
              sourcesMarkdown += '- ' + label + main + '\\n';
            }
            if (sourcesMarkdown.replace(/[\\n\\-\\s*📚参考来源：\\[\\]]/g, '').length > 0) {
              content += sourcesMarkdown;
            }
          }
        }
      } catch (e) {
        // 来源提取失败不影响正文返回
      }
    }
  `
}

export function generateSendMessageScript(
  message: string,
  modelId: string,
  selectors: ModelSelector,
  attachmentFileName?: string,
  /** @deprecated 发送确认现对所有路径强制开启，参数保留仅为兼容既有调用签名 */
  _verifySubmission?: boolean
): string {
  const findTextarea = buildFindTextareaScript(selectors)
  const contentEditableInput = buildContentEditableInputScript(message)
  const textareaInput = buildTextareaInputScript(message, modelId)
  // 提交确认 + 新鲜节点重试对所有发送路径强制开启（原仅附件/后台任务开启）。
  // 发送按钮在动作脚本内重新查询（快照节点易被 React 重渲染替换），此处不再预查。
  const simulateEnter = buildSimulateEnterKeyScript(modelId, selectors)

  return `
    (async function() {
      try {
        const messageText = ${JSON.stringify(message)};
        const currentModelId = ${JSON.stringify(modelId)};
        ${findTextarea}
        
        textarea.focus();
        await new Promise(resolve => setTimeout(resolve, 80));

        function normalizeText(s) {
          return (s || '').replace(/\\u200B/g, '').trim();
        }

        function readCurrentInputValue() {
          try {
            if (textarea && textarea.value !== undefined) return textarea.value;
          } catch (e) {}
          return textarea.innerText || textarea.textContent || '';
        }

        const expected = normalizeText(messageText);
        const current = normalizeText(readCurrentInputValue());
        const isAlreadySame = expected ? current === expected : current === '';
        const isRepeated = expected && current && current.length > expected.length && current.split(expected).join('') === '';

        if (!isAlreadySame || isRepeated) {
          ${contentEditableInput}
          ${textareaInput}
          else {
            if (textarea.textContent !== undefined) {
              textarea.textContent = messageText;
            }
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }

        // 对 textarea/input 强制同步受控组件框架状态
        // insertTextToAll 使用的简单 value= 赋值只能写入 DOM，无法触发 React/Vue
        // 的受控状态更新。此处补发一个 InputEvent，让框架读取 event.target.value
        // 并同步内部状态，确保发送按钮可用。
        if (textarea.tagName === 'TEXTAREA' || textarea.tagName === 'INPUT') {
          textarea.dispatchEvent(new InputEvent('input', {
            bubbles: true,
            cancelable: false,
            data: messageText,
            inputType: 'insertText'
          }));
          textarea.dispatchEvent(new Event('change', { bubbles: true }));
        }

        const postInputDelay = (currentModelId === 'doubao' || currentModelId === 'qwen' || currentModelId === 'deepseek') ? 350 : 80;
        await new Promise(resolve => setTimeout(resolve, postInputDelay));

        ${attachmentFileName ? `// 二次确认：主阶段已 stable>=3，这里只兜底"附件还在 + send 按钮就绪"，
        // 但 send 就绪有时会滞后于 stable（图片预览渲染、aria-busy 卸载），给 30s 余量。
        const attachmentDeadline = Date.now() + 30_000;
        while (true) {
          const attachment = ${generateFileUploadStateScript(selectors, attachmentFileName)};
          if (attachment.error) return { success: false, error: attachment.error };
          // 复用原有发送路径：未匹配按钮时允许 Enter 兜底，已匹配的禁用按钮仍等待就绪。
          if (attachment.found && !attachment.busy && (!attachment.sendFound || attachment.sendReady)) break;
          if (Date.now() >= attachmentDeadline) {
            const reason = !attachment.found ? '未检测到本轮附件' : attachment.busy ? '附件仍在上传或解析' : '发送按钮仍未就绪';
            return { success: false, error: '等待附件或平台就绪超时（30 秒）：' + reason + '，未发送请求' };
          }
          await new Promise(resolve => setTimeout(resolve, 200));
        }` : ''}
        
        ${simulateEnter}
        
      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

/**
 * 「拖拽注入」专用：把 text 插入平台输入框的当前 caret（或 drop 点），不覆盖既有草稿。
 * 与 generateInsertTextScript 的差异：
 * - 后者是「整框替换」语义（统一发送/伴读注入场景，输入框视为草稿容器）；
 * - 这里是「插入」语义（拖拽投递，用户可能已在输入框写了内容）。
 * caret 定位策略（contenteditable）：
 *   1. caretRangeFromPoint(clientX, clientY) 命中输入框内 → 精确插到落点；
 *   2. 否则看 window.getSelection() 是否已锚定在输入框内（保持原光标）；
 *   3. 兜底追加到输入框末尾。
 * 多行内容优先走合成 paste 事件（Slate/Lexical 等富文本编辑器按行拆块，
 * 这是 generateInsertTextScript 的 Slate 分支实证过的可靠路径）；
 * paste 未被接管时回退 execCommand('insertText')（单行与 ProseMirror 场景可用）。
 * textarea/input：在 selectionStart/End 处做字符串拼接 + 完整受控组件事件握手
 * （与 buildTextareaInputScript 同一套 beforeinput/native setter/input/change 协议）。
 * 返回 { success, method?, error? }。
 */
export function generateInsertTextAtPointScript(
  message: string,
  modelId: string,
  selectors: ModelSelector,
  point?: { x: number; y: number }
): string {
  const findTextarea = buildFindTextareaScript(selectors)
  const pointJson = point ? JSON.stringify({ x: Math.round(point.x), y: Math.round(point.y) }) : 'null'
  const needsHandshake = modelId === 'doubao' || modelId === 'qwen' || modelId === 'deepseek'

  return `
    (async function() {
      try {
        const messageText = ${JSON.stringify(message)};
        const dropPoint = ${pointJson};

        ${findTextarea}

        textarea.focus();
        await new Promise(resolve => setTimeout(resolve, 60));

        // 追加模式（落点在末尾/输入框为空自动定位到末尾）时分隔开既有内容：
        // 块是一个内容单元，不应与草稿残文粘连成一行。
        function separatorForAppend(existingText) {
          if (!existingText || !existingText.trim()) return '';
          if (/\\n\\n\\s*$/.test(existingText)) return '';
          if (/\\n\\s*$/.test(existingText)) return '\\n';
          return '\\n\\n';
        }

        if (textarea.contentEditable === 'true' || textarea.getAttribute('contenteditable') === 'true') {
          // —— contenteditable：caret 定位 ——
          let positioned = false;
          let appendingAtEnd = false;
          if (dropPoint && (document.caretRangeFromPoint || document.caretPositionFromPoint)) {
            try {
              let range = null;
              if (document.caretRangeFromPoint) {
                range = document.caretRangeFromPoint(dropPoint.x, dropPoint.y);
              } else {
                const pos = document.caretPositionFromPoint(dropPoint.x, dropPoint.y);
                if (pos) {
                  range = document.createRange();
                  range.setStart(pos.offsetNode, pos.offset);
                  range.collapse(true);
                }
              }
              if (range && textarea.contains(range.startContainer)) {
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
                positioned = true;
              }
            } catch (e) {}
          }
          if (!positioned) {
            // 现有光标不在输入框内（或未聚焦出光标）→ 追加到末尾
            const sel = window.getSelection();
            let caretInside = false;
            if (sel && sel.rangeCount > 0) {
              const node = sel.getRangeAt(0).startContainer;
              caretInside = node === textarea || textarea.contains(node);
            }
            if (!caretInside) {
              appendingAtEnd = true;
              try {
                const range = document.createRange();
                range.selectNodeContents(textarea);
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);
              } catch (e) {}
            }
          }

          const insertPayload = appendingAtEnd
            ? separatorForAppend(textarea.innerText || textarea.textContent || '') + messageText
            : messageText;

          // —— 插入：paste 优先（富文本框架按行拆块），execCommand 兜底 ——
          let pasteHandled = false;
          try {
            const dt = new DataTransfer();
            dt.setData('text/plain', insertPayload);
            const pasteEvent = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt
            });
            pasteHandled = !textarea.dispatchEvent(pasteEvent);
          } catch (e) {}

          if (!pasteHandled && document.execCommand) {
            try {
              document.execCommand('insertText', false, insertPayload);
            } catch (e) {}
          }
          textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
          textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
          return { success: true, method: pasteHandled ? 'paste' : 'execCommand' };
        }

        if (textarea.tagName === 'TEXTAREA' || textarea.tagName === 'INPUT') {
          // —— textarea/input：selection 处拼接（坐标→字符索引无可靠映射，保持原光标位置） ——
          const start = typeof textarea.selectionStart === 'number' ? textarea.selectionStart : (textarea.value || '').length;
          const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : start;
          const oldValue = textarea.value || '';
          const atEnd = start === oldValue.length && end === oldValue.length;
          const insertPayload = atEnd ? separatorForAppend(oldValue) + messageText : messageText;
          const nextValue = oldValue.slice(0, start) + insertPayload + oldValue.slice(end);
          const nextCaret = start + insertPayload.length;

          if (${JSON.stringify(needsHandshake)}) {
            // 受控组件握手链（对齐 buildTextareaInputScript：beforeinput → native setter → input/change）
            textarea.dispatchEvent(new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              data: insertPayload,
              inputType: 'insertText'
            }));
            const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
              window.HTMLTextAreaElement.prototype, 'value'
            )?.set;
            if (nativeInputValueSetter) {
              nativeInputValueSetter.call(textarea, nextValue);
            } else {
              textarea.value = nextValue;
            }
            textarea.dispatchEvent(new InputEvent('input', {
              bubbles: true,
              cancelable: false,
              data: insertPayload,
              inputType: 'insertText'
            }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
          } else {
            textarea.value = nextValue;
            textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
            textarea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
          }
          try {
            textarea.setSelectionRange(nextCaret, nextCaret);
          } catch (e) {}
          return { success: true, method: 'textarea' };
        }

        return { success: false, error: '输入框元素类型不支持插入' };
      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

export function generateInsertTextScript(
  message: string,
  modelId: string,
  selectors: ModelSelector
): string {
  const findTextarea = buildFindTextareaScript(selectors)
  const contentEditableInput = buildContentEditableInputScript(message)
  const textareaInput = buildTextareaInputScript(message, modelId)

  return `
    (async function() {
      try {
        const messageText = ${JSON.stringify(message)};
        function normalizeText(s) {
          return (s || '').replace(/\\u200B/g, '').trim();
        }

        ${findTextarea}

        textarea.focus();
        await new Promise(resolve => setTimeout(resolve, 80));

        // 守卫：若输入框已是目标文本（或其重复），跳过注入。
        // 对 Slate/Lexical 等 contenteditable 框架尤其关键——
        // 重复执行 setSlateDomValue 会手搓 Slate 内部 DOM span，触发
        // "Cannot resolve a Slate node from DOM node" 报错。
        // 此守卫与 generateSendMessageScript 的 isAlreadySame/isRepeated 对齐。
        function readCurrentInputValue() {
          try {
            if (textarea && textarea.value !== undefined) return textarea.value;
          } catch (e) {}
          return textarea.innerText || textarea.textContent || '';
        }

        const expected = normalizeText(messageText);
        const current = normalizeText(readCurrentInputValue());
        const isAlreadySame = expected ? current === expected : current === '';
        const isRepeated = expected && current && current.length > expected.length && current.split(expected).join('') === '';

        if (!isAlreadySame || isRepeated) {
          ${contentEditableInput}
          ${textareaInput}
          else {
            const textNode = document.createTextNode(messageText);
            textarea.appendChild(textNode);
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }

        await new Promise(resolve => setTimeout(resolve, 50));
        return { success: true };

      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

/**
 * 生成"仅点击发送按钮"的注入脚本（不重新设值）。
 * 用于任务分配两段式发送的第二段：第一段已用 generateInsertTextScript 注入文本，
 * 本段只查找发送按钮并点击。
 *
 * 设计决策：
 * - 不调用 buildFindTextareaScript：该函数找不到 textarea 时会
 *   `return { success:false }` 终止整个 IIFE，而第二段只需按钮，
 *   不应被 textarea 选择器未命中拖累。
 * - 不调用 buildSimulateEnterKeyScript：它含 Enter 回退分支且依赖
 *   textarea 变量；为避免扩散改动共享函数，改为内联"按钮存在即 click，
 *   否则失败"。
 * - clickDelay 与 buildSimulateEnterKeyScript 一致。
 */
export function generateSendOnlyScript(
  modelId: string,
  selectors: ModelSelector
): string {
  const findButton = buildFindSendButtonScript(selectors)
  return `
    (async function() {
      try {
        ${findButton}
        if (!button) {
          return { success: false, error: '未找到发送按钮' };
        }
        button.focus();
        const clickDelay = (${JSON.stringify(modelId)} === 'doubao' || ${JSON.stringify(modelId)} === 'qwen' || ${JSON.stringify(modelId)} === 'deepseek') ? 500 : 50;
        await new Promise(resolve => setTimeout(resolve, clickDelay));
        button.click();
        await new Promise(resolve => setTimeout(resolve, 200));
        return { success: true, method: 'button' };
      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

export function generateClearInputScript(selectors: ModelSelector): string {
  const findTextarea = buildFindTextareaScript(selectors)
  const clearContentEditable = buildClearContentEditableScript()
  const clearTextarea = buildClearTextareaScript()

  return `
    (async function() {
      try {
        ${findTextarea}
        
        ${clearContentEditable}
        ${clearTextarea}
        
        return { success: true };
        
      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

export function generateGetInputTextScript(selectors: ModelSelector): string {
  const findTextarea = buildFindTextareaScript(selectors)

  return `
    (async function() {
      try {
        ${findTextarea}

        if (!textarea) {
          return { success: false, text: '', error: '未找到输入框' };
        }

        let text = '';
        try {
          if (textarea.value !== undefined && textarea.value !== '') {
            text = textarea.value;
          }
        } catch (e) {}

        if (!text) {
          text = textarea.innerText || textarea.textContent || '';
        }

        text = (text || '').replace(/\\u200B/g, '').trim();

        return { success: true, text: text };
      } catch (error) {
        return { success: false, text: '', error: error.message };
      }
    })();
  `
}

/** Append a node question without replacing the existing platform draft or sending it. */
export function generateAppendMindmapQuestionScript(question: string, expectedUrl: string, selectors: ModelSelector): string {
  return `(async function () {
    if (location.href !== ${JSON.stringify(expectedUrl)}) return { success: false, error: '来源页面已切换，问题草稿已保留' };
    ${buildFindTextareaScript(selectors)}
    if (location.href !== ${JSON.stringify(expectedUrl)}) return { success: false, error: '来源页面已切换，问题草稿已保留' };
    if (!textarea) return { success: false, error: '来源输入框未就绪' };
    const question = ${JSON.stringify(question)};
    textarea.focus({ preventScroll: true });
    if (textarea instanceof HTMLTextAreaElement || textarea instanceof HTMLInputElement) {
      const original = textarea.value;
      const value = original + (original ? '\\n\\n' : '') + question;
      const prototype = textarea instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (!setter) return { success: false, error: '无法安全追加，请先处理来源草稿' };
      setter.call(textarea, value);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.setSelectionRange(value.length, value.length);
      return { success: true };
    }
    if (!textarea.isContentEditable) return { success: false, error: '无法安全追加，请先处理来源草稿' };
    const existing = textarea.innerText || textarea.textContent || '';
    const range = document.createRange(); range.selectNodeContents(textarea); range.collapse(false);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    if (!document.execCommand('insertText', false, (existing.trim() ? '\\n\\n' : '') + question)) return { success: false, error: '平台不支持安全追加，请先处理原草稿' };
    return { success: true };
  })();`
}

export function generateEnableDeepResearchScript(config: ResearchModeConfig): string {
  const helpers = buildDeepResearchHelperFunctions()
  const steps = buildDeepResearchStepsScript(config.steps || [])

  return `
    (async function() {
      try {
        const config = ${JSON.stringify(config)};
        
        ${helpers}
        ${steps}
        
        if (config.button) {
          const button = document.querySelector(config.button);
          if (!button) {
            return { success: false, error: '未找到 Deep Research 按钮' };
          }
          
          button.click();
          
          return { success: true };
        }
        
        return { success: false, error: '无效的 Deep Research 配置' };
      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

export function generateDisableDeepResearchScript(config: ResearchModeConfig): string {
  const helpers = buildDeepResearchHelperFunctions()

  return `
    (async function() {
      try {
        const config = ${JSON.stringify(config)};
        
        ${helpers}
        
        if (config.cancelSteps && config.cancelSteps.length > 0) {
          let didSuccessStep = false;
          for (const step of config.cancelSteps) {
            let element = null;
            let attempts = 0;
            const maxAttempts = 10;
            while (!element && attempts < maxAttempts) {
              element = findElement(step.selector, step.text, step);
              if (!element) {
                await new Promise(r => setTimeout(r, 200));
                attempts++;
              }
            }
            if (!element && step && step.menuOpenerFallback) {
              element = findMenuOpener();
            }
            if (!element) {
              if (step && step.optional) {
                continue;
              }
              return { success: false, error: '步骤执行失败: 未找到元素 ' + step.selector };
            }
            if (alreadyInState(step, element)) {
              if (!step || step.countsAsSuccess !== false) {
                didSuccessStep = true;
              }
              continue;
            }
            element.scrollIntoView({ block: 'center', inline: 'center' });
            element.focus();
            simulateClick(element);
            if (!step || step.countsAsSuccess !== false) {
              didSuccessStep = true;
            }
            const delay = step.delay || 500;
            await new Promise(r => setTimeout(r, delay));
          }
          if (!didSuccessStep) {
            return { success: false, error: '未完成目标操作' };
          }
          return { success: true };
        }
        
        return { success: false, error: '无效的取消配置' };
      } catch (error) {
        return { success: false, error: error.message };
      }
    })();
  `
}

/**
 * 生成"按 imageDownload.steps 触发网页内置下载"的注入脚本。
 * 复用深度研究步骤族的 findElement/simulateClick；支持 step.hover 模式。
 * 跑完 steps 后若配置了 closePreviewSelector，自动关预览（best-effort）。
 * 返回 { success, clicked } —— clicked 表示下载按钮步骤是否执行成功；
 * 真正落盘由主进程 will-download 统计。
 */
export function generateClickDownloadButtonsScript(selectors: ModelSelector): string {
  const helpers = buildDeepResearchHelperFunctions()
  const config = selectors.imageDownload || { steps: [] }

  return `
    (async function() {
      try {
        const config = ${JSON.stringify(config)};
        ${helpers}

        // 后台窗口里图片常已完成加载（naturalWidth>0）但布局高度为 0：
        // 这类节点是"可下载的生图"，不能按布局尺寸过滤掉。
        function isLoadedImageNode(el) {
          try {
            if (!el || !el.isConnected) return false;
            if (el.tagName === 'IMG') return (el.naturalWidth || 0) > 0 && (el.naturalHeight || 0) > 0;
            if (el.tagName === 'BUTTON') {
              var img = el.querySelector('img');
              return !!(img && img.naturalWidth > 0 && img.naturalHeight > 0);
            }
            return false;
          } catch (e) {
            return false;
          }
        }

        // 自定义 findLatestElement：从后往前查找元素，从而自动锁定最新的消息或生图
        function findLatestElement(selector, text, opts) {
          var o = (opts && typeof opts === 'object') ? opts : { exact: !!opts };

          function matchText(content, ariaLabel) {
            var flags = o.caseSensitive ? '' : 'i';
            var targets = o.regex
              ? [o.regex]
              : (text != null ? (Array.isArray(text) ? text : [text]) : []);
            var excludeList = o.exclude || [];
            for (var ei = 0; ei < excludeList.length; ei++) {
              try { if (new RegExp(excludeList[ei], flags).test(content) || new RegExp(excludeList[ei], flags).test(ariaLabel)) return false; } catch (e) {}
            }
            for (var ti = 0; ti < targets.length; ti++) {
              var t = targets[ti];
              if (o.regex) {
                var pat = t;
                if (o.wordBoundary !== false) {
                  if (!/^\\^/.test(pat)) pat = '\\b(?:' + pat + ')';
                  if (!/\\$$/.test(pat)) pat = pat + '\\b';
                }
                try {
                  var re = new RegExp(pat, flags);
                  if (re.test(content) || re.test(ariaLabel)) return true;
                } catch (e) {}
              } else if (o.exact) {
                if (content === t || ariaLabel === t) return true;
              } else {
                var lc = (content || '').toLowerCase();
                var la = (ariaLabel || '').toLowerCase();
                var lt = String(t).toLowerCase();
                if (lc.includes(lt) || la.includes(lt)) return true;
              }
            }
            return false;
          }

          var selectorList = Array.isArray(selector) ? selector : [selector];
          for (var si = 0; si < selectorList.length; si++) {
            var sel = selectorList[si];
            var elements = null;
            try {
              elements = document.querySelectorAll(sel);
            } catch (e) {
              continue;
            }
          
            if (!text && !o.regex) {
              for (var vi = elements.length - 1; vi >= 0; vi--) {
                var vel = elements[vi];
                // 后台无头窗口 visibilityState=hidden 时，ChatGPT 生图卡片会被压成 0×0，
                // 但节点仍连接在 DOM 且有真实图片。生图下载场景允许这类未布局的图片节点。
                if (vel.getBoundingClientRect().width > 0 || vel.offsetParent !== null || isLoadedImageNode(vel)) {
                  return normalizeClickable(vel, o.exact);
                }
              }
              // requireVisible：生图下载必须点真实可见的按钮；预览关闭时下载按钮常驻 DOM
              // 但宽度为 0，若回退到隐藏元素，点击无效却会被误判为已触发下载。
              if (elements && elements[0] && !o.requireVisible) {
                return normalizeClickable(elements[elements.length - 1], o.exact);
              }
              continue;
            }
          
            for (var mi = elements.length - 1; mi >= 0; mi--) {
              var el = elements[mi];
              if (el.getBoundingClientRect().width === 0 && el.offsetParent === null && !isLoadedImageNode(el)) {
                continue;
              }
              var content = (el.innerText || el.textContent || '').trim();
              var ariaLabel = el.getAttribute('aria-label') || el.getAttribute('title') || '';
              if (matchText(content, ariaLabel)) {
                return normalizeClickable(el, o.exact);
              }
            }
          }
          return null;
        }

        if (!config.steps || !config.steps.length) return { success: false, error: '未配置下载步骤', clicked: 0 };

        const revealedElements = [];
        function revealStepElements(step) {
          if (!step.revealSelector) return;
          try {
            const candidates = document.querySelectorAll(step.revealSelector);
            for (let ri = 0; ri < candidates.length; ri++) {
              const candidate = candidates[ri];
              if (!candidate || !candidate.style) continue;
              if (!revealedElements.some(function(entry) { return entry.element === candidate; })) {
                revealedElements.push({ element: candidate, display: candidate.style.display });
              }
              candidate.style.display = step.revealDisplay || 'flex';
            }
          } catch (e) { /* 无效选择器按无浮层处理 */ }
        }
        function restoreRevealedElements() {
          for (let ri = 0; ri < revealedElements.length; ri++) {
            try {
              revealedElements[ri].element.style.display = revealedElements[ri].display;
            } catch (e) { /* 页面已重渲染 */ }
          }
        }

        let clickedAction = false;
        try {
        for (let i = 0; i < config.steps.length; i++) {
          const step = config.steps[i];
          if (step.skipIfVisible) {
            let alreadyVisible = false;
            try {
              const candidates = document.querySelectorAll(step.skipIfVisible);
              for (let ci = 0; ci < candidates.length; ci++) {
                const candidate = candidates[ci];
                const rect = candidate.getBoundingClientRect();
                if ((rect.width > 0 && rect.height > 0) || isLoadedImageNode(candidate)) {
                  alreadyVisible = true;
                  break;
                }
              }
            } catch (e) { /* 无效选择器按未打开处理 */ }
            if (alreadyVisible) continue;
          }
          let element = null;
          let attempts = 0;
          while (!element && attempts < 10) {
            // requireVisible：点击型步骤不允许回退到隐藏元素（见 findLatestElement 注释）。
            element = findLatestElement(step.selector, step.text, Object.assign({}, step, { requireVisible: true }));
            if (!element) {
              await new Promise(r => setTimeout(r, 200));
              attempts++;
            }
          }
          if (!element) {
            if (step.optional) continue;
            return {
              success: false,
              error: '未找到元素(步骤' + (i + 1) + '): ' + (Array.isArray(step.selector) ? step.selector.join(', ') : step.selector),
              clicked: 0
            };
          }
          element.scrollIntoView({ block: 'center', inline: 'center' });
          if (step.hover) {
            element.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
            element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
          } else {
            simulateClick(element);
            clickedAction = true;
          }
          revealStepElements(step);
          await new Promise(r => setTimeout(r, step.delay || 300));
        }

        if (config.closePreviewSelector) {
          try {
            const closeBtn = document.querySelector(config.closePreviewSelector);
            if (closeBtn) closeBtn.click();
          } catch (e) { /* 忽略 */ }
        }

        // 只有全部步骤都完成才代表下载动作已执行；中途失败返回 clicked=0，
        // 避免主进程为一个根本没触发的下载等待 30 秒后报"失败"。
        return { success: clickedAction, clicked: clickedAction ? 1 : 0 };
        } finally {
          restoreRevealedElements();
        }
      } catch (error) {
        return { success: false, clicked: 0, error: String(error?.message ?? error) };
      }
    })();
  `
}

/**
 * 生成"提取当前 webview 最新回复中生图"的注入脚本：
 * 在页内把 img.src / canvas / a[download] / blob: 统一转成 {src, mime?} 数组返回；
 * selectors.messageContainer 用于定位最新回复气泡。
 */
export function generateExtractImagesScript(selectors: ModelSelector, genImageOnly = false): string {
  const messageContainer = JSON.stringify(selectors.messageContainer || [])
  return `
    (async function() {
      try {
        const messageContainerSelectors = ${messageContainer};
        const imageContainer = ${JSON.stringify(selectors.imageDownload?.imageContainer || '')};
        const genImageOnly = ${genImageOnly};
        function isElementVisible(el) {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
        }
        function findLatestContainer(out) {
          // 生图产物优先认"生图专用容器"（generated-image-gallery / message_image_content /
          // mdbox_image 等）。普通 messageContainer（文本气泡/markdown）里可能混入用户上传
          // 附件的回显缩略图，会被 imageReady 误判成"已生成"提前 stable——所以专用容器
          // 先单独探测；全部不命中才回落 messageContainer（兜底直存场景）。
          var genImageContainerSelectors = imageContainer ? [imageContainer] : [
            '[data-testid="generated-image-gallery"]',
            '[data-testid="generated-image-preview"]',
            'button[aria-label^="已生成图像"]',
            'button[aria-label^="Generated image"]',
            '[data-testid="message_image_content"]',
            '[data-testid="mdbox_image"]',
            '[class*="image-box-grid"]',
            // gemini: generated-image Angular 组件 / attachment-container.generated-images
            'generated-image',
            'single-image.generated-image',
            'div.generated-images',
            'download-generated-image-button',
            // qwen: card_card_ai_generate_image / imageItem-（改版后类名会变，给多候选）
            '.card_card_ai_generate_image',
            '[class*="imageItem-"]',
            '[class*="imageWrapper-"]',
            // yiyan: _final-image_xxx（hash 后缀，class 前缀匹配）
            '[class*="_final-image_"]',
            // yuanbao: 生图 swiper 卡片
            '.dic-card-item',
            'img.dic-card-item__img',
            // grok: 生图 assets CDN img 容器（.message-content 内，messageContainer 可命中）
            'img[src*="assets.grok.com"][src*="generated"]'
          ];
          for (var gi = 0; gi < genImageContainerSelectors.length; gi++) {
            var genAll = document.querySelectorAll(genImageContainerSelectors[gi]);
            for (var gj = genAll.length - 1; gj >= 0; gj--) {
              // 后台无头窗口的 visibilityState=hidden，ChatGPT 生图画廊会保留真实 img/blob，
              // 但容器被压成 0 高（布局未计算）。genImageOnly 探针必须按"已加载图片节点"
              // 判定，而不是布局可见性，否则会把已生成图误判为空并空等/误报。
              // 容器选择器本身可能就是 img（如 grok 的 assets.grok.com img）。
              var genHasImage = genAll[gj].tagName === 'IMG'
                ? !!(genAll[gj].naturalWidth && genAll[gj].naturalHeight)
                : !!genAll[gj].querySelector('img[src], canvas');
              if (isElementVisible(genAll[gj]) || (genImageOnly && genHasImage)) {
                if (out) { out.sel = genImageContainerSelectors[gi]; }
                return genAll[gj];
              }
            }
          }
          if (imageContainer) return null;
          for (const sel of messageContainerSelectors) {
            const all = document.querySelectorAll(sel);
            for (let i = all.length - 1; i >= 0; i--) {
              if (isElementVisible(all[i])) { if (out) { out.sel = sel; } return all[i]; }
            }
          }
          // 专用容器与 messageContainer 都不命中时：
          // genImageOnly（生图探针）到此为止返回 null——不落 document.body，
          // 否则会把用户上传附件的回显缩略图当"已生成"产物（chatgpt 实测踩过）。
          // 非生图探针（兜底直存）仍可落 body 拿全图。
          if (genImageOnly) return null;
          return document.body;
        }
        function inferMime(src) {
          const dataMatch = src.match(/^data:(image\\/[a-zA-Z0-9.+-]+);/);
          if (dataMatch) return dataMatch[1];
          const extMatch = src.match(/\\.(png|jpe?g|webp|gif|bmp|svg)(?:\\?|#|$)/i);
          if (extMatch) {
            const e = extMatch[1].toLowerCase();
            if (e === 'jpg') return 'image/jpeg';
            return 'image/' + e;
          }
          return 'image/png';
        }
        function blobToDataUrl(blobUrl) {
          return fetch(blobUrl).then(function(r){ return r.blob(); }).then(function(b){
            return new Promise(function(resolve, reject){
              var fr = new FileReader();
              fr.onload = function(){ resolve(fr.result); };
              fr.onerror = function(){ reject(fr.error); };
              fr.readAsDataURL(b);
            });
          });
        }

        var containerInfo = { sel: '' };
        var root = findLatestContainer(containerInfo);
        var seen = Object.create(null);
        var images = [];

        if (!root) {
          return { success: true, images: [], containerSel: containerInfo.sel || 'none' };
        }

        // 上传附件回显排除：用户消息气泡里的 img 不是生图产物。
        // --image 上传的图在用户气泡/composer 区渲染，若容器兜底扫到它们会误判。
        var userBubbleSel = '[data-message-author-role="user"],[data-role="user"],[data-turn="user"],[data-testid="user-message"],user-query,.user-query,[class*="user-message" i],[class*="user-bubble" i]';
        function isInUserBubble(el) {
          try { return !!(el.closest && el.closest(userBubbleSel)); } catch (e) { return false; }
        }

        // 生成中骨架/占位内的 img 属于"过程产物"：容器 data-finished=false、
        // 或祖先带 placeholder/skeleton/loading 标记时，不当成最终生图。
        function isInProgressArtifact(el) {
          try {
            var finished = el.closest && el.closest('[data-finished="false"]');
            if (finished) return true;
            var ph = el.closest && el.closest('[class*="placeholder" i],[class*="skeleton" i],[class*="imagegen-loading" i],[data-testid*="placeholder" i]');
            if (ph) {
              // 但已完成的高清图（如 chatgpt generated-image-preview 内部 img）不算过程产物
              var done = el.closest && el.closest('[data-testid="generated-image-preview"],button[aria-label^="已生成图像"],button[aria-label^="Generated image"],[data-testid="message_image_content"],[data-testid="mdbox_image"]');
              if (!done) return true;
            }
          } catch (e) {}
          return false;
        }

        var imgs = root.querySelectorAll('img');
        for (var i = 0; i < imgs.length; i++) {
          var img = imgs[i];
          if (isInUserBubble(img)) continue;
          if (isInProgressArtifact(img)) continue;
          var src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
          if (!src) continue;
          // genImageOnly 只认真正加载完成的图：后台窗口布局高度为 0 是正常现象，
          // 用 naturalWidth/naturalHeight 判断资源是否就绪，而不是 getBoundingClientRect。
          if (genImageOnly && (!img.naturalWidth || !img.naturalHeight) && !/^data:/.test(src)) continue;
          // 过滤小图标/头像（data:/blob: 不过滤尺寸，因为是生成的图）
          var nw = img.naturalWidth || 0;
          if (nw && nw < 100 && !/^data:/.test(src) && !/^blob:/.test(src)) continue;
          if (seen[src]) continue;
          seen[src] = true;
          images.push({ src: src, mime: inferMime(src) });
        }

        var canvases = root.querySelectorAll('canvas');
        for (var c = 0; c < canvases.length; c++) {
          try {
            var dataUrl = canvases[c].toDataURL('image/png');
            if (dataUrl && !seen[dataUrl]) {
              seen[dataUrl] = true;
              images.push({ src: dataUrl, mime: 'image/png' });
            }
          } catch (e) { /* canvas 跨域 tainted，跳过 */ }
        }

        var anchors = root.querySelectorAll('a[download], a[href$=".png" i], a[href$=".jpg" i], a[href$=".jpeg" i], a[href$=".webp" i]');
        for (var a = 0; a < anchors.length; a++) {
          var href = anchors[a].href || '';
          if (!href || seen[href]) continue;
          seen[href] = true;
          images.push({ src: href, mime: inferMime(href) });
        }

        // 4) blob: 转 data:（必须在页内做，主进程跨进程拿不到 blob）
        for (var k = 0; k < images.length; k++) {
          if (/^blob:/.test(images[k].src)) {
            try {
              var dataUrl2 = await blobToDataUrl(images[k].src);
              images[k].src = dataUrl2;
              images[k].mime = inferMime(dataUrl2);
            } catch (e) {
              // 转换失败，保留 blob: src，主进程会记录失败
            }
          }
        }

        return { success: true, images: images, containerSel: containerInfo.sel || '' };
      } catch (error) {
        return { success: false, images: [], error: String(error?.message ?? error) };
      }
    })();
  `;
}

export function generateGetLatestResponseScript(selectors: ModelSelector, assistantOnly = false): string {
  const htmlToMarkdownScript = getHtmlToMarkdownScript()
  const findSourceList = buildFindSourceListFunction()
  const geminiSources = buildGeminiSourceLinksScript()
  const qwenSources = buildQwenSourceLinksScript()

  return `
    (async function() {
      try {
        ${htmlToMarkdownScript}
        
        ${findSourceList}

        function isElementVisible(el) {
          try {
            if (!el || !el.isConnected) return false;
            const rect = el.getBoundingClientRect();
            if (!rect || rect.width <= 0 || rect.height <= 0) return false;
            const style = window.getComputedStyle(el);
            if (!style) return false;
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const opacity = Number(style.opacity || '1');
            if (!Number.isNaN(opacity) && opacity <= 0.01) return false;
            return true;
          } catch {
            return false;
          }
        }

        function htmlStringToMarkdown(html) {
          try {
            const temp = document.createElement('div');
            temp.innerHTML = html || '';
            try {
              const nodes = temp.querySelectorAll('style,script,noscript,meta,link,head,title');
              nodes.forEach(n => n.remove());
            } catch {}
            const md = htmlToMarkdown(temp);
            return (md || '').trim();
          } catch {
            return '';
          }
        }

        function looksLikeHtmlSource(text) {
          try {
            const t = (text || '').trim();
            if (!t) return false;
            if (/<!doctype\\s+html/i.test(t)) return true;
            if (/<html[\\s>]/i.test(t)) return true;
            if (t.startsWith('<') && /<\\/?[a-z][\\s\\S]*?>/i.test(t)) return true;
            return false;
          } catch {
            return false;
          }
        }

        function extractReportFromContainer(container) {
          if (!container) return '';

          try {
            if (container.shadowRoot) {
              const md = htmlToMarkdown(container.shadowRoot);
              if (md && md.trim()) return md.trim();
            }
          } catch {}

          try {
            if (document.createTreeWalker) {
              const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT);
              let node = walker.currentNode;
              while (node) {
                const el = node;
                if (el && el.shadowRoot) {
                  try {
                    const md = htmlToMarkdown(el.shadowRoot);
                    if (md && md.trim()) return md.trim();
                  } catch {}
                }
                node = walker.nextNode();
              }
            }
          } catch {}

          try {
            const iframe = (container.tagName && container.tagName.toLowerCase && container.tagName.toLowerCase() === 'iframe')
              ? container
              : (container.querySelector && container.querySelector('iframe'));
            if (iframe) {
              try {
                const srcdoc = iframe.getAttribute && iframe.getAttribute('srcdoc');
                if (srcdoc) {
                  const md = htmlStringToMarkdown(srcdoc);
                  if (md) return md;
                }
              } catch {}

              try {
                const doc = iframe.contentDocument;
                if (doc && doc.body) {
                  const html = doc.body.innerHTML || doc.documentElement.outerHTML || '';
                  const md = htmlStringToMarkdown(html);
                  if (md) return md;
                }
              } catch {}
            }
          } catch {}

          try {
            const md = htmlToMarkdown(container);
            if (md && md.trim()) return md.trim();
          } catch {}

          try {
            try {
              const codeNodes = container.querySelectorAll ? container.querySelectorAll('pre,code,textarea') : [];
              for (const node of Array.from(codeNodes || [])) {
                const codeText = ((node.value || node.textContent || '') + '').trim();
                if (codeText && looksLikeHtmlSource(codeText)) {
                  const md = htmlStringToMarkdown(codeText);
                  if (md && md.trim()) return md.trim();
                }
              }
            } catch {}

            const text = (container.innerText || container.textContent || '').replace(/\\u200B/g, '').trim();
            if (looksLikeHtmlSource(text)) {
              const md = htmlStringToMarkdown(text);
              if (md && md.trim()) return md.trim();
            }
            return text;
          } catch {
            return '';
          }
        }

        const reportSelectors = ${JSON.stringify(selectors.reportContainer || [])};
        if (reportSelectors && reportSelectors.length > 0) {
          function findVisibleElementBySelector(selector) {
            let candidate = null;
            try {
              candidate = document.querySelector(selector);
            } catch {
              candidate = null;
            }
            if (candidate && isElementVisible(candidate)) return candidate;

            const docRoot = document.body || document.documentElement;
            if (!docRoot || !document.createTreeWalker) return null;
            try {
              const walker = document.createTreeWalker(docRoot, NodeFilter.SHOW_ELEMENT);
              let node = walker.currentNode;
              while (node) {
                const el = node;
                if (el && el.shadowRoot) {
                  try {
                    const inShadow = el.shadowRoot.querySelector(selector);
                    if (inShadow && isElementVisible(inShadow)) return inShadow;
                  } catch {}
                }
                node = walker.nextNode();
              }
            } catch {}
            return null;
          }

          let reportRoot = null;
          for (const selector of reportSelectors) {
            const candidate = findVisibleElementBySelector(selector);
            if (candidate) {
              reportRoot = candidate;
              break;
            }
          }

          if (reportRoot) {
            const reportTextLen = ((reportRoot.innerText || reportRoot.textContent || '') + '').replace(/\\u200B/g, '').trim().length;
            const reportHtmlLen = ((reportRoot.innerHTML || '') + '').length;
            if (reportTextLen >= 20 || reportHtmlLen >= 200) {
              const reportMd = extractReportFromContainer(reportRoot);
              if (reportMd && reportMd.trim().length >= 20) {
                return reportMd.trim();
              }
            }
          }
        }
        
        const containerSelectors = Array.from(new Set([
          ...${JSON.stringify(selectors.messageContainer)},
          ...(${JSON.stringify(responseMessageSelectors)}[location.hostname] || [])
        ]));
        let allMatches = [];
        
        function safeQueryAll(root, selector) {
          try {
            return Array.from(root.querySelectorAll(selector));
          } catch {
            return [];
          }
        }
        
        for (const selector of containerSelectors) {
          allMatches.push(...safeQueryAll(document, selector));
        }
        
        if (allMatches.length === 0) {
          const docRoot = document.body || document.documentElement;
          if (docRoot && document.createTreeWalker) {
            const walker = document.createTreeWalker(docRoot, NodeFilter.SHOW_ELEMENT);
            let node = walker.currentNode;
            while (node) {
              const el = node;
              if (el && el.shadowRoot) {
                for (const selector of containerSelectors) {
                  allMatches.push(...safeQueryAll(el.shadowRoot, selector));
                }
              }
              node = walker.nextNode();
            }
          }
        }
        
        if (!allMatches || allMatches.length === 0) {
          return '';
        }
        
        const unique = [];
        const seen = new Set();
        for (const el of allMatches) {
          if (!el || seen.has(el)) continue;
          // 用户气泡排除名单须含 chatgpt 2026-12 新 DOM 的 group/user-message 类（data-message-author-role 已失效）。
          if (${assistantOnly} && el.closest('textarea,input,[contenteditable="true"],[data-message-author-role="user"],[data-role="user"],[data-testid="user-message"],[data-testid="send_message"],user-query,.user-query,[class*="group/user-message"]')) continue;
          seen.add(el);
          unique.push(el);
        }
        
        function isVisible(element) {
          try {
            if (!element || !element.isConnected) return false;
            // 不做几何检查（getClientRects/boundingRect）：无头后台会话窗口不产帧，
            // chatgpt 2026-12 的虚拟化会话流用 content-visibility 跳过视口外/未渲染 turn 的布局，
            // 几何探针会把"已生成但未排版"的回复误判为不可见，回复采集因此采空挂死。
            // 文本提取本身不依赖布局（innerText/innerHTML 对跳过排版的子树仍可用），
            // 这里只排除语义上隐藏的元素。
            if (element.closest && element.closest('[hidden],[aria-hidden="true"]')) return false;
            let cur = element;
            while (cur && cur.nodeType === 1) {
              const style = window.getComputedStyle(cur);
              if (!style) return false;
              if (style.display === 'none' || style.visibility === 'hidden') return false;
              const opacity = Number(style.opacity || '1');
              if (!Number.isNaN(opacity) && opacity <= 0.01) return false;
              cur = cur.parentElement;
            }
            return true;
          } catch {
            return false;
          }
        }
        
        unique.sort((a, b) => {
          if (a === b) return 0;
          const pos = a.compareDocumentPosition(b);
          if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
          if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
          return 0;
        });

        if (location.hostname === 'muse.ai') {
          // Muse 可以先发一条进度、再发最终气泡。生成期间不发布中途文本，
          // 完成后保留最后一条正文，即使它比通用提取的长度阈值短。
          const busy = safeQueryAll(document, ${JSON.stringify(generationStopSelectors.muse.join(','))}).some(isVisible);
          if (busy) return '';
          const body = unique.findLast(el => isVisible(el) && (el.innerText || el.textContent || '').trim());
          return body ? (htmlToMarkdown(body).trim() || (body.innerText || body.textContent || '').trim()) : '';
        }
        
        const disallowedSelector = 'textarea,input,[contenteditable="true"],rich-textarea';
        let lastMessage = null;
        
        for (let i = unique.length - 1; i >= 0; i--) {
          const el = unique[i];
          if (!el) continue;
          if (!isVisible(el)) continue;
          try {
            if (el.matches && el.matches(disallowedSelector)) continue;
            if (el.closest && el.closest(disallowedSelector)) continue;
          } catch {
          }
          const text = ((el.innerText || el.textContent || '') + '').replace(/\\u200B/g, '').trim();
          if (text.length < 2) continue;
          lastMessage = el;
          break;
        }
        
        if (!lastMessage) {
          return '';
        }

        function findMergedContentRoot(el) {
          try {
            let cur = el;
            let steps = 0;
            while (cur && steps < 20) {
              const id = (cur.id || '').trim();
              if (id && /^markdown-content-[0-9]+$/i.test(id)) {
                return cur;
              }
              cur = cur.parentElement;
              steps++;
            }
          } catch {}
          return null;
        }

        // 豆包(Doubao) 多块合并：一条助手回复被拆成多个并列渲染块，末块常只是收尾提示，
        // 取"最后一个可见候选"会只抓到末块。解法：向上找第一个 querySelectorAll 命中
        // >=2 个回复块的祖先（即单轮容器）并到此为止——更上层是跨多轮的根容器，
        // 爬过去会把全部历史对话抓下来；更近的祖先只含末块自己，所以第一个 >=2 的层
        // 就是单轮容器，无需长度守卫。
        function findDoubaoMultiBlockRoot(el) {
          try {
            const blockSel = '[data-streaming], .md-box-root';
            let cur = el;
            let steps = 0;
            while (cur && steps < 6) {
              cur = cur.parentElement;
              steps++;
              if (!cur) break;
              // 2026-11 实测修正：用户气泡与 AI 回复共用 .md-box-root/[data-streaming] 渲染内核。
              // 原实现把用户块计入块数，第一轮对话时 2 块（用户+AI）立即使容器判定成立，
              // 容器一路吞并用户提问。对策：①含用户消息（send_message）的祖先即视为越界，
              // 停止上爬；②块计数只统计 AI 侧（不在 send_message 子树内）。
              try {
                if (cur.querySelector && cur.querySelector('[data-testid="send_message"]')) break;
              } catch {}
              let blockCount = 0;
              try {
                for (const blk of cur.querySelectorAll(blockSel)) {
                  if (blk.closest && blk.closest('[data-testid="send_message"]')) continue;
                  blockCount++;
                }
              } catch {
                blockCount = 0;
              }
              if (blockCount >= 2) {
                return cur;
              }
            }
          } catch {}
          return null;
        }

        try {
          const root = findMergedContentRoot(lastMessage);
          if (root && root !== lastMessage) {
            const rootText = ((root.innerText || root.textContent || '') + '').replace(/\\u200B/g, '').trim();
            const lastText = ((lastMessage.innerText || lastMessage.textContent || '') + '').replace(/\\u200B/g, '').trim();
            const childCount = root.children ? root.children.length : 0;
            if (childCount >= 2 && rootText.length >= Math.max(50, Math.floor(lastText.length * 1.5))) {
              lastMessage = root;
            }
          }
        } catch {}

        try {
          const dbRoot = findDoubaoMultiBlockRoot(lastMessage);
          if (dbRoot && dbRoot !== lastMessage) {
            lastMessage = dbRoot;
          }
        } catch {}

        let content = htmlToMarkdown(lastMessage);
        
        if (content.trim().length < 20) {
          for (let i = unique.length - 2; i >= 0; i--) {
            const el = unique[i];
            if (!el || !isVisible(el)) continue;
            const text = ((el.innerText || el.textContent || '') + '').replace(/\\u200B/g, '').trim();
            if (text.length < 20) continue;
            lastMessage = el;
            content = htmlToMarkdown(lastMessage);
            if (content.trim().length >= 20) break;
          }
        }
        
        // 如果 Markdown 转换效果不好，回退到纯文本
        if (content.trim().length === 0) {
          content = lastMessage.innerText || lastMessage.textContent || '';
        }
        
        ${geminiSources}

        ${qwenSources}

        return content.trim();
      } catch (error) {
        console.error('获取回复失败:', error);
        return '';
      }
    })();
  `
}

export interface MindmapResponse {
  text: string
  source: 'editor' | 'code' | 'message' | 'virtual-dom' | 'empty'
  editorCount: number
  codeCount: number
  messageCount: number
  documentCount?: number
  formatError?: string
  messageId?: string
  messageIds?: string[]
  baselineConnected?: boolean
  candidates?: Array<Pick<MindmapResponse, 'text' | 'source'>>
}

/** 导图读取最新助手回复；还原渲染后的标题和列表，兼容已有代码块输出。 */
export function generateMindmapResponseScript(selectors: ModelSelector, mode: 'markdown' | 'edits' = 'markdown', freezeBaseline = false, tagName = 'mindmap'): string {
  return String.raw`
    (async function () {
      ${getHtmlToMarkdownScript()}
      const config = ${JSON.stringify(mindmapCodeSelectors)};
      const tagName = ${JSON.stringify(tagName)};
      const tags = ${JSON.stringify(MINDMAP_TAGS)};
      const editTags = ${JSON.stringify(MINDMAP_EDIT_TAGS)};
      const rewriteTags = ${JSON.stringify(MINDMAP_REWRITE_TAGS)};
      const candidates = new Set();
      for (const selector of [...${JSON.stringify(selectors.messageContainer)}, ...(${JSON.stringify(responseMessageSelectors)}[location.hostname] || []), config.messages]) {
        try {
          for (const el of document.querySelectorAll(selector)) {
            if (el.closest(config.excluded)) continue;
            // 后台窗口不要求消息参与可见布局；只依赖 DOM 连接和助手角色。
            if (!el.isConnected) continue;
            candidates.add(el);
          }
        } catch {}
      }
      const roots = Array.from(candidates).filter(el => !Array.from(candidates).some(other => other !== el && other.contains(el)));
      roots.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      const root = roots[roots.length - 1];
      const trackerKey = Symbol.for('__mm_mr');
      const tracker = window[trackerKey] ||= { ids: new WeakMap(), sequence: 0, baseline: null };
      const idFor = el => {
        const owner = el.closest('[data-message-id],[data-turn-id],[data-testid^="conversation-turn-"],message-content');
        const stable = owner?.getAttribute('data-message-id') || owner?.getAttribute('data-turn-id') || owner?.getAttribute('data-testid') || owner?.id || el.id;
        if (stable) return 'stable:' + stable;
        if (!tracker.ids.has(el)) tracker.ids.set(el, 'dom:' + ++tracker.sequence);
        return tracker.ids.get(el);
      };
      if (${freezeBaseline}) tracker.baseline = root || null;
      // Keep reply identity on the turn container, but read the formal answer instead of its reasoning UI.
      const bodySelector = config.replyBodies[location.hostname];
      const body = root && bodySelector ? (root.matches(bodySelector) ? root : root.querySelector(bodySelector)) || root : root;
      const editors = body ? Array.from(body.querySelectorAll(config.editors)).filter(el => !el.closest(config.excluded)) : [];
      const codeCandidates = body ? Array.from(body.querySelectorAll(config.nativeCode)).filter(el => !el.closest(config.excluded) && !el.closest(config.editors) && !el.querySelector(config.editors)) : [];
      // pre and its nested code are the same logical document.
      const codes = codeCandidates.filter(el => !codeCandidates.some(other => other !== el && other.contains(el)));
      const collected = [];
      const documents = [];
      let documentCount = editors.length + codes.length;
      const add = (text, source) => {
        if (typeof text !== 'string' || !text.trim() || collected.some(item => item.text === text)) return;
        collected.push({ text, source });
      };
      const result = (text, source) => ({ text, source, editorCount: editors.length, codeCount: codes.length, documentCount, messageCount: roots.length, messageId: root ? idFor(root) : '', messageIds: roots.map(idFor), baselineConnected: !!tracker.baseline?.isConnected, candidates: collected });
      const isOutline = text => {
        const unescaped = new RegExp('&lt;(\\\\/?' + tagName + ')&gt;', 'g');
        const normalized = text.replace(unescaped, '<$1>');
        return normalized.includes('<' + tagName + '>') || normalized.includes('</' + tagName + '>');
      };
      let missingEditorModel = false;
      for (const editor of editors) {
        let modelRead = false;
        let modelText = '';
        const content = editor.querySelector(config.content);
        for (const node of [content, editor]) {
          if (!node) continue;
          try {
            // 对应 CodeMirror 6 新旧版本的 EditorView.findFromDOM 路径。
            const view = node.cmView?.rootView?.view || node.cmView?.view || node.cmTile?.root?.view;
            const doc = view?.state?.doc;
            if (!doc || typeof doc.toString !== 'function') continue;
            const text = doc.toString();
            if (!modelRead) modelText = text;
            modelRead = true;
            add(text, 'editor');
          } catch {}
        }
        if (!modelRead) missingEditorModel = true;
        else documents.push({ text: modelText, source: 'editor' });
      }
      for (const code of codes) {
        const content = code.querySelector(config.nativeContent) || code;
        add(content.textContent || '', 'code');
        // 普通代码框可能通过块元素或 br 显示换行；原始 textContent 不一定保留这些行边界。
        add(content.innerText || '', 'code');
        documents.push({ text: content.textContent || content.innerText || '', source: 'code' });
      }
      if (${JSON.stringify(mode)} === 'edits') {
        // Read the latest reply's complete code document; surrounding UI is not a replacement payload.
        if (missingEditorModel) return result('', 'virtual-dom');
        // Physical nodes can include reasoning examples or duplicate presentations.
        // Accept one distinct tagged document in this latest reply, never pick among different results.
        const unique = new Map();
        const isModification = text => {
          const normalized = text.replace(/<\s*(\/?)\s*(mindmap_edits|mindmap_rewrite)\s*>/gi, (_, slash, name) => '<' + slash + name.toLowerCase() + '>');
          return [editTags, rewriteTags].some(tag => normalized.includes(tag.begin) || normalized.includes(tag.end));
        };
        for (const document of documents) {
          if (!isModification(document.text)) continue;
          const key = document.text.replace(/\r\n?/g, '\n').trim();
          if (!unique.has(key)) unique.set(key, document);
        }
        documentCount = unique.size;
        if (documentCount > 1) return result('', 'message');
        if (documentCount === 1) {
          const complete = unique.values().next().value;
          return result(complete.text, complete.source);
        }
        if (body) {
          const copy = body.cloneNode(true);
          copy.querySelectorAll(config.noise).forEach(el => el.remove());
          // Unrelated code nodes must not prevent reading a tagged formal answer.
          // Never reconstruct rendered Markdown for an exact-text replacement.
          copy.querySelectorAll(config.nativeCode + ',' + config.editors).forEach(el => el.remove());
          const text = copy.textContent || '';
          if (isModification(text)) {
            documentCount = 1;
            const fallback = result(text, 'message');
            fallback.formatError = 'AI 未将修改结果放入代码块，无法保证正文、缩进和换行；请让 AI 按要求重新输出一个 text 代码块';
            return fallback;
          }
          if (!documents.length) add(text, 'message');
        }
        const complete = !documents.length ? collected[0] : undefined;
        return result(complete?.text || '', complete?.source || 'empty');
      }
      // 存在虚拟编辑器却没有完整模型时，仅提供诊断，禁止保存可见片段。
      if (missingEditorModel) add(editors.map(editor => editor.innerText || editor.textContent || '').join('\n'), 'virtual-dom');
      if (root && !editors.length) {
        // 不使用 innerText 拼接整条回复：网页列表缩进与标题标记需要从结构还原。
        const read = (node, depth = 0) => {
          if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
          if (node.nodeType !== Node.ELEMENT_NODE || node.matches(config.noise) || node.matches(config.excluded)) return '';
          const tag = node.tagName.toLowerCase();
          if (tag === 'br') return '\n';
          if (tag === 'li') {
            let label = '';
            let children = '';
            for (const child of node.childNodes) {
              if (child.nodeType === Node.ELEMENT_NODE && /^(ul|ol)$/i.test(child.tagName)) children += read(child, depth + 1);
              else label += read(child, depth);
            }
            return '\n' + '  '.repeat(depth) + '- ' + label.replace(/\s+/g, ' ').trim() + '\n' + children;
          }
          const content = Array.from(node.childNodes).map(child => read(child, depth)).join('');
          if (/^h[1-6]$/.test(tag)) return '\n' + '#'.repeat(Number(tag[1])) + ' ' + content.replace(/\s+/g, ' ').trim() + '\n';
          if (/^(p|div|section|article|ul|ol|blockquote|pre)$/.test(tag)) return '\n' + content + '\n';
          return content;
        };
        for (const code of codes) add(read(code).replace(/\u200B|\uFEFF/g, '').trim(), 'code');
        add(read(root).replace(/\u200B|\uFEFF/g, '').trim(), 'message');
        // 复用总结采集的 Markdown 转换器，但限定在同一条最新回复，避免回退到旧回复。
        try { add(htmlToMarkdown(root), 'message'); } catch {}
        // 某些平台把 <task_split> 当未知 HTML 剥掉标签只留文本；结构还原丢失标签，
        // 需补一份 textContent 让标签解析能命中。
        try { add((root.textContent || '').trim(), 'message'); } catch {}
      } else if (!root) {
        const text = await ${generateGetLatestResponseScript(selectors, true)};
        add(text, 'message');
      }
      // 候选是否有效由主进程统一使用现有解析器判断；短片段不能阻止后续候选被检查。
      const tagged = collected.filter(item => isOutline(item.text));
      const fallback = (tagged.length ? tagged : collected).reduce((best, item) => !best || item.text.length > best.text.length ? item : best, null);
      return result(fallback?.text || '', fallback?.source || 'empty');
    })();
  `
}

/** 把当前 Webview 中已加载的整段对话和选区位置一次性读出。 */
export function generateNoteCaptureScript(): string {
  const markdown = getHtmlToMarkdownScript()
  return String.raw`
    (function () {
      ${markdown}
      const selection = window.getSelection();
      const exact = selection ? selection.toString().trim() : '';
      const roots = Array.from(document.querySelectorAll('main,[role="main"]'));
      const candidates = roots.filter(el => !selection || !selection.rangeCount || el.contains(selection.anchorNode));
      const root = (candidates.length ? candidates : roots).sort((a, b) => (b.innerText || '').length - (a.innerText || '').length)[0] || document.body;
      const normalized = value => (value || '').replace(/\s+/g, ' ').trim();
      const config = ${JSON.stringify(noteMessageSelectors)}[location.hostname];
      const selectors = config?.messages || '[data-message-author-role],[data-role="user"],[data-role="assistant"]';
      const assistantSelectors = ${JSON.stringify(responseMessageSelectors)}[location.hostname] || [];
      const assistantSelector = assistantSelectors.join(',');
      const hiddenTextSelector = '.sr-only,[class*="sr-only"]:not(.not-sr-only),[class*="visually-hidden"],[class*="screen-reader"],[aria-hidden="true"],[hidden]';
      const anchorHiddenTextSelector = '.sr-only,[class*="sr-only"]:not(.not-sr-only),[class*="visually-hidden"],[class*="screen-reader"],[hidden]';
      const isAssistantBody = el => assistantSelectors.some(selector => el.matches(selector));
      const roleOf = el => {
        if (config?.user && el.matches(config.user)) return '提问';
        if (config?.assistant && el.matches(config.assistant)) return 'AI 回复';
        const container = el.closest(selectors);
        const marker = config?.role === 'tagName' ? el.tagName.toLowerCase() : el.getAttribute(config?.role || 'data-message-author-role') || el.getAttribute('data-role') || el.getAttribute('data-turn') || container?.getAttribute(config?.role || 'data-message-author-role') || container?.getAttribute('data-role') || container?.getAttribute('data-turn') || '';
        if (/user|human|query/i.test(marker)) return '提问';
        if (/assistant|model|response/i.test(marker)) return 'AI 回复';
        return isAssistantBody(el) ? 'AI 回复' : '';
      };
      const messageCandidates = Array.from(document.querySelectorAll([selectors, ...assistantSelectors].join(','))).filter(el => root.contains(el) && (normalized(el.textContent) || el.querySelector('img,video,canvas')) && roleOf(el));
      // 一轮的 section、角色容器和正文可能同时命中，保留外层同角色轮次，防止重复快照。
      const messages = messageCandidates.filter(el => !messageCandidates.some(other => other !== el && other.contains(el) && roleOf(other) === roleOf(el)));
      const visualTops = new Map(messages.map(el => {
        const rect = el.getBoundingClientRect();
        return [el, rect.width || rect.height ? rect.top : null];
      }));
      // 部分平台用 flex-col-reverse 渲染会话，DOM 顺序与视觉顺序相反。
      if (messages.length > 1 && messages.every(el => visualTops.get(el) !== null)) {
        messages.sort((a, b) => visualTops.get(a) - visualTops.get(b));
      }
      const clean = el => {
        const copy = el.cloneNode(true);
        copy.querySelectorAll('button,input,time,nav,script,style,textarea,[contenteditable="true"],[role="button"],[role="menu"],[role="toolbar"],[class*="action-row"],[class*="action-bar"],[class*="question-toolbar"],[class*="hover-menu"],' + hiddenTextSelector).forEach(node => node.remove());
        return copy;
      };
      const mediaItems = el => {
        const seen = new Set();
        const items = [];
        for (const node of el.querySelectorAll('img,video')) {
          const src = node.currentSrc || node.src || node.getAttribute('src') || '';
          if (!src || seen.has(src)) continue;
          if (node.closest(hiddenTextSelector)) continue;
          const rect = node.getBoundingClientRect();
          if (rect.width < 32 || rect.height < 32) continue;
          seen.add(src);
          const alt = (node.getAttribute('alt') || node.closest('[aria-label]')?.getAttribute('aria-label') || '图片').replace(/[\r\n\[\]]/g, ' ').trim();
          items.push({ src, markdown: '![' + alt + '](' + src + ')' });
        }
        return items;
      };
      const appendMissingMedia = (text, el) => {
        const missing = mediaItems(el).filter(item => !text.includes(item.src)).map(item => item.markdown);
        return [text, ...missing].filter(Boolean).join('\n\n');
      };
      const safeMarkdown = el => {
        const cleaned = clean(el);
        try {
          const markdown = htmlToMarkdown(cleaned).trim();
          const text = markdown || (cleaned.innerText || cleaned.textContent || '').trim();
          return appendMissingMedia(text, el);
        }
        catch { return appendMissingMedia((cleaned.innerText || cleaned.textContent || '').trim(), el); }
      };
      const blocks = messages.map(el => {
        const timeEl = el.querySelector('time') || el.closest('[data-testid^="conversation-turn-"]')?.querySelector('time');
        const time = timeEl ? (timeEl.innerText || timeEl.textContent || '').trim() : '';
        const role = roleOf(el);
        // 新版助手轮次只取正文，避免把反馈问卷或操作区混入对话。
        const bodies = role === 'AI 回复' && assistantSelector && !isAssistantBody(el) ? Array.from(el.querySelectorAll(assistantSelector)) : [];
        const uniqueBodies = bodies.filter(body => !bodies.some(other => other !== body && other.contains(body)));
        const bodyContent = uniqueBodies.length ? uniqueBodies.map(safeMarkdown).join('\n\n') : safeMarkdown(el);
        const content = appendMissingMedia(bodyContent, el);
        return { role, content, time };
      }).filter(item => item.role && item.content);
      const snapshot = blocks.length
        ? blocks.map(item => {
            if (item.role === '提问') {
              const timeAttr = item.time ? ' time="' + item.time.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"' : '';
              return '<user' + timeAttr + '>\n' + item.content + '\n</user>';
            }
            return '<assistant>\n' + item.content + '\n</assistant>';
          }).join('\n\n')
        : safeMarkdown(root);
      const selectionRect = selection && selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
      const anchorNodes = [];
      let anchorText = '';
      const anchorWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (anchorWalker.nextNode()) {
        const node = anchorWalker.currentNode;
        const parent = node.parentElement;
        if (!parent || parent.closest('script,style,noscript,nav,aside,header,footer,button,textarea,input,[contenteditable="true"],' + anchorHiddenTextSelector)) continue;
        if (!node.textContent) continue;
        anchorNodes.push({ node, start: anchorText.length, end: anchorText.length + node.textContent.length });
        anchorText += node.textContent;
      }
      let at = -1;
      if (selection && selection.rangeCount) {
        const range = selection.getRangeAt(0);
        const anchorNode = anchorNodes.find(item => item.node === range.startContainer);
        if (anchorNode) at = anchorNode.start + range.startOffset;
      }
      if (at < 0) at = exact ? anchorText.indexOf(exact) : -1;
      return {
        title: document.title || location.hostname,
        url: location.href,
        snapshot,
        sourceContains: normalized(root.innerText || root.textContent).includes(normalized(exact)),
        rect: selectionRect ? { left: selectionRect.left, top: selectionRect.top, right: selectionRect.right, bottom: selectionRect.bottom } : null,
        anchor: {
          exact,
          prefix: at >= 0 ? anchorText.slice(Math.max(0, at - 80), at) : '',
          suffix: at >= 0 ? anchorText.slice(at + exact.length, at + exact.length + 80) : ''
        }
      };
    })();
  `
}

/**
 * 导图后台任务仅采集就绪/生成信号，不返回或打印对话正文。
 * authWall 需调用方显式传入才输出，默认不改变既有调用方的返回结构。
 * 判定不依赖"输入框是否存在"：chatgpt/qwen/chatglm 未登录时输入框照常渲染。
 * authStrong 是人机验证容器/密码框等硬信号；authWall 另含"页内可见登录入口"，
 * 它只用于发送失败后的归因，不能用于提前判墙——gemini/doubao 游客可用平台也常驻该入口。
 */
export function generateMindmapPageStateScript(
  selectors: ModelSelector,
  platformId: string,
  authWall?: { wall: string[]; ctaText: string[]; signedInText: string[] }
): string {
  const authWallScript = authWall
    ? `
    const ready = find(${JSON.stringify(selectors.textarea)});
    const authStrong = find(${JSON.stringify(authWall.wall)});
    const hasSignedIn = textHit(${JSON.stringify(authWall.signedInText)});
    const authCue = !authStrong && !hasSignedIn && textHit(${JSON.stringify(authWall.ctaText)});
    const authWall = authStrong || authCue;`
    : ''
  const authWallField = authWall ? ', authWall, authStrong' : ''
  return `(function () {
    const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const find = list => list.some(selector => { try { return Array.from(document.querySelectorAll(selector)).some(visible); } catch { return false; } });
    // 只认短文本的可点击元素：登录/注册入口是按钮或链接，避免长正文里出现同词导致误判
    const textHit = list => {
      const wanted = list.map(t => t.toLowerCase());
      const nodes = document.querySelectorAll('button,a,[role="button"],[role="link"]');
      return Array.from(nodes).some(el => {
        if (!visible(el)) return false;
        const text = (el.textContent || '').trim().replace(/\\s+/g, ' ').toLowerCase();
        return !!text && text.length <= 12 && wanted.includes(text);
      });
    };
    const stops = ${JSON.stringify(generationStopSelectors[platformId] || [])};
    const genericStops = ['button[aria-label*="Stop"]', 'button[aria-label*="停止"]', 'button[data-testid="stop-button"]'];
    // 已适配平台只使用确切的停止生成控件，避免误命中停止朗读等按钮。
    const busy = find(stops.length ? stops : genericStops);
    ${authWallScript}
    return { ready: ${authWall ? 'ready' : `find(${JSON.stringify(selectors.textarea)})`}, busy${authWallField} };
  })();`
}

/**
 * 工作台侧边栏自动休眠前检查页面是否仍在工作。
 * 使用 DOM 语义可见性探针替代 getClientRects() 几何检查，避免隐藏容器或未登录页死循环保活。
 */
export function generateWorkbenchLifecycleStateScript(
  selectors: ModelSelector,
  platformId: string
): string {
  return String.raw`(function () {
    const config = ${JSON.stringify(fileUploadSelectors)};
    const isSemanticallyVisible = el => {
      if (!el || !el.isConnected) return false;
      if (el.closest('[hidden], [aria-hidden="true"]')) return false;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const style = getComputedStyle(cur);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    };
    const find = (list, root = document) => {
      for (const selector of list) {
        try {
          const el = Array.from(root.querySelectorAll(selector)).find(isSemanticallyVisible);
          if (el) return el;
        } catch {}
      }
      return null;
    };

    const href = location.href || '';
    if (!document.body || href === 'about:blank' || href.startsWith('chrome-error://')) {
      return { ready: false, busy: false, reason: 'not-ready' };
    }

    const stops = ${JSON.stringify(generationStopSelectors[platformId] || [])};
    const genericStops = ['button[aria-label*="Stop" i]', 'button[aria-label*="停止"]', 'button[data-testid="stop-button"]'];
    const stopEl = find([...stops, ...genericStops]);
    if (stopEl && !stopEl.disabled && stopEl.getAttribute('aria-disabled') !== 'true') {
      return { ready: true, busy: true, reason: 'generating' };
    }
    const streamingIndicators = ['[data-streaming="true"]', '[data-is-streaming="true"]', '.result-streaming'];
    if (find(streamingIndicators)) {
      return { ready: true, busy: true, reason: 'generating' };
    }

    const authWall = ${JSON.stringify(authWallSelectors.wall)};
    if (find(authWall)) {
      return { ready: false, busy: false, reason: 'auth-wall' };
    }

    const input = find(${JSON.stringify(selectors.textarea)});
    if (!input) return { ready: false, busy: false, reason: 'not-ready' };

    // 输入框到发送按钮之间是 composer；只在这里找附件与上传状态，避免把会话正文误判为待发送内容。
    let composer = input.parentElement;
    let probe = composer;
    for (let depth = 0; depth < 8 && probe; depth++) {
      if (find(${JSON.stringify(selectors.sendButton)}, probe)) {
        composer = probe;
        break;
      }
      probe = probe.parentElement;
    }
    composer ||= input.parentElement;
    if (!composer) return { ready: true, busy: false, reason: 'idle' };

    const ignored = el => !el || input.contains(el) || !!el.closest(config.ignored);
    if (Array.from(composer.querySelectorAll(config.progress)).some(el => !ignored(el) && isSemanticallyVisible(el))) {
      return { ready: true, busy: true, reason: 'uploading' };
    }
    const composerText = (composer.innerText || composer.textContent || '').slice(0, 20000);
    if (new RegExp(config.uploading, 'i').test(composerText)) {
      return { ready: true, busy: true, reason: 'uploading-text' };
    }

    const filePattern = /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|json|zip|png|jpe?g|webp|gif|svg)\b/i;
    const dedicated = composer.querySelectorAll(
      '[data-testid*="attachment" i],[data-testid*="upload-item" i],[data-testid*="file-item" i],' +
      '[class*="attachment" i],[class*="upload-item" i],[class*="file-chip" i],[class*="file-pill" i]'
    );
    for (const el of dedicated) {
      if (ignored(el) || !isSemanticallyVisible(el)) continue;
      if (el.closest('button,[role="button"],svg')) continue;
      return { ready: true, busy: true, reason: 'attachment-chip' };
    }

    const metadata = composer.querySelectorAll('img,[aria-label],[title],[data-file-name]');
    for (const el of metadata) {
      if (ignored(el) || !isSemanticallyVisible(el)) continue;
      if (el.closest('button,[role="button"],svg')) continue;
      if (el.tagName === 'IMG') {
        const src = el.currentSrc || el.src || '';
        const w = el.naturalWidth || el.width || el.getBoundingClientRect().width;
        const h = el.naturalHeight || el.height || el.getBoundingClientRect().height;
        if ((src.startsWith('blob:') || src.startsWith('data:')) && w >= 24 && h >= 24) {
          return { ready: true, busy: true, reason: 'attachment-image' };
        }
        continue;
      }
      const text = [
        el.getAttribute('aria-label') || '',
        el.getAttribute('title') || '',
        el.getAttribute('data-file-name') || '',
        el.textContent || ''
      ].join(' ').trim();
      if (text && text.length <= 240 && filePattern.test(text)) {
        return { ready: true, busy: true, reason: 'attachment-file' };
      }
    }

    return { ready: true, busy: false, reason: 'idle' };
  })();`
}

/** 在原网页上恢复笔记高亮；仅使用 CSS Highlight，避免改动第三方页面的文本 DOM。 */
export function generateNoteHighlightScript(
  notes: Array<{
    id: string
    anchor: { exact: string; prefix: string; suffix: string; occurrence?: number; offsetHint?: number }
  }>,
  focusedNoteId?: string,
  scrollToFocus = true
): string {
  return String.raw`
    (function () {
      if (!CSS.highlights || !window.Highlight) return { matched: 0, supported: false };
      const notes = ${JSON.stringify(notes)};
      const focusedId = ${JSON.stringify(focusedNoteId ?? '')};
      const noteRefreshKey = Symbol.for('__mm_nr');
      const noteDisposeKey = Symbol.for('__mm_nd');
      window[noteDisposeKey]?.();
      if (!notes.length) {
        CSS.highlights.delete('multideck-notes');
        CSS.highlights.delete('multideck-note-focus');
        return { matched: 0, focusedMatched: false, supported: true };
      }
      const compact = value => (value || '').replace(/[\s\u200b-\u200d\ufeff]/g, '');
      const hiddenTextSelector = '.sr-only,[class*="sr-only"]:not(.not-sr-only),[class*="visually-hidden"],[class*="screen-reader"],[aria-hidden="true"],[hidden]';
      const anchorHiddenTextSelector = '.sr-only,[class*="sr-only"]:not(.not-sr-only),[class*="visually-hidden"],[class*="screen-reader"],[hidden]';
      let targets = [];
      let focused = null;
      const render = () => {
        const compactExactList = notes.map(note => compact(note.anchor.exact)).filter(Boolean);
        const roots = Array.from(document.querySelectorAll('main,[role="main"]'));
        const root = roots.find(el => {
          const elText = compact(el.innerText || el.textContent);
          return compactExactList.some(exact => elText.includes(exact));
        }) || document.body;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let text = '';
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const parent = node.parentElement;
          if (!parent || parent.closest('script,style,noscript,nav,aside,header,footer,button,textarea,input,[contenteditable="true"],' + anchorHiddenTextSelector)) continue;
          if (!node.textContent) continue;
          nodes.push({ node, start: text.length, end: text.length + node.textContent.length });
          text += node.textContent;
        }
        const locate = offset => {
          const part = nodes.find(item => item.start <= offset && offset < item.end) || nodes[nodes.length - 1];
          return part ? { node: part.node, offset: Math.min(offset - part.start, part.node.textContent.length) } : null;
        };
        const ranges = [];
        const nextTargets = [];
        let nextFocused = null;
        const offsets = [];
        let searchable = '';
        for (let i = 0; i < text.length; i++) {
          if (/[\s\u200b-\u200d\ufeff]/.test(text[i])) continue;
          offsets.push(i);
          searchable += text[i];
        }
        for (const note of notes) {
          const exact = compact(note.anchor.exact);
          if (!exact) continue;
          let match = -1;
          let score = -Infinity;
          let occurrenceIndex = 0;
          let at = searchable.indexOf(exact);
          while (at >= 0) {
            const prefix = compact(note.anchor.prefix);
            const suffix = compact(note.anchor.suffix);
            const before = searchable.slice(Math.max(0, at - prefix.length), at);
            const after = searchable.slice(at + exact.length, at + exact.length + suffix.length);
            let candidateScore = (prefix && before === prefix ? 6 : 0) + (suffix && after === suffix ? 6 : 0);
            if (typeof note.anchor.occurrence === 'number') {
              candidateScore += occurrenceIndex === note.anchor.occurrence ? 4 : -Math.min(2, Math.abs(occurrenceIndex - note.anchor.occurrence));
            }
            if (typeof note.anchor.offsetHint === 'number') {
              candidateScore -= Math.min(6, Math.abs(offsets[at] - note.anchor.offsetHint) / 2000);
            }
            if (candidateScore > score) { match = at; score = candidateScore; }
            occurrenceIndex += 1;
            at = searchable.indexOf(exact, at + exact.length);
          }
          if (match < 0) continue;
          const start = locate(offsets[match]);
          const end = locate(offsets[match + exact.length - 1]);
          if (!start || !end) continue;
          const range = document.createRange();
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset + 1);
          ranges.push(range);
          nextTargets.push({ id: note.id, range });
          if (note.id === focusedId) nextFocused = range;
        }
        targets = nextTargets;
        focused = nextFocused;
        CSS.highlights.delete('multideck-notes');
        CSS.highlights.delete('multideck-note-focus');
        if (ranges.length) CSS.highlights.set('multideck-notes', new Highlight(...ranges));
        if (focused) CSS.highlights.set('multideck-note-focus', new Highlight(focused));
        return ranges.length;
      };
      const matched = render();
      const onClick = event => {
        let hitNote = false;
        // Range 保存的是文档位置，不是屏幕坐标；页面滚动后必须重新取 rect，
        // 否则高亮仍在，点击会按旧坐标落空。
        const currentTargets = targets.filter(item => {
          try { return item.range.startContainer.isConnected && item.range.endContainer.isConnected; } catch { return false; }
        });
        for (const item of currentTargets) {
          const hit = Array.from(item.range.getClientRects()).some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
          if (!hit) continue;
          hitNote = true;
          event.preventDefault();
          event.stopPropagation();
          console.info(${JSON.stringify(NOTE_CLICK_PREFIX)} + JSON.stringify({ id: item.id, x: event.clientX, y: event.clientY }));
          break;
        }
        if (!hitNote) {
          console.info(${JSON.stringify(NOTE_DISMISS_PREFIX)});
        }
      };
      document.addEventListener('click', onClick, true);
      let redrawTimer = null;
      let scrollTimer = null;
      window[noteRefreshKey] = () => {
        if (redrawTimer) { clearTimeout(redrawTimer); redrawTimer = null; }
        return render();
      };
      const observer = new MutationObserver(() => {
        if (redrawTimer) clearTimeout(redrawTimer);
        redrawTimer = setTimeout(() => {
          redrawTimer = null;
          window[noteRefreshKey]?.();
        }, 300);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const onScroll = () => {
        if (scrollTimer) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          window[noteRefreshKey]?.();
        }, 200);
      };
      document.addEventListener('scroll', onScroll, true);
      window[noteDisposeKey] = () => {
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('scroll', onScroll, true);
        observer.disconnect();
        if (redrawTimer) clearTimeout(redrawTimer);
        if (scrollTimer) clearTimeout(scrollTimer);
        redrawTimer = null;
        scrollTimer = null;
        targets = [];
        focused = null;
        delete window[noteRefreshKey];
        CSS.highlights.delete('multideck-notes');
        CSS.highlights.delete('multideck-note-focus');
      };
      if (focused && ${JSON.stringify(scrollToFocus)}) focused.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return { matched, focusedMatched: !!focused, supported: true };
    })();
  `
}

/** 清理页内标注高亮监听器与样式的注入调用脚本。 */
export const NOTE_DISPOSE_CALL_SCRIPT = "window[Symbol.for('__mm_nd')]?.()"

/**
 * 注入网络响应拦截脚本（策略三）
 * 通过重写 fetch 和 XHR，在控制台抛出 'NETWORK_RESPONSE:' 前缀的消息
 *
 * ⚠️ 性能注意：该脚本会把每个 fetch/XHR 的完整响应体通过 console.log
 * 输出（含 AI 平台动辄数十 KB 的 JSON），在生产环境会导致主进程控制台
 * 缓冲区与内存稳步上涨。因此仅允许在 dev 模式注入；主进程的
 * console-message 处理器也会显式丢弃 NETWORK_RESPONSE 前缀消息作为兜底。
 */
export function getNetworkSnifferScript(): string {
  if (!IS_DEV) return ''
  return `
    (function() {
      const snifferKey = Symbol.for('__mm_sn');
      if (window[snifferKey]) return;
      window[snifferKey] = true;
      var originalFetch = window.fetch;
      window.fetch = async function(...args) {
        var response = await originalFetch.apply(this, args);
        var clone = response.clone();
        clone.text().then(function(text) {
          try {
            var url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url ? args[0].url : 'unknown');
            console.log('NETWORK_RESPONSE: ' + JSON.stringify({ url: url, body: text, type: 'fetch' }));
          } catch(e) {}
        }).catch(function(e) {});
        return response;
      };

      var originalXhrOpen = XMLHttpRequest.prototype.open;
      var originalXhrSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function(method, url) {
        this._sniffer_url = url;
        return originalXhrOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function() {
        this.addEventListener('load', function() {
          try {
            console.log('NETWORK_RESPONSE: ' + JSON.stringify({ url: this._sniffer_url, body: this.responseText, type: 'xhr' }));
          } catch(e) {}
        });
        return originalXhrSend.apply(this, arguments);
      };
    })();
  `;
}

/**
 * 工作台「回复插入」按钮注入脚本。
 *
 * 在 AI 回复的底部操作区追加「插入到当前文档」「存为新文档」两个按钮，
 * 点击时把该条回复的 Markdown 通过 console.log 前缀回传给 renderer。
 * 完整双按钮仅在 WorkbenchAiSidebar 的 webview 注入；主窗口多 AI/总结页
 * 通过 options.saveOnly 复用同一套附着/提取逻辑，只注入保存按钮。
 *
 * options.saveOnly 为 true 时只注入「存为新文档」（主窗口多 AI/总结页：
 * 没有活动文档可插入，保存时由宿主弹出工作区选择菜单）。
 * 点击时额外回传点击坐标（guest 视口 CSS 像素），宿主用于就近定位菜单。
 *
 */
export function generateInsertReplyButtonScript(
  platformId: string,
  replyCfg: AssistantReplyConfig,
  selectors: ModelSelector,
  options?: { saveOnly?: boolean }
): string {
  const htmlToMarkdownScript = getHtmlToMarkdownScript()
  const cfgJson = JSON.stringify(replyCfg || {})
  const messageContainerJson = JSON.stringify(selectors.messageContainer || [])
  const saveOnlyJson = JSON.stringify(options?.saveOnly === true)

  return `
    (function() {
      // 幂等注入：dom-ready 时 window 还是顶层壳，不能用 window 级 flag 早退
      // （否则 SPA 路由后新页面永远没有脚本）；标记元素随页面销毁失效，
      // observer 同页只建一次，scan 本身幂等（已有按钮即跳过）。
      var BOUND_KEY = '__mcInsertBtnBoundV3';
      if (document.documentElement && document.documentElement[BOUND_KEY]) return;
      if (document.documentElement) document.documentElement[BOUND_KEY] = true;
      var OBS_KEY = '__mcInsertBtnObserver';
      var hasObserver = false;
      var oldObs = null;
      try { oldObs = window[OBS_KEY]; hasObserver = !!oldObs; } catch (e) {}
      // 存实例而非 true：SPA 内导航/dom-ready 重复注入时先 disconnect 旧 observer，
      // 否则新旧两套 scan 并存（旧闭包按旧选择器再建 fallback，出现重复按钮）
      if (oldObs && oldObs.disconnect) {
        try { oldObs.disconnect(); hasObserver = false; } catch (e) {}
      }

      var PLATFORM_ID = ${JSON.stringify(platformId)};
      var SAVE_ONLY = ${saveOnlyJson};
      var CFG = ${cfgJson};
      var MESSAGE_CONTAINER = ${messageContainerJson};
      var PREFIX_INSERT = '__MC_INSERT_CURRENT__';
      var PREFIX_SAVE = '__MC_SAVE_NEW__';

      ${htmlToMarkdownScript}

      function safeQueryAll(root, sel) {
        try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch (e) { return []; }
      }
      function isVisible(el) {
        try {
          if (!el || !el.isConnected) return false;
          var r = el.getBoundingClientRect();
          if (!r || r.width <= 0 || r.height <= 0) return false;
          var s = window.getComputedStyle(el);
          return s && s.display !== 'none' && s.visibility !== 'hidden';
        } catch (e) { return false; }
      }

      function elementToMarkdown(el) {
        if (!el) return '';
        // 提取前克隆清洗：删掉屏幕阅读器说话人标签（你说：/ChatGPT 说： 的 h4.sr-only）、
        // 平台操作栏按钮、以及我们自己注入的节点——这些会被 htmlToMarkdown 当正文输出。
        var target = el;
        try {
          var clone = el.cloneNode(true);
          clone.querySelectorAll(
            '.sr-only,[class*="sr-only"],[class*="visually-hidden"],[hidden],[aria-hidden="true"],' +
            '.turn-action-controls,[class*="turn-action-controls"],[class*="actionRow"],' +
            '.mc-workbench-btn,.mc-action-bar,button,canvas,script,style,noscript,' +
            // Material Symbols / Font Awesome / Bootstrap Icons 等字体图标：
            // textContent 是图标名（edit/image/arrow_forward），会被当正文输出
            '[class*="material-symbols"],[class*="material-icons"],[class*="fa-"],' +
            '[class*="bi-"],[class*="icon-"],.material-icons,.fa,.fas,.far,.fab,.bi'
          ).forEach(function(n){ try{ n.remove(); }catch(e){} });
          target = clone;
        } catch (e) { target = el; }
        try {
          if (target.shadowRoot) {
            var m = htmlToMarkdown(target.shadowRoot);
            if (m && m.trim()) return m.trim();
          }
        } catch (e) {}
        try {
          var m2 = htmlToMarkdown(target);
          if (m2 && m2.trim()) return m2.trim();
        } catch (e) {}
        try {
          return (target.innerText || target.textContent || '').trim();
        } catch (e) { return ''; }
      }

      function shortHash(str) {
        var h = 5381;
        for (var i = 0; i < str.length; i++) { h = ((h << 5) + h + str.charCodeAt(i)) | 0; }
        return (h >>> 0).toString(36);
      }

      function firstMatch(root, selectors) {
        if (!selectors) return null;
        for (var i = 0; i < selectors.length; i++) {
          var list = safeQueryAll(root, selectors[i]);
          for (var j = 0; j < list.length; j++) {
            if (isVisible(list[j])) return list[j];
          }
        }
        return null;
      }

      // 取所有候选中「最后一个」可见命中（用于兜底：最新消息在 DOM 末尾，更可能是 AI 回复）
      function lastMatch(root, selectors) {
        var last = null;
        if (!selectors) return null;
        for (var i = 0; i < selectors.length; i++) {
          var list = safeQueryAll(root, selectors[i]);
          for (var j = 0; j < list.length; j++) {
            if (isVisible(list[j])) last = list[j];
          }
        }
        return last;
      }

      function findReplyItems() {
        var items = [];
        if (CFG.replyItem && CFG.replyItem.length) {
          for (var i = 0; i < CFG.replyItem.length; i++) {
            var list = safeQueryAll(document, CFG.replyItem[i]);
            for (var j = 0; j < list.length; j++) {
              if (isVisible(list[j]) && items.indexOf(list[j]) === -1) items.push(list[j]);
            }
          }
          if (items.length) {
            // userItemMarker：命中的容器其实是用户消息（豆包用户/AI 共用容器 + 共用操作栏）
            if (CFG.userItemMarker && CFG.userItemMarker.length) {
              items = items.filter(function(el) { return !firstMatch(el, CFG.userItemMarker); });
            }
            // 去重嵌套：若一个命中容器被另一个命中容器包含，只保留最外层那个。
            // 否则同一回复的外层气泡 + 内层 markdown 都会各自挂一组按钮（元宝重复根因）。
            var topLevel = [];
            for (var a = 0; a < items.length; a++) {
              var el = items[a];
              var contained = false;
              for (var b = 0; b < items.length; b++) {
                if (a !== b && items[b].contains && items[b].contains(el)) {
                  contained = true;
                  break;
                }
              }
              if (!contained) topLevel.push(el);
            }
            return topLevel;
          }
        }
        // 退化：messageRoot（消息流容器）内取最后一个含正文的可见块（最新消息更可能是 AI 回复）
        var root = firstMatch(document, CFG.messageRoot);
        var scope = root || document;
        var body = lastMatch(scope, MESSAGE_CONTAINER);
        if (body) items.push(body);
        return items;
      }

      // Gemini 等页面开 Trusted Types CSP：innerHTML / DOMParser.parseFromString
      // 都会被拦 (requires TrustedHTML)。只能 createElementNS 程序化构建 SVG。
      var SVG_NS = 'http://www.w3.org/2000/svg';
      var ICON_DEFS = {
        insert: [
          ['path', { d: 'M14 3v11' }],
          ['path', { d: 'M14 9h-3a3 3 0 0 1 0-6h9' }],
          ['path', { d: 'M18 3v11' }],
          ['path', { d: 'M22 18H2l4-4' }],
          ['path', { d: 'm6 22-4-4' }]
        ],
        save: [
          ['path', { d: 'M11.35 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v5.35' }],
          ['path', { d: 'M14 2v5a1 1 0 0 0 1 1h5' }],
          ['path', { d: 'M14 19h6' }],
          ['path', { d: 'M17 16v6' }]
        ]
      };
      function makeSvg(kind) {
        var svg = document.createElementNS(SVG_NS, 'svg');
        var iconSize = (CFG.iconSize || 16) + '';
        svg.setAttribute('width', iconSize);
        svg.setAttribute('height', iconSize);
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2.2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        var paths = ICON_DEFS[kind] || [];
        for (var i = 0; i < paths.length; i++) {
          var p = document.createElementNS(SVG_NS, paths[i][0]);
          var attrs = paths[i][1];
          for (var k in attrs) { if (attrs.hasOwnProperty(k)) p.setAttribute(k, attrs[k]); }
          svg.appendChild(p);
        }
        return svg;
      }

      function makeButton(iconKind, cls, title, onClick) {
        var el;
        if (CFG.actionBarIsDiv) {
          el = document.createElement('div');
          el.setAttribute('role', 'button');
          el.setAttribute('tabindex', '0');
        } else {
          el = document.createElement('button');
          el.type = 'button';
        }
        el.className = 'mc-workbench-btn ' + cls;
        el.setAttribute('aria-label', title);
        el.title = title;
        el.appendChild(makeSvg(iconKind));
        applyInjectedButtonStyle(el);
        el.addEventListener('click', function(ev) {
          ev.preventDefault(); ev.stopPropagation();
          onClick(ev);
        });
        if (CFG.actionBarIsDiv) {
          el.addEventListener('keydown', function(ev) {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onClick(); }
          });
        }
        return el;
      }

      function applyInjectedButtonStyle(el) {
        if (!el || el.__mcBtnThemeV3) return;
        el.__mcBtnThemeV3 = true;
        var chip = document.createElement('span');
        chip.className = 'mc-workbench-chip';
        chip.setAttribute('aria-hidden', 'true');
        chip.style.cssText = 'position:absolute;inset:3px;border-radius:6px;background:#eff6ff;pointer-events:none;transition:background-color .15s;';
        var icon = el.querySelector && el.querySelector('svg');
        if (icon) {
          icon.style.position = 'relative';
          icon.style.zIndex = '1';
          icon.style.transition = 'transform .15s';
        }
        el.insertBefore(chip, el.firstChild);
        var btnSize = CFG.btnSize || 30;
        el.style.cssText = 'position:relative;display:inline-flex;align-items:center;justify-content:center;width:' + btnSize + 'px;height:' + btnSize + 'px;margin-right:2px;border:none;background:transparent;color:#2563eb;cursor:pointer;opacity:1;border-radius:7px;line-height:0;transition:color .15s;flex:0 0 auto;';
        function setHover(active) {
          chip.style.backgroundColor = active ? '#dbeafe' : '#eff6ff';
          el.style.color = active ? '#1d4ed8' : '#2563eb';
          if (icon) icon.style.transform = active ? 'translateY(-0.5px)' : 'translateY(0)';
        }
        el.addEventListener('mouseenter', function(){ setHover(true); });
        el.addEventListener('mouseleave', function(){ setHover(false); });
      }

      function sendReply(replyEl, kind) {
        var md = elementToMarkdown(replyEl);
        if (!md) return;
        var payload = {
          platformId: PLATFORM_ID,
          replyMd: md,
          replyHash: shortHash(md),
          conversationUrl: location.href,
          title: document.title || ''
        };
        // 点击坐标用于宿主就近弹出菜单（键盘触发/无坐标时宿主居中兜底）
        if (arguments.length > 2 && arguments[2] && typeof arguments[2].clientX === 'number') {
          payload.x = arguments[2].clientX;
          payload.y = arguments[2].clientY;
        }
        try {
          console.log((kind === 'insert' ? PREFIX_INSERT : PREFIX_SAVE) + JSON.stringify(payload));
        } catch (e) {}
      }

      function ensureButtons(replyEl) {
        if (!replyEl || replyEl.__mcBtnsAttached) return;
        // DOM 级幂等：SPA 重渲染后元素身份会变，但同一回复容器内已有按钮就直接跳过
        try {
          var existing = replyEl.querySelector && replyEl.querySelector('.mc-workbench-btn');
          if (existing) {
            // 已有按钮即跳过；只有「有原生 bar 但按钮还停在 fallback」才继续迁移。
            var inFallback = existing.closest && existing.closest('.mc-action-bar');
            var needsRealBar = !CFG.createBar && CFG.actionBar && CFG.actionBar.length;
            if (!inFallback || !needsRealBar) { replyEl.__mcBtnsAttached = true; return; }
          }
        } catch (e) {}
        // contentItem：replyItem 命中整轮容器（含用户消息）时，提取只取 AI 正文块
        var contentEl = (CFG.contentItem && CFG.contentItem.length)
          ? (firstMatch(replyEl, CFG.contentItem) || replyEl)
          : replyEl;
        var bar = null;

        if (!CFG.createBar && CFG.actionBar && CFG.actionBar.length) {
          var probe = firstMatch(replyEl, CFG.actionBar);
          if (probe) {
            // 挂载点判定：优先横向单行按钮行；上爬时绝不能越过「高度翻倍」的块级父容器
            // （Gemini 的 buttons-container 被包在 block footer 里，上爬会把按钮挤出可视行）。
            var candidate = probe;
            for (var up = 0; up < 4 && candidate; up++) {
              var kids = candidate.querySelectorAll ? candidate.querySelectorAll('button,[role="button"],div[class*="icon"],[class*="Button"]') : [];
              var isBtnTag = candidate.tagName === 'BUTTON' || candidate.getAttribute('role') === 'button';
              var looksLikeBar = false;
              if (!isBtnTag && kids.length >= 2) {
                try {
                  var cs = window.getComputedStyle(candidate);
                  var horiz = cs.display.indexOf('flex') !== -1 && cs.flexDirection.indexOf('row') === 0;
                  // 容器高度接近单行按钮（<=48px），直接文本很短 → 更像操作行而非回复卡
                  var h = candidate.getBoundingClientRect().height;
                  var textLen = 0;
                  for (var n = 0; n < candidate.childNodes.length; n++) {
                    var node = candidate.childNodes[n];
                    if (node.nodeType === 3) textLen += (node.textContent || '').trim().length;
                  }
                  looksLikeBar = horiz && h > 0 && h <= 48 && textLen < 30;
                } catch (e) { looksLikeBar = true; }
              }
              if (!isBtnTag && looksLikeBar) { break; }
              // 命中元素本身不合格才向上爬；一旦当前高度已超过单行限制，停在原 probe
              try {
                var ph = candidate.getBoundingClientRect().height;
                if (ph > 56) { candidate = probe; break; }
              } catch (e) {}
              if (!candidate.parentElement) break;
              candidate = candidate.parentElement;
            }
            // 找不到合格按钮行：若命中元素本身是容器则用其，否则用其父容器兜底
            if (candidate && candidate !== document.body && candidate !== document.documentElement) {
              bar = candidate;
            } else {
              var probeIsBtn = probe.tagName === 'BUTTON' || probe.getAttribute('role') === 'button';
              bar = probeIsBtn && probe.parentElement ? probe.parentElement : probe;
            }
          }
        }
        if (!bar) {
          // 复用已存在的 fallback bar，避免每次 scan 都新建（DeepSeek 无原生 actionBar 时会无限 append）
          var existed = null;
          try { existed = replyEl.querySelector && replyEl.querySelector('.mc-action-bar'); } catch (e) {}
          if (existed) {
            bar = existed;
          } else {
            // createBar 或 actionBar 未命中：在回复容器末尾新建挂载点
            bar = document.createElement('div');
            bar.className = 'mc-action-bar';
            // 不能用 all:initial——会覆盖同条 cssText 里的 display，导致 0 高空容器
            bar.style.cssText = 'display:flex;gap:4px;justify-content:flex-end;margin-top:4px;background:none;border:none;padding:0;';
            replyEl.appendChild(bar);
            // actionBar 流式渲染完才出现（Gemini）：fallback 阶段不能给 replyEl 打
            // __mcBtnsAttached，否则原生 bar 出现后 ensureButtons 直接 return，按钮永远停在 fallback。
            bar.__mcIsFallback = true;
          }
        }
        // 原生 actionBar 已出现、之前只挂了 fallback：把按钮迁移进真实 bar
        if (bar && !bar.__mcIsFallback) {
          var stale = replyEl.querySelector && replyEl.querySelector('.mc-action-bar.__mc-fallback-done, .mc-action-bar');
          if (stale && stale !== bar) {
            var moved = stale.querySelectorAll('.mc-workbench-btn');
            var anchor = bar.firstChild;
            // 依次插到 firstChild 前保持原顺序（每次插 firstChild 前会把 insert/save 反转）
            for (var mv = 0; mv < moved.length; mv++) bar.insertBefore(moved[mv], anchor);
            try { stale.remove(); } catch (e) {}
          }
        }
        if (!bar || bar.__mcBtnsAttached) return;
        bar.__mcBtnsAttached = true;
        // 只有落在真实 bar 上才锁死 replyEl；fallback 上要允许后续迁移
        if (!bar.__mcIsFallback) replyEl.__mcBtnsAttached = true;
        else bar.classList.add('__mc-fallback-done');

        // 两个按钮插到原生操作区按钮之前；createBar 新建容器时 prepend 即 append。
        // SAVE_ONLY（主窗口多 AI/总结页）时没有活动文档可插入，只挂保存按钮。
        var saveBtn = makeButton('save', 'mc-save-btn', '存为新文档', function(ev) {
          sendReply(contentEl, 'save', ev);
        });
        var firstNative = bar.firstChild;
        if (!SAVE_ONLY) {
          var insertBtn = makeButton('insert', 'mc-insert-btn', '插入到当前文档', function(ev) {
            sendReply(contentEl, 'insert', ev);
          });
          bar.insertBefore(insertBtn, firstNative);
        }
        bar.insertBefore(saveBtn, firstNative);
      }

      function scan() {
        var styledBtns = safeQueryAll(document, '.mc-workbench-btn');
        for (var s = 0; s < styledBtns.length; s++) applyInjectedButtonStyle(styledBtns[s]);
        var items = findReplyItems();
        for (var i = 0; i < items.length; i++) ensureButtons(items[i]);
      }

      var scheduled = false;
      function scheduleScan() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(function() { scheduled = false; scan(); }, 300);
      }
      if (!hasObserver) {
        try {
          var obs = new MutationObserver(scheduleScan);
          obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
          try { window[OBS_KEY] = obs; } catch (e) {}
        } catch (e) {}
      }
      scan();
    })();
  `
}

/**
 * Gemini Canvas 正文直取脚本（主框架执行）。
 * 输出仍是 HTML 而不是 Markdown：跨进程传输避免二次解析损耗，
 * 表格、引用脚注与插图位置统一换成 @@MC*@@ 占位符，由渲染层在 Turndown 后回填。
 * 只在克隆树上操作，不碰页面 DOM，也不依赖 innerHTML（Gemini Trusted Types 禁止）。
 */
export function generateGeminiCanvasMainExtractScript(): string {
  return `
    (function() {
      try {
        var panel = document.querySelector('deep-research-immersive-panel, immersive-panel, [class*="immersive-panel"]');
        if (!panel) return { found: false };
        var root = panel.querySelector('#extended-response-markdown-content, .markdown-main-panel, .markdown') || panel;
        var clone = root.cloneNode(true);

        // response-element 是引用脚注 sup 的宿主，不能整块删除；先拆壳保留文本，
        // 否则 cite 占位符会随壳一起被噪声清理掉。
        var respEls = Array.prototype.slice.call(clone.querySelectorAll('response-element'));
        for (var ui = 0; ui < respEls.length; ui++) {
          var respEl = respEls[ui];
          var respParent = respEl.parentNode;
          if (!respParent) continue;
          while (respEl.firstChild) respParent.insertBefore(respEl.firstChild, respEl);
          respParent.removeChild(respEl);
        }

        var figureCount = 0;
        var previews = Array.prototype.slice.call(clone.querySelectorAll('web-preview'));
        for (var pi = 0; pi < previews.length; pi++) {
          var holder = previews[pi].closest('.attachment-container') || previews[pi];
          var p = document.createElement('p');
          figureCount += 1;
          p.textContent = '@@MCFIG' + figureCount + '@@';
          if (holder && holder.parentNode) holder.parentNode.replaceChild(p, holder);
        }

        var citeSet = Object.create(null);
        var citeCount = 0;
        var sups = Array.prototype.slice.call(clone.querySelectorAll('sup[data-turn-source-index]'));
        for (var si = 0; si < sups.length; si++) {
          var n = parseInt(sups[si].getAttribute('data-turn-source-index') || '', 10);
          if (!isFinite(n)) continue;
          if (!citeSet[n]) { citeSet[n] = true; citeCount += 1; }
          sups[si].parentNode && sups[si].parentNode.replaceChild(document.createTextNode('@@MCCITE' + n + '@@'), sups[si]);
        }

        var tableCount = 0;
        var tables = Array.prototype.slice.call(clone.querySelectorAll('table'));
        for (var ti = 0; ti < tables.length; ti++) {
          var rows = [];
          var trs = Array.prototype.slice.call(tables[ti].querySelectorAll('tr'));
          for (var ri = 0; ri < trs.length; ri++) {
            var cells = [];
            var kids = Array.prototype.slice.call(trs[ri].children);
            for (var ci = 0; ci < kids.length; ci++) {
              var tag = kids[ci].tagName;
              if (tag !== 'TD' && tag !== 'TH') continue;
              cells.push((kids[ci].textContent || '').replace(/\\s+/g, ' ').trim().replace(/\\|/g, '\\\\|'));
            }
            if (cells.length) rows.push(cells);
          }
          if (!rows.length) { tables[ti].parentNode && tables[ti].parentNode.removeChild(tables[ti]); continue }
          var width = 0;
          for (var wi = 0; wi < rows.length; wi++) width = Math.max(width, rows[wi].length);
          var grid = rows.map(function(r) {
            var copy = r.slice();
            while (copy.length < width) copy.push('');
            return copy;
          });
          tableCount += 1;
          var mdRows = ['| ' + grid[0].join(' | ') + ' |', '| ' + grid[0].map(function() { return '---' }).join(' | ') + ' |'];
          for (var gi = 1; gi < grid.length; gi++) mdRows.push('| ' + grid[gi].join(' | ') + ' |');
          var tp = document.createElement('p');
          tp.textContent = '@@MCTABLE' + tableCount + '@@';
          // 换行与引号在 HTML 属性往返中不可靠，统一 percent-encode 承载
          tp.setAttribute('data-mc-table-md', encodeURIComponent(mdRows.join('\\n')));
          tables[ti].parentNode && tables[ti].parentNode.replaceChild(tp, tables[ti]);
        }

        var noise = Array.prototype.slice.call(clone.querySelectorAll(
          'script, style, button, mat-icon, svg, noscript, response-element, sources-carousel-inline, sources-carousel, immersive-content-actions, thumb-up-button, thumb-down-button, .mc-workbench-btn, .mc-action-bar, .hide-from-message-actions'
        ));
        for (var ni = 0; ni < noise.length; ni++) {
          noise[ni].parentNode && noise[ni].parentNode.removeChild(noise[ni]);
        }

        var sources = [];
        var seen = Object.create(null);
        var sourceContainer = panel.querySelector('.source-list') || panel;
        var items = Array.prototype.slice.call(sourceContainer.querySelectorAll('browse-web-item'));
        for (var bi = 0; bi < items.length; bi++) {
          var link = items[bi].querySelector('a[href]');
          if (!link) continue;
          var href = link.getAttribute('href') || '';
          if (!href || href.indexOf('javascript:') === 0 || seen[href]) continue;
          seen[href] = true;
          var display = items[bi].querySelector('.display-name, [data-test-id="domain-name"]');
          var sub = items[bi].querySelector('.sub-title, [data-test-id="sub-title"]');
          sources.push({
            index: sources.length + 1,
            href: href,
            domain: display && display.textContent ? display.textContent.trim() : '',
            title: sub && sub.textContent ? sub.textContent.trim() : ''
          });
        }
        if (!sources.length) {
          var anchors = Array.prototype.slice.call(panel.querySelectorAll('.source-list a[href], a[href^="http"]'));
          for (var ai = 0; ai < anchors.length; ai++) {
            var ah = anchors[ai].getAttribute('href') || '';
            if (!ah || ah.indexOf('javascript:') === 0 || seen[ah]) continue;
            seen[ah] = true;
            var dt = '';
            try { dt = new URL(ah).hostname.replace(/^www\\./, '') } catch (e) {}
            sources.push({ index: sources.length + 1, href: ah, domain: dt, title: (anchors[ai].textContent || '').trim() });
          }
        }

        var canvasTitle = '';
        var h1 = clone.querySelector('h1');
        if (h1 && h1.textContent && h1.textContent.trim()) canvasTitle = h1.textContent.trim();
        if (!canvasTitle) {
          canvasTitle = (document.title || '').replace(/\\s*[-–—]\\s*Google Gemini\\s*$/i, '').trim();
        }

        return {
          found: true,
          reportHtml: clone.outerHTML,
          sources: sources,
          figureCount: figureCount,
          tableCount: tableCount,
          citationCount: citeCount,
          canvasTitle: canvasTitle,
          url: location.href
        };
      } catch (e) {
        return { found: false, error: String((e && e.message) || e) };
      }
    })();
  `
}

/**
 * Canvas 插图帧（OOPIF）直取脚本（子目标会话执行）。
 * 只认承载正文插图的文档：有 .viz-title/.image-container/data: 大图，或正文规模足够大；
 * shim/loader 外壳会被 html 长度与标记双重过滤掉。
 */
export function generateGeminiCanvasFigureExtractScript(): string {
  return `
    (function() {
      try {
        var de = document.documentElement;
        if (!de) return { isFigure: false };
        var html = de.outerHTML || '';
        var hasViz = !!document.querySelector('.viz-title');
        var hasImageContainer = !!document.querySelector('.image-container');
        var hasDataImage = html.indexOf('data:image/') !== -1;
        var bodyText = (document.body && document.body.textContent || '').replace(/\\s+/g, '');
        var isFigure = hasViz || hasImageContainer || (hasDataImage && html.length > 8000) || (html.length > 12000 && bodyText.length > 120);
        if (!isFigure) return { isFigure: false, url: location.href, htmlLen: html.length };
        var captionEl = document.querySelector('.caption');
        var top = 0;
        try { top = window.screenY || 0 } catch (e) {}
        return {
          isFigure: true,
          url: location.href,
          title: document.title || '',
          caption: captionEl ? (captionEl.textContent || '').replace(/\\s+/g, ' ').trim() : '',
          screenY: top,
          html: html
        };
      } catch (e) {
        return { isFigure: false, error: String((e && e.message) || e) };
      }
    })();
  `
}

/**
 * 在 Gemini Deep Research Canvas 的导出菜单中注入「存为文档」菜单项。
 * 该菜单是懒渲染的 mat-mdc-menu-panel（每次点开重建 DOM），所以用 MutationObserver
 * 在菜单出现时 clone 一个真实 GEM-MENU-ITEM 改 label/value/icon 插入。
 * 点击时取原生 copy 菜单项的中心坐标，console.log 把坐标回传给渲染层，
 * 由调用方走 sendMouseClick 真实点击原生 copy 项 → 读剪贴板。
 */
export function generateGeminiCanvasSaveButtonScript(): string {
  return `
    (function() {
      var BOUND_KEY = '__mcGeminiCanvasSaveBoundV6';
      if (document.documentElement && document.documentElement[BOUND_KEY]) return;
      if (document.documentElement) document.documentElement[BOUND_KEY] = true;
      var OBS_KEY = '__mcGeminiCanvasSaveObs';
      try { var old = window[OBS_KEY]; if (old && old.disconnect) old.disconnect(); } catch (e) {}

      var PREFIX = '__MC_GEMINI_CANVAS_SAVE__';
      var ITEM_VALUE = 'mc-save-note';
      var ITEM_LABEL = '存为文档';
      var ACCENT = '#2563eb';
      var ACCENT_HOVER = '#1d4ed8';
      // 菜单底色本身就是浅灰蓝，#eff6ff 在上面几乎看不出来，这里加深一档
      var CHIP = '#dbeafe';
      var CHIP_HOVER = '#bfdbfe';
      var SVG_NS = 'http://www.w3.org/2000/svg';
      var SAVE_ICON_PATHS = [
        ['path', { d: 'M11.35 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v5.35' }],
        ['path', { d: 'M14 2v5a1 1 0 0 0 1 1h5' }],
        ['path', { d: 'M14 19h6' }],
        ['path', { d: 'M17 16v6' }]
      ];

      function makeSaveIcon(size) {
        var svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('width', size);
        svg.setAttribute('height', size);
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        for (var i = 0; i < SAVE_ICON_PATHS.length; i++) {
          var p = document.createElementNS(SVG_NS, SAVE_ICON_PATHS[i][0]);
          var attrs = SAVE_ICON_PATHS[i][1];
          for (var k in attrs) { if (attrs.hasOwnProperty(k)) p.setAttribute(k, attrs[k]); }
          svg.appendChild(p);
        }
        return svg;
      }

      function isVisible(el) {
        try {
          if (!el || !el.isConnected) return false;
          var r = el.getBoundingClientRect();
          if (!r || r.width <= 0 || r.height <= 0) return false;
          var s = window.getComputedStyle(el);
          return s && s.display !== 'none' && s.visibility !== 'hidden';
        } catch (e) { return false; }
      }

      function canvasTitle() {
        var panel = document.querySelector('deep-research-immersive-panel');
        if (!panel) return '';
        var h = panel.querySelector('.markdown.markdown-main-panel h1, .markdown h1');
        if (h && h.textContent && h.textContent.trim()) return h.textContent.trim();
        return (document.title || '').replace(/\\s*[-–—]\\s*Google Gemini\\s*$/i, '').trim();
      }

      function injectItem(menuPanel) {
        if (!menuPanel || menuPanel.querySelector('gem-menu-item[value="' + ITEM_VALUE + '"]')) return;
        var content = menuPanel.querySelector('.mat-mdc-menu-content') || menuPanel;
        var copyItem = content.querySelector('gem-menu-item[value="copy"], gem-menu-item[data-test-id="copy-button"]');
        if (!copyItem) return;
        // 菜单项不一定直接挂在 .mat-mdc-menu-content 下（Gemini 用 COPY-BUTTON/GEM-MENU-ITEM
        // 等 wrapper 包一层），插入点必须取 copy 项所在的顶层子节点，否则 insertBefore 抛
        // NotFoundError 并中断整轮 scan。
        var copyHost = copyItem.parentElement;
        var anchor = copyHost && copyHost !== content && content.contains(copyHost) ? copyHost : copyItem;
        var clone = copyItem.cloneNode(true);
        clone.setAttribute('value', ITEM_VALUE);
        clone.setAttribute('aria-label', ITEM_LABEL);
        clone.removeAttribute('data-test-id');
        clone.removeAttribute('jslog');
        clone.classList.add('mc-canvas-save-item');
        var label = clone.querySelector('.label');
        if (label) label.textContent = ITEM_LABEL;
        // 原生项图标由 .lumi-symbols 的 ::before 按 fonticon 属性渲染 ligature，
        // 这里去掉属性后伪元素为空，改用与工作台「存为新文档」按钮相同的 SVG，
        // 并套同款浅蓝底 + 强调色，和原生菜单项区分开。
        var icon = clone.querySelector('mat-icon');
        if (icon) {
          icon.removeAttribute('fonticon');
          icon.removeAttribute('data-mat-icon-name');
          icon.textContent = '';
          icon.style.cssText =
            'width:26px;height:26px;margin:-1px 0 -1px -1px;' +
            'border-radius:7px;background:' + CHIP + ';color:' + ACCENT + ';' +
            'display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;';
          icon.appendChild(makeSaveIcon(20));
          clone.addEventListener('mouseenter', function() {
            icon.style.background = CHIP_HOVER;
            icon.style.color = ACCENT_HOVER;
          });
          clone.addEventListener('mouseleave', function() {
            icon.style.background = CHIP;
            icon.style.color = ACCENT;
          });
        }
        clone.addEventListener('click', function(ev) {
          ev.preventDefault();
          ev.stopPropagation();
          var nativeCopy = content.querySelector('gem-menu-item[value="copy"], gem-menu-item[data-test-id="copy-button"]');
          var rect = (nativeCopy || copyItem).getBoundingClientRect();
          try {
            console.log(PREFIX + JSON.stringify({
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
              title: canvasTitle()
            }));
          } catch (e) {}
        });
        content.insertBefore(clone, anchor);
      }

      function scan() {
        // 只在 Gemini 画布打开时注入，避免把菜单项加到普通对话的操作菜单里
        if (!document.querySelector('deep-research-immersive-panel')) return;
        var panels = document.querySelectorAll('.mat-mdc-menu-panel[role="menu"]');
        for (var i = 0; i < panels.length; i++) {
          if (isVisible(panels[i])) injectItem(panels[i]);
        }
      }

      var scheduled = false;
      function scheduleScan() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(function() { scheduled = false; scan(); }, 120);
      }
      try {
        var obs = new MutationObserver(scheduleScan);
        obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
        try { window[OBS_KEY] = obs; } catch (e) {}
      } catch (e) {}
      scan();
    })();
  `
}
