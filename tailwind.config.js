/** @type {import('tailwindcss').Config} */
const colors = require('tailwindcss/colors')

module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // 冷灰调色板统一映射到 neutral，避免历史 gray/slate/zinc 类继续带蓝调。
        gray: colors.neutral,
        slate: colors.neutral,
        zinc: colors.neutral,
        primary: 'rgb(var(--color-primary-rgb) / <alpha-value>)',
        'primary-fill': 'rgb(var(--color-primary-fill-rgb) / <alpha-value>)',
        'on-fill': 'rgb(var(--color-on-fill-rgb) / <alpha-value>)',
        app: 'rgb(var(--color-app-rgb) / <alpha-value>)',
        sidebar: 'rgb(var(--color-sidebar-rgb) / <alpha-value>)',
        surface: {
          DEFAULT: 'rgb(var(--color-surface-rgb) / <alpha-value>)',
          solid: 'rgb(var(--color-surface-solid-rgb) / <alpha-value>)',
          chrome: 'rgb(var(--color-surface-chrome-rgb) / <alpha-value>)',
          panel: 'rgb(var(--color-surface-panel-rgb) / var(--color-surface-panel-alpha))',
          'panel-hover': 'rgb(var(--color-surface-panel-hover-rgb) / <alpha-value>)',
          'browser-toolbar': 'rgb(var(--color-surface-browser-toolbar-rgb) / <alpha-value>)',
          elevated: 'rgb(var(--color-surface-elevated-rgb) / <alpha-value>)',
          subtle: 'rgb(var(--color-surface-subtle-rgb) / var(--color-surface-subtle-alpha))',
          hover: 'rgb(var(--color-surface-hover-rgb) / var(--color-surface-hover-alpha))',
          active: 'rgb(var(--color-surface-active-rgb) / var(--color-surface-active-alpha))',
          input: 'rgb(var(--color-surface-input-rgb) / var(--color-surface-input-alpha))',
          code: 'rgb(var(--color-surface-code-rgb) / var(--color-surface-code-alpha))',
        },
        border: {
          DEFAULT: 'rgb(var(--color-border-rgb) / <alpha-value>)',
          subtle: 'rgb(var(--color-border-subtle-rgb) / var(--color-border-subtle-alpha))',
          strong: 'rgb(var(--color-border-strong-rgb) / var(--color-border-strong-alpha))',
        },
        fg: {
          primary: 'rgb(var(--color-fg-primary-rgb) / <alpha-value>)',
          secondary: 'rgb(var(--color-fg-secondary-rgb) / <alpha-value>)',
          muted: 'rgb(var(--color-fg-muted-rgb) / <alpha-value>)',
          subtle: 'rgb(var(--color-fg-subtle-rgb) / <alpha-value>)',
          disabled: 'rgb(var(--color-fg-disabled-rgb) / <alpha-value>)',
        },
        danger: 'rgb(var(--color-danger-rgb) / <alpha-value>)',
        warning: 'rgb(var(--color-warning-rgb) / <alpha-value>)',
        'warning-tint': 'rgb(var(--color-warning-tint-rgb) / <alpha-value>)',
        success: 'rgb(var(--color-success-rgb) / <alpha-value>)',
        info: 'rgb(var(--color-info-rgb) / <alpha-value>)',
        icon: {
          success: 'rgb(var(--color-icon-success-rgb) / <alpha-value>)',
          danger: 'rgb(var(--color-icon-danger-rgb) / <alpha-value>)',
          error: 'rgb(var(--color-icon-error-rgb) / <alpha-value>)',
          mindmap: 'rgb(var(--color-icon-mindmap-rgb) / <alpha-value>)',
          drawio: 'rgb(var(--color-icon-drawio-rgb) / <alpha-value>)'
        },
        'info-action': 'rgb(var(--color-info-action-rgb) / <alpha-value>)',
        'info-action-surface': 'rgb(var(--color-info-action-surface-rgb) / var(--color-info-action-surface-alpha))',
        'info-action-surface-hover': 'rgb(var(--color-info-action-surface-hover-rgb) / var(--color-info-action-surface-hover-alpha))',
        'info-action-border': 'rgb(var(--color-info-action-border-rgb) / var(--color-info-action-border-alpha))',
        'info-action-border-hover': 'rgb(var(--color-info-action-border-hover-rgb) / var(--color-info-action-border-hover-alpha))',
        'danger-fill': 'rgb(var(--color-danger-fill-rgb) / <alpha-value>)',
        'warning-fill': 'rgb(var(--color-warning-fill-rgb) / <alpha-value>)',
        'success-fill': 'rgb(var(--color-success-fill-rgb) / <alpha-value>)',
        'info-fill': 'rgb(var(--color-info-fill-rgb) / <alpha-value>)',
        'git-change': 'rgb(var(--color-git-change-rgb) / <alpha-value>)',
        'git-change-emphasis': 'rgb(var(--color-git-change-emphasis-rgb) / <alpha-value>)',
        'git-gutter-added': 'rgb(var(--color-git-gutter-added-rgb) / <alpha-value>)',
        'git-gutter-modified': 'rgb(var(--color-git-gutter-modified-rgb) / <alpha-value>)',
        'git-gutter-deleted': 'rgb(var(--color-git-gutter-deleted-rgb) / <alpha-value>)',
        'git-gutter-added-label': 'rgb(var(--color-git-gutter-added-label-rgb) / <alpha-value>)',
        'git-gutter-modified-label': 'rgb(var(--color-git-gutter-modified-label-rgb) / <alpha-value>)',
        'git-gutter-deleted-label': 'rgb(var(--color-git-gutter-deleted-label-rgb) / <alpha-value>)',
        highlight: 'rgb(var(--color-highlight-rgb) / <alpha-value>)',
        'on-highlight': 'rgb(var(--color-on-highlight-rgb) / <alpha-value>)',
        'image-canvas-light': 'rgb(var(--color-image-canvas-light-rgb) / <alpha-value>)',
        'image-canvas-dark': 'rgb(var(--color-image-canvas-dark-rgb) / <alpha-value>)',
        accent: {
          indigo: 'rgb(var(--color-accent-indigo-rgb) / <alpha-value>)',
          'indigo-fill': 'rgb(var(--color-accent-indigo-fill-rgb) / <alpha-value>)',
          purple: 'rgb(var(--color-accent-purple-rgb) / <alpha-value>)',
          violet: 'rgb(var(--color-accent-violet-rgb) / <alpha-value>)',
          pink: 'rgb(var(--color-accent-pink-rgb) / <alpha-value>)',
          cyan: 'rgb(var(--color-accent-cyan-rgb) / <alpha-value>)',
          teal: 'rgb(var(--color-accent-teal-rgb) / <alpha-value>)',
          sky: 'rgb(var(--color-accent-sky-rgb) / <alpha-value>)',
          blue: 'rgb(var(--color-accent-blue-rgb) / <alpha-value>)',
          orange: 'rgb(var(--color-accent-orange-rgb) / <alpha-value>)',
          amber: 'rgb(var(--color-accent-amber-rgb) / <alpha-value>)',
          'amber-emphasis': 'rgb(var(--color-accent-amber-emphasis-rgb) / <alpha-value>)'
        },
        'text-primary': 'rgb(var(--color-fg-primary-rgb) / <alpha-value>)',
        'text-secondary': 'rgb(var(--color-fg-muted-rgb) / <alpha-value>)',
        'overlay-scrim': 'var(--overlay-scrim)',
        'overlay-scrim-dim': 'var(--overlay-scrim-dim)',
        'overlay-control': 'var(--overlay-control-bg)',
        'overlay-control-strong': 'var(--overlay-control-bg-strong)',
        'drawer-scrim': 'var(--drawer-scrim)',
        'overlay-control-hover': 'var(--overlay-control-bg-hover)',
        'overlay-fg': 'var(--overlay-control-fg)',
        'overlay-fg-strong': 'var(--overlay-control-fg-strong)',
        'overlay-border': 'var(--overlay-control-border)',
        'overlay-danger': 'var(--overlay-danger-fg)',
        'terminal-canvas': 'var(--terminal-canvas-bg)',
      },
      fontFamily: {
        display: ['Roboto', 'sans-serif']
      },
      fontSize: {
        // 语义字号 token：以已认可区域（SettingsDrawer 的 text-sm=14px 正文）为基准
        // tiny    10px  角标/计数 badge
        // caption 11px  说明/次要文字
        // label   12px  表单标签、tab
        // body    14px  正文（≈原 text-sm）
        // body-lg 16px  大正文/编辑器（≈原 text-base）
        // title   19px  弹窗/区块标题
        // title-lg 24px 页面级标题
        tiny: ['10px', { lineHeight: '14px' }],
        caption: ['11px', { lineHeight: '16px' }],
        label: ['12px', { lineHeight: '16px' }],
        body: ['14px', { lineHeight: '21px' }],
        'body-lg': ['16px', { lineHeight: '24px' }],
        title: ['19px', { lineHeight: '28px' }],
        'title-lg': ['24px', { lineHeight: '32px' }],
        'title-xl': ['32px', { lineHeight: '40px' }]
      },
      zIndex: {
        dropdown: '30',
        popover: '50',
        modal: '100'
      },
      boxShadow: {
        toc: 'var(--shadow-toc)',
        page: 'var(--shadow-page)'
      },
      borderRadius: {
        DEFAULT: '0.75rem'
      }
    }
  },
  plugins: [require('@tailwindcss/typography')]
}

