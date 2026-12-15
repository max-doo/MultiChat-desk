import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { compileGitignoreMatcher } from './gitignoreService'
import { createVisibilityClassifier } from './workbenchVisibility'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: {}
}))

const execFileAsync = promisify(execFile)

describe('createVisibilityClassifier', () => {
  it('always marks Tier 1 internal/OS paths as hard-hidden even when gitignored or hidden-toggle enabled', () => {
    const classifier = createVisibilityClassifier(null, () => false)

    for (const [rel, name, isDir] of [
      ['.git', '.git', true],
      ['.git/config', 'config', false],
      ['.trash', '.trash', true],
      ['.multideck/annotations', 'annotations', true],
      ['.multideck/diff-review', 'diff-review', true],
      ['.multideck/frontmatter-backup', 'frontmatter-backup', true],
      ['.multideck/office-backup', 'office-backup', true],
      ['.multideck/cache', 'cache', true],
      ['.multideck/logs', 'logs', true],
      ['docs/.DS_Store', '.DS_Store', false],
      ['Thumbs.db', 'Thumbs.db', false],
      ['desktop.ini', 'desktop.ini', false],
      ['.__mdrun-123.ps1', '.__mdrun-123.ps1', false]
    ] as const) {
      const res = classifier.classify(rel, name, isDir)
      expect(res.visibility).toBe('hard-hidden')
    }
  })

  it('classifies Tier 2A unconditional dependency, venv, tool cache, and git meta entries as default-hidden', () => {
    const classifier = createVisibilityClassifier(null, () => false)

    for (const [rel, name, isDir, lazy] of [
      ['node_modules', 'node_modules', true, true],
      ['.venv', '.venv', true, true],
      ['venv', 'venv', true, true],
      ['src/__pycache__', '__pycache__', true, true],
      ['pkg.egg-info', 'pkg.egg-info', true, true],
      ['.vscode', '.vscode', true, true],
      ['.idea', '.idea', true, true],
      ['.obsidian/cache', 'cache', true, true],
      ['.obsidian/workspace.json', 'workspace.json', false, false],
      ['.gitignore', '.gitignore', false, false],
      ['.gitattributes', '.gitattributes', false, false],
      ['src/main.pyc', 'main.pyc', false, false],
      ['notes.swp', 'notes.swp', false, false]
    ] as const) {
      const res = classifier.classify(rel, name, isDir)
      expect(res.visibility).toBe('default-hidden')
      expect(res.forceLazyDir).toBe(lazy)
    }

    const customVenv = classifier.classify('myenv', 'myenv', true, { hasPyvenvCfg: true })
    expect(customVenv.visibility).toBe('default-hidden')
    expect(customVenv.forceLazyDir).toBe(true)

    const insideHiddenDir = classifier.classify('myenv/lib/site.py', 'site.py', false, {
      parentIsHiddenItem: true,
      parentGitIgnored: true
    })
    expect(insideHiddenDir.visibility).toBe('default-hidden')
    expect(insideHiddenDir.gitIgnored).toBe(true)
  })

  it('classifies Tier 2B build/log/env entries as default-hidden only when gitignored', () => {
    const matcher = compileGitignoreMatcher('dist/\nbuild/\n.env\n.env.local\n*.log\n*.tmp\n')
    const classifier = createVisibilityClassifier(null, matcher)

    expect(classifier.classify('dist', 'dist', true)).toEqual({
      visibility: 'default-hidden',
      gitIgnored: true,
      forceLazyDir: true
    })
    expect(classifier.classify('build', 'build', true)).toEqual({
      visibility: 'default-hidden',
      gitIgnored: true,
      forceLazyDir: true
    })
    expect(classifier.classify('.env', '.env', false)).toEqual({
      visibility: 'default-hidden',
      gitIgnored: true,
      forceLazyDir: false
    })
    expect(classifier.classify('.env.local', '.env.local', false)).toEqual({
      visibility: 'default-hidden',
      gitIgnored: true,
      forceLazyDir: false
    })
    expect(classifier.classify('app.log', 'app.log', false)).toEqual({
      visibility: 'default-hidden',
      gitIgnored: true,
      forceLazyDir: false
    })

    // Not in .gitignore -> visible normally
    const plainClassifier = createVisibilityClassifier(null, () => false)
    expect(plainClassifier.classify('dist', 'dist', true)).toEqual({
      visibility: 'visible',
      gitIgnored: false,
      forceLazyDir: false
    })
    expect(plainClassifier.classify('app.log', 'app.log', false)).toEqual({
      visibility: 'visible',
      gitIgnored: false,
      forceLazyDir: false
    })
  })

  it('keeps Tier 3 PDF, Office, media, archives, and ignored user folders visible with gitIgnored flag', () => {
    const matcher = compileGitignoreMatcher('*.pdf\n*.docx\n*.pptx\n*.mp4\n*.zip\n参考资料/\n')
    const classifier = createVisibilityClassifier(null, matcher)

    for (const [rel, name, isDir] of [
      ['report.pdf', 'report.pdf', false],
      ['docs/spec.docx', 'spec.docx', false],
      ['slides.pptx', 'slides.pptx', false],
      ['demo.mp4', 'demo.mp4', false],
      ['bundle.zip', 'bundle.zip', false],
      ['参考资料', '参考资料', true]
    ] as const) {
      expect(classifier.classify(rel, name, isDir)).toEqual({
        visibility: 'visible',
        gitIgnored: true,
        forceLazyDir: false
      })
    }

    expect(classifier.classify('notes.md', 'notes.md', false)).toEqual({
      visibility: 'visible',
      gitIgnored: false,
      forceLazyDir: false
    })
  })

  it('handles collapsed .multideck/ in git ls-files ignoredPaths without hiding settings or user artifacts', () => {
    const matcher = compileGitignoreMatcher('.multideck/annotations/\n.multideck/image/\n')
    const ignoredPaths = new Set(['.multideck/', 'report.pdf', '参考资料/'])
    const classifier = createVisibilityClassifier(ignoredPaths, matcher)

    expect(classifier.classify('.multideck', '.multideck', true)).toEqual({
      visibility: 'visible',
      gitIgnored: false,
      forceLazyDir: false
    })
    expect(classifier.classify('.multideck/settings.json', 'settings.json', false, { parentGitIgnored: false })).toEqual({
      visibility: 'visible',
      gitIgnored: false,
      forceLazyDir: false
    })
    expect(classifier.classify('.multideck/image', 'image', true, { parentGitIgnored: false })).toEqual({
      visibility: 'visible',
      gitIgnored: true,
      forceLazyDir: false
    })
    expect(classifier.classify('.multideck/annotations', 'annotations', true, { parentGitIgnored: false })).toEqual({
      visibility: 'hard-hidden',
      gitIgnored: false,
      forceLazyDir: false
    })
    expect(classifier.classify('report.pdf', 'report.pdf', false)).toEqual({
      visibility: 'visible',
      gitIgnored: true,
      forceLazyDir: false
    })
    expect(classifier.classify('参考资料/deck.pptx', 'deck.pptx', false, { parentGitIgnored: true })).toEqual({
      visibility: 'visible',
      gitIgnored: true,
      forceLazyDir: false
    })
  })
})

