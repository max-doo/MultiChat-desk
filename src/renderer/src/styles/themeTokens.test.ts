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
    const floors = ['app', 'surface-solid', 'surface-panel', 'surface-elevated'] as const
    for (const floor of floors) {
      const base = rgb(roles, floor)
      for (const role of ['warning', 'success', 'danger', 'info']) {
        const ink = rgb(roles, role)
        // Includes independently-used tint/elevation and the equation error surface.
        for (const alpha of [0, .1, .14, .15]) {
          expect(contrast(ink, mix(ink, base, alpha)), `${role} on ${floor} at ${alpha}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      const fill = rgb(roles, 'primary-fill')
      expect(contrast(textOnFill, mix(fill, base, .9)), `hover primary / ${floor}`).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(textOnFill, rgb(roles, 'primary-fill'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(textOnFill, rgb(roles, 'accent-indigo-fill'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(rgb(roles, 'fg-muted'), rgb(roles, 'surface-elevated'))).toBeGreaterThanOrEqual(4.5)
    expect(rgb(roles, 'surface-panel-hover')).not.toEqual(rgb(roles, 'surface-panel'))
  })

  it('emits the fixed overlay and hover utilities used in the renderer', async () => {
    const compiled = await postcss([tailwindcss(config)]).process('@tailwind utilities;', { from: undefined })
    const rules: Record<string, string> = {}
    compiled.root.walkRules((rule) => {
      rule.walkDecls('background-color', (decl) => { rules[rule.selector] = decl.value })
    })
    expect(rules['.bg-overlay-control-strong']).toBe('var(--overlay-control-bg-strong)')
    expect(rules['.bg-drawer-scrim']).toBe('var(--drawer-scrim)')
    expect(rules['.hover\\:bg-surface-panel-hover:hover']).toContain('--color-surface-panel-hover-rgb')
    expect(light['--overlay-control-bg-strong']).toBe('rgba(0, 0, 0, 0.95)')
    expect(light['--drawer-scrim']).toBe('rgba(0, 0, 0, 0.50)')
    expect(light['--overlay-scrim']).toBe('rgba(0, 0, 0, 0.72)')
  })
})