import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./workbenchService', () => ({
  assertSafePath: async (root: string, rel: string) => {
    const resolvedRoot = path.resolve(root)
    const target = path.resolve(resolvedRoot, rel)
    if (!target.startsWith(resolvedRoot)) {
      throw new Error('越界路径')
    }
    return target
  },
  authorizeWorkspaceRoot: () => undefined,
  markWorkspaceSelfWrite: () => undefined
}))

import {
  clearEpubDraft,
  closeEpub,
  handleWorkbenchEpubProtocolRequest,
  openEpub,
  readEpubEntryText,
  resolveZipPath,
  saveEpub,
  searchEpub,
  stageEpubDraft
} from './epubService'
import {
  injectEpubBridgeAssets,
  spliceBodyIntoXhtml,
  WORKBENCH_EPUB_READER_STYLE
} from '../../shared/utils/epubRuntime'

const tempDirs: string[] = []

async function createTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'multideck-epub-test-'))
  tempDirs.push(dir)
  return dir
}

async function buildSampleEpub3(options?: {
  encryptionXml?: string
  fontBytes?: Uint8Array
  uniqueId?: string
}): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  )

  if (options?.encryptionXml) {
    zip.file('META-INF/encryption.xml', options.encryptionXml)
  }

  const uid = options?.uniqueId ?? 'urn:uuid:12345678-1234-1234-1234-1234567890ab'
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookId">${uid}</dc:identifier>
    <dc:title>原始测试书名</dc:title>
    <dc:creator>测试作者</dc:creator>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover-img" href="Images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="Text/ch%201.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="css1" href="Styles/main.css" media-type="text/css"/>
    ${options?.fontBytes ? '<item id="font1" href="Fonts/test.woff2" media-type="font/woff2"/>' : ''}
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`
  )

  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <ol>
      <li><a href="Text/ch%201.xhtml">第一章 开始</a>
        <ol>
          <li><a href="Text/ch%201.xhtml#sec1">第一节 子标题</a></li>
        </ol>
      </li>
      <li><a href="Text/ch2.xhtml">第二章 深入</a></li>
    </ol>
  </nav>
</body>
</html>`
  )

  zip.file(
    'OEBPS/Text/ch 1.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head>
  <title>第一章</title>
  <link rel="stylesheet" type="text/css" href="../Styles/main.css"/>
</head>
<body class="chapter">
  <h1 id="sec1">第一章标题</h1>
  <p>这里是包含关键字 麒麟 的段落。</p>
  <script>window.__hacked = true;</script>
</body>
</html>`
  )

  zip.file(
    'OEBPS/Text/ch2.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章</title></head>
<body>
  <h1>第二章标题</h1>
  <p>第二章内容包含 麒麟 与其他文字。</p>
</body>
</html>`
  )

  zip.file('OEBPS/Styles/main.css', 'body { font-family: serif; }')
  zip.file('OEBPS/Images/cover.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (options?.fontBytes) {
    zip.file('OEBPS/Fonts/test.woff2', options.fontBytes)
  }

  return zip.generateAsync({ type: 'nodebuffer' })
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('epubService', () => {
  it('解析 EPUB3 元数据、嵌套目录、带空格路径并屏蔽书中脚本', async () => {
    const ws = await createTempWorkspace()
    const epubPath = path.join(ws, 'sample.epub')
    await writeFile(epubPath, await buildSampleEpub3())

    const opened = await openEpub(ws, 'sample.epub')
    expect(opened.encrypted).toBe(false)
    expect(opened.metadata.title).toBe('原始测试书名')
    expect(opened.metadata.creator).toBe('测试作者')
    expect(opened.coverPath).toBe('OEBPS/Images/cover.png')
    expect(opened.spine.map((s) => s.href)).toEqual(['OEBPS/Text/ch 1.xhtml', 'OEBPS/Text/ch2.xhtml'])
    expect(opened.toc).toHaveLength(2)
    expect(opened.toc[0].children).toHaveLength(1)
    expect(opened.toc[0].children[0].fragment).toBe('sec1')

    const ch1Url = `workbench-file://epub/${opened.sessionToken}/OEBPS/Text/ch%201.xhtml?epub-mode=read`
    const res = await handleWorkbenchEpubProtocolRequest(new Request(ch1Url))
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).not.toContain('window.__hacked')
    expect(html).toContain('__meb_style')
    expect(html).toContain('__meb_runtime')

    const matches = await searchEpub(opened.sessionToken, '麒麟')
    expect(matches).toHaveLength(2)
    expect(matches[0].spineIndex).toBe(0)
    expect(matches[1].spineIndex).toBe(1)

    await closeEpub(opened.sessionToken)
  })

  it('区分 DRM 加密与 IDPF 字体混淆并正确解混淆', async () => {
    const ws = await createTempWorkspace()
    const uid = 'urn:uuid:font-obf-test'
    const plainFont = Buffer.from('wOF2TESTFONTBYTES0123456789')
    const key = createHash('sha1').update(uid, 'utf8').digest()
    const obfFont = Buffer.from(plainFont)
    for (let i = 0; i < obfFont.length; i += 1) {
      obfFont[i] = obfFont[i] ^ key[i % key.length]
    }

    const fontEpub = await buildSampleEpub3({
      uniqueId: uid,
      fontBytes: obfFont,
      encryptionXml: `<?xml version="1.0" encoding="utf-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlenc#">
  <EncryptedData>
    <EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <CipherData><CipherReference URI="OEBPS/Fonts/test.woff2"/></CipherData>
  </EncryptedData>
</encryption>`
    })
    await writeFile(path.join(ws, 'font.epub'), fontEpub)
    const openedFont = await openEpub(ws, 'font.epub')
    expect(openedFont.encrypted).toBe(false)
    expect(openedFont.hasFontObfuscation).toBe(true)

    const fontRes = await handleWorkbenchEpubProtocolRequest(
      new Request(`workbench-file://epub/${openedFont.sessionToken}/OEBPS/Fonts/test.woff2`)
    )
    expect(fontRes.status).toBe(200)
    const gotFont = Buffer.from(await fontRes.arrayBuffer())
    expect(gotFont.equals(plainFont)).toBe(true)
    await closeEpub(openedFont.sessionToken)

    const drmEpub = await buildSampleEpub3({
      encryptionXml: `<?xml version="1.0" encoding="utf-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlenc#">
  <EncryptedData>
    <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <CipherData><CipherReference URI="OEBPS/Text/ch2.xhtml"/></CipherData>
  </EncryptedData>
</encryption>`
    })
    await writeFile(path.join(ws, 'drm.epub'), drmEpub)
    const openedDrm = await openEpub(ws, 'drm.epub')
    expect(openedDrm.encrypted).toBe(true)
    await closeEpub(openedDrm.sessionToken)
  })

  it('spliceBodyIntoXhtml 保留原文档头部并剥离冗余 body xmlns', () => {
    const original = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Test</title></head>
<body><p>旧内容</p></body>
</html>`
    const spliced = spliceBodyIntoXhtml(
      original,
      '<body xmlns="http://www.w3.org/1999/xhtml" class="edited"><p>新内容<br/></p></body>'
    )
    expect(spliced).toContain('xmlns:epub="http://www.idpf.org/2007/ops"')
    expect(spliced).toContain('<body class="edited"><p>新内容<br/></p></body>')
    expect(spliced).not.toMatch(/<body[^>]*xmlns=/)
  })

  it('完整保存闭环：修改元数据、章节、目录标签与插图并按 OCF 规范重打包', async () => {
    const ws = await createTempWorkspace()
    const rel = 'book.epub'
    const abs = path.join(ws, rel)
    await writeFile(abs, await buildSampleEpub3())

    const opened = await openEpub(ws, rel)
    const ch1Orig = await readEpubEntryText(opened.sessionToken, 'OEBPS/Text/ch 1.xhtml')
    const ch1Next = spliceBodyIntoXhtml(
      ch1Orig,
      '<body class="chapter"><h1 id="sec1">修改后的章节</h1><p>新增段落<img src="../Images/added.png" alt="pic"/></p></body>'
    )

    // 先验证草稿覆盖层能即时影响搜索
    await stageEpubDraft({
      sessionToken: opened.sessionToken,
      chapters: [{ href: 'OEBPS/Text/ch 1.xhtml', xhtml: ch1Next }]
    })
    const draftHits = await searchEpub(opened.sessionToken, '新增段落')
    expect(draftHits).toHaveLength(1)
    await clearEpubDraft(opened.sessionToken)

    const saved = await saveEpub({
      workspaceRoot: ws,
      relativePath: rel,
      sessionToken: opened.sessionToken,
      baseMtime: opened.mtime,
      metadata: { title: '更新后的书名', creator: '新作者', publisher: '新出版社' },
      chapterUpdates: [{ href: 'OEBPS/Text/ch 1.xhtml', xhtml: ch1Next }],
      addedImages: [
        {
          entryPath: 'OEBPS/Images/added.png',
          mediaType: 'image/png',
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47])
        }
      ],
      tocLabelUpdates: [{ href: 'OEBPS/Text/ch 1.xhtml', fragment: null, label: '第一章 改名' }]
    })

    expect(saved.written).toBe(true)
    expect(saved.sessionToken).toBeTruthy()

    // 验证 OCF 首条目规范：mimetype 压缩方法 0 且无 extra field
    const outBytes = await readFile(abs)
    expect(outBytes.subarray(0, 4).toString('hex')).toBe('504b0304')
    expect(outBytes.readUInt16LE(8)).toBe(0)
    expect(outBytes.readUInt16LE(26)).toBe(8)
    expect(outBytes.readUInt16LE(28)).toBe(0)
    expect(outBytes.subarray(30, 38).toString('ascii')).toBe('mimetype')
    expect(outBytes.subarray(38, 58).toString('ascii')).toBe('application/epub+zip')

    // 验证备份生成
    const backupFiles = await readdir(path.join(ws, '.multideck', 'office-backup'))
    expect(backupFiles.some((f) => f.endsWith('.epub'))).toBe(true)

    // 重开验证修改全部生效
    const reopened = await openEpub(ws, rel)
    expect(reopened.metadata.title).toBe('更新后的书名')
    expect(reopened.metadata.creator).toBe('新作者')
    expect(reopened.metadata.publisher).toBe('新出版社')
    expect(reopened.toc[0].label).toBe('第一章 改名')
    const reopenedCh1 = await readEpubEntryText(reopened.sessionToken, 'OEBPS/Text/ch 1.xhtml')
    expect(reopenedCh1).toContain('修改后的章节')
    expect(reopenedCh1).toContain('../Images/added.png')

    // 校验非法 XHTML 会直接报错拒绝保存
    await expect(
      saveEpub({
        workspaceRoot: ws,
        relativePath: rel,
        sessionToken: reopened.sessionToken,
        baseMtime: reopened.mtime,
        chapterUpdates: [{ href: 'OEBPS/Text/ch2.xhtml', xhtml: '<html><body><p>broken<br></p></body></html>' }]
      })
    ).rejects.toThrow(/XML\/XHTML/)

    // 验证 mtime 冲突检测
    const future = new Date(Date.now() + 10_000)
    await utimes(abs, future, future)
    const diskStat = await stat(abs)
    const conflictRes = await saveEpub({
      workspaceRoot: ws,
      relativePath: rel,
      sessionToken: reopened.sessionToken,
      baseMtime: reopened.mtime,
      metadata: { title: '不应直接覆盖' }
    })
    expect(conflictRes.conflict).toBe(true)
    expect(conflictRes.diskMtime).toBe(diskStat.mtimeMs)
    await closeEpub(reopened.sessionToken)
  })

  it('resolveZipPath 正确处理相对路径与越界防御', () => {
    expect(resolveZipPath('OEBPS/Text/ch1.xhtml', '../Images/a%20b.png#top')).toEqual({
      path: 'OEBPS/Images/a b.png',
      fragment: 'top'
    })
    expect(resolveZipPath('OEBPS/Text/ch1.xhtml', '../../../../etc/passwd')).toEqual({
      path: 'etc/passwd',
      fragment: null
    })
  })

  it('injectEpubBridgeAssets 展开自闭合非空 HTML 标签并保护 SVG 与 void 标签', () => {
    const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title/></head>
<body>
  <a id="page1"/>
  <div class="clear"/>
  <p>正文<br/><img src="a.png"/></p>
  <svg viewBox="0 0 10 10"><path d="M0 0"/></svg>
</body>
</html>`
    const out = injectEpubBridgeAssets(xhtml, 'style.css', 'runtime.js', 'read')
    expect(out).toContain('<title></title>')
    expect(out).toContain('<a id="page1"></a>')
    expect(out).toContain('<div class="clear"></div>')
    expect(out).toContain('<br/>')
    expect(out).toContain('<img src="a.png"/>')
    expect(out).toContain('<svg viewBox="0 0 10 10"><path d="M0 0"/></svg>')
  })

  it('EPUB 阅读与编辑 iframe 使用统一滚动条样式', () => {
    expect(WORKBENCH_EPUB_READER_STYLE).toContain('::-webkit-scrollbar')
    expect(WORKBENCH_EPUB_READER_STYLE).toContain('--mc-scrollbar-thumb: rgba(31, 31, 31, 0.15)')
    expect(WORKBENCH_EPUB_READER_STYLE).toContain('--mc-scrollbar-thumb: rgba(214, 228, 255, 0.14)')
  })

  it('EPUB 2 (toc.ncx) 解析、替换封面扩展名、目录重命名并返回最新 toc 且无重复 ZIP 条目', async () => {
    const ws = await createTempWorkspace()
    const rel = 'epub2.epub'
    const abs = path.join(ws, rel)

    const zip = new JSZip()
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
    )
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">epub2-test</dc:identifier>
    <dc:title>EPUB2 旧书名</dc:title>
    <meta name="cover" content="cov"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cov" href="Images/cover.png" media-type="image/png"/>
    <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="c1"/></spine>
</package>`
    )
    zip.file(
      'OEBPS/toc.ncx',
      `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>旧目录一</text></navLabel>
      <content src="Text/ch1.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`
    )
    zip.file(
      'OEBPS/Text/ch1.xhtml',
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>1</title></head><body><p>hi</p></body></html>`
    )
    zip.file('OEBPS/Images/cover.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await writeFile(abs, await zip.generateAsync({ type: 'nodebuffer' }))

    const opened = await openEpub(ws, rel)
    expect(opened.coverPath).toBe('OEBPS/Images/cover.png')
    expect(opened.toc[0].label).toBe('旧目录一')

    const saved = await saveEpub({
      workspaceRoot: ws,
      relativePath: rel,
      sessionToken: opened.sessionToken,
      baseMtime: opened.mtime,
      coverReplacement: {
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
        mediaType: 'image/jpeg',
        fileName: 'new-cover.jpg'
      },
      tocLabelUpdates: [{ href: 'OEBPS/Text/ch1.xhtml', fragment: null, label: '新目录一' }]
    })

    expect(saved.written).toBe(true)
    expect(saved.coverPath).toBe('OEBPS/Images/cover.jpg')
    expect(saved.toc?.[0]?.label).toBe('新目录一')
    expect(saved.spine?.[0]?.label).toBe('新目录一')

    const outZip = await JSZip.loadAsync(await readFile(abs))
    const names = Object.keys(outZip.files).filter((n) => !outZip.files[n].dir)
    expect(names).not.toContain('OEBPS/Images/cover.png')
    expect(names).toContain('OEBPS/Images/cover.jpg')
    expect(new Set(names).size).toBe(names.length)

    if (saved.sessionToken) await closeEpub(saved.sessionToken)
  })
})