describe('workbenchService readTree / readDirectory / search integration', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('shows gitignored PDF/Word/PPT/user folders dimmed, hides Tier 2 by default, supports lazy readDirectory and search filtering', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'multideck-vis-'))
    tempDirs.push(root)

    // Initialize a real git repo so listIgnoredPaths (.gitignore + git ls-files) exercises the live git path too
    await execFileAsync('git', ['init'], { cwd: root })

    await writeFile(
      path.join(root, '.gitignore'),
      '*.pdf\n*.docx\n*.pptx\ndist/\n*.log\nreferences/\n.multideck/annotations/\n.multideck/image/\n',
      'utf-8'
    )
    await writeFile(path.join(root, 'notes.md'), '# Notes\nhello world #visibletag\n', 'utf-8')
    await writeFile(path.join(root, 'report.pdf'), 'pdf-bytes', 'utf-8')
    await writeFile(path.join(root, 'spec.docx'), 'docx-bytes', 'utf-8')
    await writeFile(path.join(root, 'deck.pptx'), 'pptx-bytes', 'utf-8')
    await writeFile(path.join(root, 'app.log'), 'secret-log-keyword\n', 'utf-8')

    await mkdir(path.join(root, 'references'), { recursive: true })
    await writeFile(path.join(root, 'references', 'manual.pdf'), 'manual', 'utf-8')
    await writeFile(path.join(root, 'references', 'draft.md'), 'secret-ignored-md #hiddentag\n', 'utf-8')

    await mkdir(path.join(root, 'dist'), { recursive: true })
    await writeFile(path.join(root, 'dist', 'bundle.js'), 'console.log(1)', 'utf-8')

    await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(path.join(root, 'node_modules', 'pkg', 'README.md'), 'secret-nm-readme', 'utf-8')

    await mkdir(path.join(root, 'myenv', 'Lib'), { recursive: true })
    await writeFile(path.join(root, 'myenv', 'pyvenv.cfg'), 'home = C:\\Python312\n', 'utf-8')
    await writeFile(path.join(root, 'myenv', 'Lib', 'site.py'), 'pass\n', 'utf-8')

    await mkdir(path.join(root, '.multideck', 'annotations'), { recursive: true })
    await writeFile(path.join(root, '.multideck', 'annotations', 'a.json'), '{}', 'utf-8')
    await mkdir(path.join(root, '.multideck', 'image'), { recursive: true })
    await writeFile(path.join(root, '.multideck', 'image', 'pic.png'), 'png', 'utf-8')
    await writeFile(path.join(root, '.multideck', 'settings.json'), '{}', 'utf-8')

    const { readTree, readDirectory, search } = await import('./workbenchService')

    // 1. Default readTree (includeHidden: false)
    const defaultTree = await readTree(root)
    const defaultNames = defaultTree.map((n) => n.name)
    expect(defaultNames).toContain('report.pdf')
    expect(defaultNames).toContain('spec.docx')
    expect(defaultNames).toContain('deck.pptx')
    expect(defaultNames).toContain('notes.md')
    expect(defaultNames).toContain('references')
    expect(defaultNames).toContain('.multideck')

    // Tier 1 & Tier 2 hidden by default
    expect(defaultNames).not.toContain('.git')
    expect(defaultNames).not.toContain('.gitignore')
    expect(defaultNames).not.toContain('dist')
    expect(defaultNames).not.toContain('app.log')
    expect(defaultNames).not.toContain('node_modules')
    expect(defaultNames).not.toContain('myenv')

    const pdfNode = defaultTree.find((n) => n.name === 'report.pdf')
    expect(pdfNode?.gitIgnored).toBe(true)
    expect(pdfNode?.isHiddenItem).toBeUndefined()

    const notesNode = defaultTree.find((n) => n.name === 'notes.md')
    expect(notesNode?.gitIgnored).toBeUndefined()

    const refsNode = defaultTree.find((n) => n.name === 'references')
    expect(refsNode?.gitIgnored).toBe(true)
    expect(refsNode?.children?.map((c) => c.name)).toContain('manual.pdf')
    expect(refsNode?.children?.find((c) => c.name === 'manual.pdf')?.gitIgnored).toBe(true)

    const multideckNode = defaultTree.find((n) => n.name === '.multideck')
    expect(multideckNode?.gitIgnored).toBeUndefined()
    const multideckChildNames = multideckNode?.children?.map((c) => c.name) ?? []
    expect(multideckChildNames).toContain('settings.json')
    expect(multideckChildNames).toContain('image')
    expect(multideckChildNames).not.toContain('annotations')

    // 2. readTree with includeHidden: true
    const withHiddenTree = await readTree(root, { includeHidden: true })
    const hiddenNames = withHiddenTree.map((n) => n.name)
    expect(hiddenNames).toContain('.gitignore')
    expect(hiddenNames).toContain('dist')
    expect(hiddenNames).toContain('app.log')
    expect(hiddenNames).toContain('node_modules')
    expect(hiddenNames).toContain('myenv')
    expect(hiddenNames).not.toContain('.git')

    const nmNode = withHiddenTree.find((n) => n.name === 'node_modules')
    expect(nmNode?.isHiddenItem).toBe(true)
    expect(nmNode?.lazyChildren).toBe(true)
    expect(nmNode?.children).toBeUndefined()

    const myenvNode = withHiddenTree.find((n) => n.name === 'myenv')
    expect(myenvNode?.isHiddenItem).toBe(true)
    expect(myenvNode?.lazyChildren).toBe(true)

    // 3. Lazy readDirectory inside custom pyvenv.cfg dir propagates isHiddenItem
    const myenvChildren = await readDirectory(root, 'myenv', { includeHidden: true })
    expect(myenvChildren.children.map((c) => c.name)).toContain('Lib')
    const libChild = myenvChildren.children.find((c) => c.name === 'Lib')
    expect(libChild?.isHiddenItem).toBe(true)
    expect(libChild?.lazyChildren).toBe(true)

    const nmChildren = await readDirectory(root, 'node_modules', { includeHidden: true })
    expect(nmChildren.children.find((c) => c.name === 'pkg')?.isHiddenItem).toBe(true)

    // 4. Search: finds gitignored PDF by filename, skips Tier 2 & gitignored content/tags
    const pdfResults = await search(root, 'report.pdf')
    expect(pdfResults.some((r) => r.filePath === 'report.pdf' && r.matchType === 'filename' && r.gitIgnored === true)).toBe(true)

    const nmResults = await search(root, 'secret-nm-readme')
    expect(nmResults).toHaveLength(0)

    const logResults = await search(root, 'app.log')
    expect(logResults).toHaveLength(0)

    const ignoredMdContentResults = await search(root, 'secret-ignored-md')
    expect(ignoredMdContentResults).toHaveLength(0)

    const ignoredTagResults = await search(root, '#hiddentag')
    expect(ignoredTagResults).toHaveLength(0)

    const visibleTagResults = await search(root, '#visibletag')
    expect(visibleTagResults.some((r) => r.filePath === 'notes.md')).toBe(true)
  })
})
