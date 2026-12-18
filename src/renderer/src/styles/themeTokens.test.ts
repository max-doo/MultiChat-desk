import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import { describe, expect, it } from 'vitest'

type RGB = [number, number, number]
type Roles = Record<string, string>
const require = createRequire(import.meta.url)
const config = require(resolve(process.cwd(), 'tailwind.config.js'))
const sheet = postcss.parse(readFileSync(resolve('src/renderer/src/styles/themeTokens.css'), 'utf8'))

function rolesFor(selector: string): Roles {
  const roles: Roles = {}
  sheet.nodes.forEach((rule) => {
    if (rule.type === 'rule' && rule.selectors.includes(selector)) {
      rule.walkDecls((decl) => { roles[decl.prop] = decl.value })
    }
  })
  return roles
}

function rgb(roles: Roles, name: string): RGB {
  const value = roles[`--color-${name}-rgb`]?.split(/\s+/).map(Number)
  if (value?.length !== 3 || value.some((channel) => !Number.isFinite(channel))) {
    throw new Error(`Missing RGB role: ${name}`)
  }
  return value as RGB
}

function mix(top: RGB, bottom: RGB, alpha: number): RGB {
  return top.map((channel, i) => channel * alpha + bottom[i] * (1 - alpha)) as RGB
}

function contrast(a: RGB, b: RGB): number {
  const luminance = (color: RGB): number => color.map((channel) => {
    const s = channel / 255
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4
  }).reduce((sum, channel, i) => sum + channel * [.2126, .7152, .0722][i], 0)
  const values = [luminance(a), luminance(b)]
  return (Math.max(...values) + .05) / (Math.min(...values) + .05)
}

const light = rolesFor(':root')
const dark = { ...light, ...rolesFor("html[data-app-theme='dark']") }
const scope = (mode: string, base: Roles): Roles => ({
  ...base, ...rolesFor(`[data-reader-scope][data-reader-canvas='${mode}']`)
})
const scopes: [string, Roles][] = [
  ['light app', light], ['dark app', dark], ['paper', scope('paper', light)],
  ['sepia', scope('sepia', light)], ['green', scope('green', light)], ['dark reader', scope('dark', dark)]
]

describe('theme color contract', () => {
  it.each(scopes)('%s keeps status, menu and solid action text legible', (_, roles) => {
    const textOnFill = rgb(roles, 'on-fill')
    const floors = ['app', 'surface-solid', 'surface-panel', 'surface-elevated', 'surface-chrome', 'surface-browser-toolbar'] as const
    for (const floor of floors) {
      const base = rgb(roles, floor)
      for (const role of ['warning', 'success', 'danger', 'info']) {
        const ink = rgb(roles, role)
        // warning 的浅底取亮琥珀（tint），其余角色仍是自身透明度组合。
        const tint = role === 'warning' ? rgb(roles, 'warning-tint') : ink
        // Includes independently-used tint/elevation and the equation error surface.
        for (const alpha of [0, .1, .14, .15]) {
          const minimum = role === 'danger' ? 3 : 4.5
          expect(contrast(ink, mix(tint, base, alpha)), `${role} on ${floor} at ${alpha}`).toBeGreaterThanOrEqual(minimum)
        }
      }
      const fill = rgb(roles, 'primary-fill')
      expect(contrast(textOnFill, mix(fill, base, .9)), `hover primary / ${floor}`).toBeGreaterThanOrEqual(3)
    }
    expect(contrast(textOnFill, rgb(roles, 'primary-fill'))).toBeGreaterThanOrEqual(3)
    expect(contrast(textOnFill, rgb(roles, 'accent-indigo-fill'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(rgb(roles, 'fg-muted'), rgb(roles, 'surface-elevated'))).toBeGreaterThanOrEqual(4.5)
    expect(rgb(roles, 'surface-panel-hover')).not.toEqual(rgb(roles, 'surface-panel'))
  })

  it('emits the fixed overlay and hover utilities used in the renderer', async () => {
    const compiled = await postcss([tailwindcss(config)]).process('@tailwind utilities;', { from: undefined })
    const rules: Record<string, string> = {}
    compiled.root.walkRules((rule) => {
      rule.walkDecls((decl) => {
        if (decl.prop === 'color' || decl.prop === 'background-color' || decl.prop === 'border-color') {
          rules[rule.selector] = decl.value
        }
      })
    })
    expect(rules['.bg-overlay-control-strong']).toBe('var(--overlay-control-bg-strong)')
    expect(rules['.bg-drawer-scrim']).toBe('var(--drawer-scrim)')
    expect(rules['.bg-surface-chrome']).toContain('--color-surface-chrome-rgb')
    expect(rules['.bg-surface-browser-toolbar']).toContain('--color-surface-browser-toolbar-rgb')
    expect(rules['.hover\\:bg-surface-panel-hover:hover']).toContain('--color-surface-panel-hover-rgb')
    expect(light['--overlay-control-bg-strong']).toBe('rgba(0, 0, 0, 0.95)')
    expect(light['--drawer-scrim']).toBe('rgba(0, 0, 0, 0.50)')
    expect(light['--overlay-scrim']).toBe('rgba(0, 0, 0, 0.72)')
    expect(rules['.text-git-change']).toContain('--color-git-change-rgb')
    expect(rules['.bg-git-change']).toContain('--color-git-change-rgb')
    expect(rules['.text-git-change-emphasis']).toContain('--color-git-change-emphasis-rgb')
    expect(rules['.text-accent-amber']).toContain('--color-accent-amber-rgb')
    expect(rules['.text-accent-amber-emphasis']).toContain('--color-accent-amber-emphasis-rgb')
    expect(rules['.text-accent-blue']).toContain('--color-accent-blue-rgb')
    expect(rules['.text-icon-success']).toContain('--color-icon-success-rgb')
    expect(rules['.text-icon-danger']).toContain('--color-icon-danger-rgb')
    expect(rules['.text-icon-error']).toContain('--color-icon-error-rgb')
    expect(rules['.text-icon-mindmap']).toContain('--color-icon-mindmap-rgb')
    expect(rules['.text-icon-drawio']).toContain('--color-icon-drawio-rgb')
    expect(rules['.text-info-action']).toContain('--color-info-action-rgb')
    expect(rules['.bg-info-action-surface']).toContain('--color-info-action-surface-rgb')
    expect(rules['.border-info-action-border']).toContain('--color-info-action-border-rgb')
    expect(rgb(light, 'git-change')).toEqual([245, 158, 11])
    expect(rgb(light, 'git-change-emphasis')).toEqual([217, 119, 6])
    expect(rgb(dark, 'git-change')).toEqual([251, 191, 36])
    expect(rgb(dark, 'git-change-emphasis')).toEqual([251, 191, 36])
    expect(rgb(light, 'git-gutter-added')).toEqual([52, 211, 153])
    expect(rgb(light, 'git-gutter-modified')).toEqual([56, 189, 248])
    expect(rgb(light, 'git-gutter-deleted')).toEqual([244, 63, 94])
    expect(rgb(light, 'git-gutter-added-label')).toEqual([16, 185, 129])
    expect(rgb(light, 'git-gutter-modified-label')).toEqual([2, 132, 199])
    expect(rgb(light, 'git-gutter-deleted-label')).toEqual([225, 29, 72])
    expect(rgb(dark, 'git-gutter-added')).toEqual([134, 239, 172])
    expect(rgb(dark, 'git-gutter-modified')).toEqual([147, 197, 253])
    expect(rgb(dark, 'git-gutter-deleted')).toEqual([251, 113, 133])
    expect(rgb(dark, 'git-gutter-added-label')).toEqual([134, 239, 172])
    expect(rgb(dark, 'git-gutter-modified-label')).toEqual([147, 197, 253])
    expect(rgb(dark, 'git-gutter-deleted-label')).toEqual([251, 113, 133])
    expect(rgb(light, 'accent-amber')).toEqual([245, 158, 11])
    expect(rgb(dark, 'accent-amber')).toEqual([245, 158, 11])
    expect(rgb(light, 'accent-amber-emphasis')).toEqual([217, 119, 6])
    expect(rgb(dark, 'accent-amber-emphasis')).toEqual([251, 191, 36])
    expect(rgb(light, 'accent-blue')).toEqual([59, 130, 246])
    expect(rgb(dark, 'accent-blue')).toEqual([96, 165, 250])
    expect(rgb(light, 'surface-browser-toolbar')).toEqual([255, 255, 255])
    expect(rgb(dark, 'surface-browser-toolbar')).toEqual([29, 33, 42])
    expect(rgb(light, 'icon-success')).toEqual([5, 150, 105])
    expect(rgb(light, 'icon-danger')).toEqual([244, 63, 94])
    expect(rgb(light, 'icon-error')).toEqual([239, 68, 68])
    expect(rgb(light, 'icon-mindmap')).toEqual([99, 102, 241])
    expect(rgb(light, 'icon-drawio')).toEqual([240, 135, 5])
    expect(rgb(dark, 'icon-success')).toEqual([134, 239, 172])
    expect(rgb(dark, 'icon-danger')).toEqual([251, 113, 133])
    expect(rgb(dark, 'icon-error')).toEqual([251, 113, 133])
    expect(rgb(dark, 'icon-mindmap')).toEqual([129, 140, 248])
    expect(rgb(dark, 'icon-drawio')).toEqual([251, 146, 60])
    expect(rgb(light, 'primary-fill')).toEqual([59, 130, 246])
    expect(rgb(dark, 'primary-fill')).toEqual([59, 130, 246])
    expect(rgb(light, 'danger')).toEqual([225, 29, 72])
    expect(rgb(light, 'danger-fill')).toEqual([220, 38, 38])
    expect(rgb(dark, 'danger')).toEqual([251, 113, 133])
    expect(rgb(light, 'warning')).toEqual([174, 80, 9])
    expect(rgb(light, 'warning-tint')).toEqual([245, 158, 11])
    expect(rgb(dark, 'warning')).toEqual([252, 211, 77])
    expect(rgb(dark, 'warning-tint')).toEqual([252, 211, 77])
    expect(rgb(light, 'info-action')).toEqual([29, 78, 216])
    expect(rgb(dark, 'info-action')).toEqual([147, 197, 253])
    expect(light['--color-info-action-surface-rgb']).toBe('239 246 255')
    expect(light['--color-info-action-border-alpha']).toBe('0.7')
    expect(dark['--color-info-action-surface-alpha']).toBe('1')
    expect(dark['--color-info-action-surface-hover-alpha']).toBe('1')
    expect(dark['--color-info-action-border-hover-alpha']).toBe('0.62')
    expect(contrast(rgb(dark, 'info-action'), rgb(dark, 'info-action-surface'))).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(rgb(dark, 'info-action'), rgb(dark, 'info-action-surface-hover'))
    ).toBeGreaterThanOrEqual(4.5)
  })
})
