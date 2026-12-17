import { useCallback, useEffect, useRef, useState } from 'react'
import Modal from './ui/Modal'
import { AppIcon } from './icons/AppIcon'
import { useAppStore } from '../store/appStore'
import { buildSkillInstallCommand } from '../utils/cliGuide'
import type { CliIntegrationStatus } from '../../../shared/types/cli'
import { useUpdateModalOpen, useUpdateState } from '../hooks/useUpdateState'
import './VersionOnboardingModal.css'

const TOTAL_STEPS = 5

const STEP_LABELS = [
  '第 1 页：自由组合模式',
  '第 2 页：文档工作台',
  '第 3 页：快捷窗口',
  '第 4 页：multideck CLI',
  '第 5 页：问题反馈'
] as const

function FreeWorkbenchIllustration(): JSX.Element {
  return (
    <svg viewBox="0 0 520 280" className="w-full h-auto block select-none" aria-label="自由组合模式动画">
      {/* 顶部极简胶囊：缩略图同步体现 左右双栏 → 左一右二 → 四宫格 */}
      <g transform="translate(194, 16)">
        <rect x="0" y="0" width="132" height="18" rx="9" className="vo-svg-card-bg" strokeWidth="1" />
        <rect x="9" y="5" width="5" height="8" rx="1" fill="#3b82f6" fillOpacity="0.75" />
        <rect x="15.5" y="5" width="5" height="8" rx="1" fill="#3b82f6" fillOpacity="0.45" />
        <line x1="9" y1="9" x2="14" y2="9" stroke="#ffffff" strokeWidth="1.2" className="vo-free-pill-left" />
        <line x1="15.5" y1="9" x2="20.5" y2="9" stroke="#ffffff" strokeWidth="1.2" className="vo-free-pill-right" />
        <text x="29" y="12" fontSize="8.5" className="vo-svg-ink" fontWeight="600">自由布局</text>
        <text x="115" y="12.5" fontSize="11" fill="#3b82f6" fontWeight="700">+</text>
      </g>

      {/* 左侧主列：V1=176（双栏）→ V2=222（左一右二全高）→ V3=106（四宫格左上） */}
      <g transform="translate(30, 42)">
        <rect x="0" y="0" width="224" height="176" rx="8" className="vo-svg-ai-bg vo-free-pane-tl" strokeWidth="1.2" />
        <circle cx="14" cy="14" r="4.5" fill="#3b82f6" />
        <text x="24" y="17" fontSize="9.5" fill="#1d4ed8" fontWeight="600">AI 对话 / Agent</text>
        <g className="vo-free-reply-multi">
          <rect x="13" y="34" width="128" height="6" rx="3" fill="#93c5fd" fillOpacity="0.55" />
          <rect x="13" y="48" width="178" height="6" rx="3" fill="#3b82f6" fillOpacity="0.82" />
          <rect x="13" y="62" width="146" height="6" rx="3" fill="#3b82f6" fillOpacity="0.55" />
          <rect x="13" y="76" width="162" height="6" rx="3" fill="#3b82f6" fillOpacity="0.38" />
        </g>
        <g className="vo-free-v2-reply">
          <rect x="13" y="34" width="148" height="6" rx="3" fill="#3b82f6" fillOpacity="0.72" />
          <rect x="13" y="48" width="184" height="6" rx="3" fill="#3b82f6" fillOpacity="0.45" />
          <rect x="13" y="66" width="196" height="58" rx="6" className="vo-svg-card-bg" strokeWidth="1" />
          <rect x="22" y="78" width="118" height="5" rx="2.5" fill="#10b981" fillOpacity="0.72" />
          <rect x="22" y="90" width="154" height="5" rx="2.5" fill="#3b82f6" fillOpacity="0.48" />
          <rect x="22" y="102" width="132" height="5" rx="2.5" fill="#3b82f6" fillOpacity="0.35" />
          <rect x="13" y="138" width="168" height="6" rx="3" fill="#3b82f6" fillOpacity="0.65" />
          <rect x="13" y="152" width="140" height="6" rx="3" fill="#3b82f6" fillOpacity="0.42" />
          <rect x="13" y="166" width="188" height="6" rx="3" fill="#3b82f6" fillOpacity="0.30" />
        </g>
        <g className="vo-free-reply-single">
          <rect x="13" y="34" width="114" height="6" rx="3" fill="#f59e0b" fillOpacity="0.45" />
          <rect x="13" y="48" width="176" height="6" rx="3" fill="#3b82f6" fillOpacity="0.82" />
          <rect x="13" y="62" width="136" height="6" rx="3" fill="#3b82f6" fillOpacity="0.52" />
        </g>
      </g>

      {/* 右上窗格：V1=Claude（高176，配底栏）→ V2/V3=网页/资料（高106，无底栏） */}
      <g transform="translate(266, 42)">
        <g className="vo-free-ai2-wrap">
          <rect x="0" y="0" width="224" height="176" rx="8" className="vo-svg-ai-bg vo-free-ai2-rect" strokeWidth="1.2" />
          <circle cx="14" cy="14" r="4.5" fill="#6366f1" />
          <text x="24" y="17" fontSize="9.5" fill="#4338ca" fontWeight="600">Claude</text>
          <g className="vo-free-reply-multi">
            <rect x="13" y="34" width="116" height="6" rx="3" fill="#a5b4fc" fillOpacity="0.55" />
            <rect x="13" y="48" width="184" height="6" rx="3" fill="#6366f1" fillOpacity="0.80" />
            <rect x="13" y="62" width="132" height="6" rx="3" fill="#6366f1" fillOpacity="0.52" />
            <rect x="13" y="76" width="150" height="6" rx="3" fill="#6366f1" fillOpacity="0.36" />
          </g>
        </g>

        <g className="vo-free-pane-web">
          <rect x="0" y="0" width="224" height="106" rx="8" className="vo-svg-teal-bg" strokeWidth="1.2" />
          <circle cx="14" cy="14" r="4.5" fill="#0d9488" />
          <text x="24" y="17" fontSize="9.5" fill="#0f766e" fontWeight="600">网页 / 资料</text>
          <rect x="13" y="30" width="196" height="12" rx="4" fill="#14b8a6" fillOpacity="0.14" />
          <rect x="13" y="50" width="166" height="5.5" rx="2.5" fill="#0d9488" fillOpacity="0.35" />
          <rect x="13" y="62" width="184" height="5.5" rx="2.5" fill="#0d9488" fillOpacity="0.25" />
          <rect x="13" y="74" width="140" height="5.5" rx="2.5" fill="#0d9488" fillOpacity="0.25" />
        </g>
      </g>

      {/* 右下窗格（V2 左一右二期间为「终端」：外层定位与内层动效分离） */}
      <g transform="translate(266, 158)">
        <g className="vo-free-pane-term">
          <rect x="0" y="0" width="224" height="106" rx="8" fill="#171717" stroke="#404040" strokeWidth="1.2" />
          <circle cx="14" cy="14" r="4.5" fill="#737373" />
          <text x="24" y="17" fontSize="9.5" fill="#d4d4d4" fontWeight="600">终端</text>
          <text x="14" y="39" fontSize="8.5" fill="#a3a3a3" fontFamily="monospace">$ pnpm run build</text>
          <text x="14" y="55" fontSize="8.5" fill="#38bdf8" fontFamily="monospace">building renderer...</text>
          <rect x="14" y="67" width="128" height="18" rx="4" fill="#10b981" fillOpacity="0.16" />
          <text x="22" y="79" fontSize="8.5" fill="#34d399" fontFamily="monospace">✓ 3 targets ready</text>
        </g>
      </g>

      {/* 下排异构窗格（V3 四宫格：左下导图 + 右下文件，铺满到底部） */}
      <g className="vo-free-quad-row">
        <g transform="translate(30, 158)">
          <rect x="0" y="0" width="224" height="106" rx="8" className="vo-svg-teal-bg" strokeWidth="1.2" />
          <circle cx="14" cy="14" r="4.5" fill="#0d9488" />
          <text x="24" y="17" fontSize="9.5" fill="#0f766e" fontWeight="600">思维导图</text>
          <rect x="16" y="48" width="44" height="15" rx="4" fill="#14b8a6" fillOpacity="0.22" stroke="#0d9488" strokeWidth="1" />
          <path d="M 60 55.5 C 76 55.5, 76 41, 94 41 M 60 55.5 C 76 55.5, 76 70, 94 70" fill="none" stroke="#0d9488" strokeWidth="1.2" />
          <rect x="94" y="35" width="62" height="12" rx="3" fill="#14b8a6" fillOpacity="0.18" />
          <rect x="94" y="64" width="76" height="12" rx="3" fill="#14b8a6" fillOpacity="0.18" />
        </g>

        <g transform="translate(266, 158)">
          <rect x="0" y="0" width="224" height="106" rx="8" className="vo-svg-doc-bg" strokeWidth="1.2" />
          <rect x="10" y="10" width="9" height="11" rx="2" fill="#e5e5e5" stroke="#737373" strokeWidth="1" />
          <text x="24" y="17" fontSize="9.5" className="vo-svg-ink" fontWeight="600">文件</text>
          <rect x="13" y="32" width="136" height="5.5" rx="2.5" className="vo-svg-line" />
          <rect x="13" y="45" width="108" height="9" rx="3" fill="#f59e0b" fillOpacity="0.32" stroke="#f59e0b" strokeWidth="0.9" className="vo-free-clip-box" />
          <rect x="13" y="62" width="160" height="5.5" rx="2.5" className="vo-svg-line" />
          <rect x="13" y="75" width="122" height="5.5" rx="2.5" className="vo-svg-line" />
        </g>
      </g>

      {/* 伴读选区注入连线 */}
      <path d="M 340 206 C 316 168, 286 134, 236 112" fill="none" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" className="vo-free-clip-path" />
      <circle r="3.8" fill="#f59e0b" className="vo-free-clip-pulse" />

      {/* 底部统一发送栏：仅在多 AI 同时对比（AI≥2）时出现 */}
      <g className="vo-free-unified-wrap">
        <g transform="translate(120, 240)">
          <rect x="0" y="0" width="280" height="22" rx="11" className="vo-svg-card-bg vo-free-unified-rect" />
          <text x="14" y="14" fontSize="9" className="vo-svg-muted">同时发送至多个 AI…</text>
          <circle cx="265" cy="11" r="7" fill="#3b82f6" />
          <path d="M 262.8 11.5 L 265 8.8 L 267.2 11.5 M 265 8.8 L 265 13.8" fill="none" stroke="#ffffff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </g>
        <path d="M 232 240 C 204 216, 166 196, 142 174" fill="none" stroke="#3b82f6" strokeWidth="1.8" strokeLinecap="round" className="vo-free-beam" />
        <path d="M 288 240 C 318 216, 354 196, 378 174" fill="none" stroke="#6366f1" strokeWidth="1.8" strokeLinecap="round" className="vo-free-beam" />
      </g>
    </svg>
  )
}

function WorkbenchIllustration(): JSX.Element {
  return (
    <svg viewBox="0 0 520 280" className="w-full h-auto block select-none" aria-label="文档工作台动画">
      {/* 左栏：文件树 */}
      <g transform="translate(26, 22)">
        <rect x="0" y="0" width="84" height="236" rx="8" className="vo-svg-card-bg" strokeWidth="1.1" />
        <text x="10" y="18" fontSize="8.5" className="vo-svg-muted" fontWeight="600">目录</text>
        <rect x="6" y="28" width="72" height="19" rx="4" fill="#3b82f6" fillOpacity="0.15" className="vo-wb-active-item" />
        <rect x="12" y="34.5" width="48" height="5.5" rx="2.5" fill="#2563eb" />
        <rect x="12" y="57" width="54" height="5.5" rx="2.5" className="vo-svg-line" />
        <rect x="18" y="70" width="44" height="5.5" rx="2.5" className="vo-svg-line" />
        <rect x="18" y="83" width="50" height="5.5" rx="2.5" className="vo-svg-line" />
        <rect x="12" y="99" width="42" height="5.5" rx="2.5" className="vo-svg-line" />
        <rect x="12" y="114" width="56" height="5.5" rx="2.5" className="vo-svg-line" />
        <rect x="8" y="206" width="68" height="20" rx="5" fill="#a3a3a3" fillOpacity="0.12" />
        <circle cx="18" cy="216" r="3" fill="#10b981" />
        <text x="25" y="219" fontSize="8" className="vo-svg-muted">Git</text>
      </g>

      {/* 中栏：核心主文档 */}
      <g transform="translate(118, 22)">
        <rect x="0" y="0" width="242" height="236" rx="8" className="vo-svg-doc-bg" strokeWidth="1.4" />
        <rect x="10" y="45" width="2.5" height="26" rx="1" fill="#10b981" fillOpacity="0.7" />
        <rect x="10" y="78" width="2.5" height="22" rx="1" fill="#3b82f6" fillOpacity="0.7" />

        <g className="vo-wb-doc-body">
          <text x="20" y="26" fontSize="11.5" className="vo-svg-ink" fontWeight="700">核心文档</text>
          <rect x="20" y="35" width="202" height="1" fill="#e5e5e5" />

          <rect x="20" y="46" width="186" height="6" rx="3" className="vo-svg-line" />
          <rect x="20" y="58" width="166" height="6" rx="3" className="vo-svg-line" />

          <rect x="20" y="71" width="154" height="11" rx="3" fill="#f59e0b" fillOpacity="0.28" stroke="#f59e0b" strokeWidth="0.9" className="vo-wb-sel-bar" />
          <rect x="24" y="74.5" width="120" height="4" rx="2" fill="#d97706" fillOpacity="0.75" className="vo-wb-sel-bar" />

          <rect x="20" y="90" width="192" height="6" rx="3" className="vo-svg-line" />
          <rect x="20" y="102" width="144" height="6" rx="3" className="vo-svg-line" />

          <g className="vo-wb-diff-card">
            <rect x="20" y="120" width="202" height="94" rx="6" fill="#ecfdf5" stroke="#34d399" strokeWidth="1.1" />
            <rect x="28" y="132" width="142" height="6" rx="3" fill="#10b981" fillOpacity="0.75" />
            <rect x="28" y="145" width="170" height="6" rx="3" fill="#10b981" fillOpacity="0.50" />
            <rect x="28" y="158" width="126" height="6" rx="3" fill="#10b981" fillOpacity="0.38" />
            <g className="vo-wb-accept-pill">
              <rect x="156" y="182" width="58" height="18" rx="9" fill="#10b981" />
              <text x="185" y="194" textAnchor="middle" fontSize="8.5" fill="#ffffff" fontWeight="600">✓ 采纳</text>
            </g>
          </g>
        </g>
      </g>

      {/* 右栏：AI 侧栏 */}
      <g transform="translate(368, 22)">
        <rect x="0" y="0" width="126" height="236" rx="8" className="vo-svg-ai-bg" strokeWidth="1.2" />
        <circle cx="13" cy="14" r="4.5" fill="#3b82f6" />
        <text x="22" y="17" fontSize="9" fill="#1d4ed8" fontWeight="600">AI 侧栏</text>

        <g className="vo-wb-ai-card">
          <rect x="10" y="30" width="106" height="32" rx="5" fill="#fffbeb" stroke="#fcd34d" strokeWidth="0.9" />
          <text x="16" y="42" fontSize="8" fill="#b45309" fontWeight="600">划词引用</text>
          <rect x="16" y="49" width="76" height="4.5" rx="2" fill="#f59e0b" fillOpacity="0.55" />

          <rect x="10" y="70" width="106" height="118" rx="6" className="vo-svg-card-bg" strokeWidth="1" />
          <rect x="17" y="83" width="84" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.72" />
          <rect x="17" y="95" width="92" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.48" />
          <rect x="17" y="107" width="72" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.48" />
          <rect x="17" y="119" width="86" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.34" />
          <rect x="17" y="160" width="54" height="16" rx="8" fill="#3b82f6" fillOpacity="0.14" />
          <text x="44" y="171" textAnchor="middle" fontSize="8" fill="#2563eb" fontWeight="600">插入 ←</text>
        </g>

        <rect x="10" y="202" width="106" height="22" rx="11" className="vo-svg-card-bg" strokeWidth="1" />
        <text x="19" y="216" fontSize="8" className="vo-svg-muted">提问…</text>
      </g>

      {/* 划词直问飞线 */}
      <path d="M 284 98 C 318 76, 342 66, 376 68" fill="none" stroke="#f59e0b" strokeWidth="2" strokeLinecap="round" className="vo-wb-ask-line" />
      <circle r="3.8" fill="#f59e0b" className="vo-wb-ask-pulse" />
    </svg>
  )
}

function QuickWindowIllustration(): JSX.Element {
  return (
    <svg viewBox="0 0 520 280" className="w-full h-auto block select-none" aria-label="快捷窗口快捷键唤出动画">
      <defs>
        <linearGradient id="voQkDesktopLight" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#e0edff" />
          <stop offset="55%" stopColor="#eef4ff" />
          <stop offset="100%" stopColor="#e6faf8" />
        </linearGradient>
        <linearGradient id="voQkDesktopDark" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#171717" />
          <stop offset="55%" stopColor="#172338" />
          <stop offset="100%" stopColor="#0d2129" />
        </linearGradient>
        <clipPath id="voQkDesktopClip">
          <rect x="24" y="38" width="472" height="226" rx="12" />
        </clipPath>
      </defs>

      {/* 电脑桌面屏幕壳（顶部留出弹窗关闭按钮安全区） */}
      <rect x="24" y="38" width="472" height="226" rx="12" className="vo-svg-desktop-bg" strokeWidth="1.2" />

      <g clipPath="url(#voQkDesktopClip)">
        {/* 桌面顶部状态栏 */}
        <rect x="24" y="38" width="472" height="17" className="vo-svg-desktop-bar" />
        <circle cx="38" cy="46.5" r="2.5" fill="#3b82f6" />
        <text x="46" y="49.2" fontSize="7.5" className="vo-svg-muted" fontWeight="600">我的电脑桌面</text>
        <text x="480" y="49.2" textAnchor="end" fontSize="7.5" className="vo-svg-muted" fontFamily="monospace">21:00</text>

        {/* 桌面左侧应用图标 */}
        <g transform="translate(36, 66)">
          <rect x="0" y="0" width="22" height="22" rx="5.5" fill="#3b82f6" fillOpacity="0.18" stroke="#3b82f6" strokeOpacity="0.35" strokeWidth="0.9" />
          <rect x="5" y="6" width="12" height="9" rx="1.8" fill="#3b82f6" fillOpacity="0.7" />
          <rect x="2" y="26" width="18" height="3.2" rx="1.5" className="vo-svg-muted" fillOpacity="0.55" />

          <rect x="0" y="36" width="22" height="22" rx="5.5" fill="#f59e0b" fillOpacity="0.18" stroke="#f59e0b" strokeOpacity="0.35" strokeWidth="0.9" />
          <rect x="6" y="41" width="10" height="12" rx="1.5" fill="#f59e0b" fillOpacity="0.7" />
          <rect x="2" y="62" width="18" height="3.2" rx="1.5" className="vo-svg-muted" fillOpacity="0.55" />
        </g>

        {/* 桌面左侧应用窗口：浏览器（划词选中） */}
        <g transform="translate(70, 64)">
          <rect x="0" y="0" width="176" height="130" rx="8" className="vo-svg-doc-bg" strokeWidth="1.1" />
          <circle cx="12" cy="12" r="2.5" fill="#d4d4d4" />
          <circle cx="21" cy="12" r="2.5" fill="#d4d4d4" />
          <circle cx="30" cy="12" r="2.5" fill="#d4d4d4" />
          <text x="40" y="14.5" fontSize="8" className="vo-svg-muted" fontWeight="600">浏览器</text>
          <rect x="0" y="23" width="176" height="1" className="vo-svg-divider-fill" />

          <rect x="12" y="36" width="52" height="5" rx="2.5" className="vo-svg-line" />
          <rect x="12" y="51" width="56" height="12" rx="3" fill="#f59e0b" fillOpacity="0.28" stroke="#f59e0b" strokeWidth="0.9" className="vo-qk-sel-bar" />
          <rect x="16" y="55" width="44" height="4" rx="2" fill="#d97706" fillOpacity="0.78" className="vo-qk-sel-bar" />
          <rect x="12" y="72" width="58" height="5" rx="2.5" className="vo-svg-line" />
          <rect x="12" y="85" width="46" height="5" rx="2.5" className="vo-svg-line" />
          <rect x="12" y="98" width="52" height="5" rx="2.5" className="vo-svg-line" />
        </g>

        {/* 桌面右侧应用窗口：办公文档（结果回填） */}
        <g transform="translate(270, 70)">
          <rect x="0" y="0" width="210" height="128" rx="8" className="vo-svg-doc-bg" strokeWidth="1.1" />
          <circle cx="12" cy="12" r="2.5" fill="#d4d4d4" />
          <circle cx="21" cy="12" r="2.5" fill="#d4d4d4" />
          <circle cx="30" cy="12" r="2.5" fill="#d4d4d4" />
          <text x="150" y="14.5" fontSize="8" className="vo-svg-muted" fontWeight="600">办公文档</text>
          <rect x="0" y="23" width="210" height="1" className="vo-svg-divider-fill" />

          <rect x="120" y="36" width="76" height="5" rx="2.5" className="vo-svg-line" />
          <rect x="120" y="49" width="64" height="5" rx="2.5" className="vo-svg-line" />
          <rect x="120" y="62" width="72" height="5" rx="2.5" className="vo-svg-line" />

          <g transform="translate(120, 75)">
            <g className="vo-qk-paste-bar">
              <rect x="0" y="0" width="78" height="23" rx="4.5" fill="#10b981" fillOpacity="0.16" stroke="#10b981" strokeWidth="0.9" />
              <rect x="6" y="5.5" width="50" height="4.5" rx="2" fill="#10b981" fillOpacity="0.78" />
              <rect x="6" y="13.5" width="62" height="4.5" rx="2" fill="#10b981" fillOpacity="0.52" />
            </g>
          </g>

          <rect x="120" y="108" width="66" height="5" rx="2.5" className="vo-svg-line" />
        </g>

        {/* 桌面底部 Dock / 任务栏 */}
        <g transform="translate(172, 236)">
          <rect x="0" y="0" width="176" height="22" rx="11" className="vo-svg-card-bg" strokeWidth="1" />
          <rect x="16" y="4.5" width="13" height="13" rx="3.5" fill="#a3a3a3" fillOpacity="0.28" />
          <rect x="44" y="4.5" width="13" height="13" rx="3.5" fill="#a3a3a3" fillOpacity="0.28" />
          <rect x="72" y="4.5" width="13" height="13" rx="3.5" fill="#3b82f6" />
          <circle cx="78.5" cy="19.5" r="1.2" fill="#3b82f6" />
          <rect x="100" y="4.5" width="13" height="13" rx="3.5" fill="#a3a3a3" fillOpacity="0.28" />
          <rect x="128" y="4.5" width="13" height="13" rx="3.5" fill="#a3a3a3" fillOpacity="0.28" />
          <rect x="150" y="6" width="12" height="10" rx="2.5" fill="#10b981" fillOpacity="0.28" />
        </g>
      </g>

      {/* 角落录屏按键记录提示（柔和半透明风格，显示后自动消失） */}
      <g transform="translate(34, 184)">
        <g className="vo-qk-hud-pop">
          <rect x="0" y="0" width="154" height="46" rx="8" className="vo-svg-card-bg vo-qk-hud-rect" fillOpacity="0.94" strokeWidth="1" />

          {/* Windows */}
          <rect x="8" y="7" width="24" height="14" rx="3.5" fill="#3b82f6" fillOpacity="0.12" />
          <text x="20" y="16.5" textAnchor="middle" fontSize="7" className="vo-svg-blue-ink" fontWeight="600">Win</text>
          <rect x="37" y="7" width="23" height="14" rx="3.5" className="vo-svg-keycap" strokeWidth="0.8" />
          <text x="48.5" y="16.5" textAnchor="middle" fontSize="6.8" className="vo-svg-ink" fontFamily="monospace" fontWeight="600">Ctrl</text>
          <text x="64" y="16.5" textAnchor="middle" fontSize="7" className="vo-svg-muted">+</text>
          <rect x="68" y="7" width="27" height="14" rx="3.5" className="vo-svg-keycap" strokeWidth="0.8" />
          <text x="81.5" y="16.5" textAnchor="middle" fontSize="6.6" className="vo-svg-ink" fontFamily="monospace" fontWeight="600">Shift</text>
          <text x="99" y="16.5" textAnchor="middle" fontSize="7" className="vo-svg-muted">+</text>
          <rect x="103" y="7" width="42" height="14" rx="3.5" className="vo-svg-keycap" strokeWidth="0.8" />
          <text x="124" y="16.5" textAnchor="middle" fontSize="6.6" className="vo-svg-ink" fontFamily="monospace" fontWeight="600">Space</text>

          {/* macOS */}
          <rect x="8" y="25" width="24" height="14" rx="3.5" fill="#737373" fillOpacity="0.14" />
          <text x="20" y="34.5" textAnchor="middle" fontSize="7" className="vo-svg-ink" fontWeight="600">Mac</text>
          <rect x="37" y="25" width="23" height="14" rx="3.5" className="vo-svg-keycap" strokeWidth="0.8" />
          <text x="48.5" y="35" textAnchor="middle" fontSize="8" className="vo-svg-ink" fontWeight="600">⌘</text>
          <text x="64" y="34.5" textAnchor="middle" fontSize="7" className="vo-svg-muted">+</text>
          <rect x="68" y="25" width="27" height="14" rx="3.5" className="vo-svg-keycap" strokeWidth="0.8" />
          <text x="81.5" y="34.5" textAnchor="middle" fontSize="6.6" className="vo-svg-ink" fontFamily="monospace" fontWeight="600">Shift</text>
          <text x="99" y="34.5" textAnchor="middle" fontSize="7" className="vo-svg-muted">+</text>
          <rect x="103" y="25" width="42" height="14" rx="3.5" className="vo-svg-keycap" strokeWidth="0.8" />
          <text x="124" y="34.5" textAnchor="middle" fontSize="6.6" className="vo-svg-ink" fontFamily="monospace" fontWeight="600">Space</text>
        </g>
      </g>

      {/* 居中唤出的快捷窗口（外层定位、内层动效分离） */}
      <g transform="translate(144, 58)">
        <g className="vo-qk-win-pop">
          <rect x="0" y="0" width="232" height="170" rx="10" className="vo-svg-card-bg" strokeWidth="1.4" />
          <rect x="0" y="27.5" width="232" height="1" className="vo-svg-divider-fill" />

          {/* 顶栏：模型切换 + 置顶 / 主界面 / 侧栏 */}
          <g transform="translate(10, 6)">
            <rect x="0" y="0" width="64" height="16" rx="8" className="vo-svg-ai-bg" strokeWidth="0.9" />
            <circle cx="9" cy="8" r="3" fill="#3b82f6" />
            <text x="16" y="10.8" fontSize="8" className="vo-svg-blue-ink" fontWeight="600">Gemini ▾</text>
          </g>

          <g transform="translate(140, 6)">
            <rect x="0" y="0" width="18" height="16" rx="5" fill="#a3a3a3" fillOpacity="0.14" />
            <path d="M 9 3.8 L 11.4 6.2 L 10.2 7.4 L 11 9.5 L 7 9.5 L 7.8 7.4 L 6.6 6.2 Z M 9 9.5 L 9 12.6" fill="none" stroke="#737373" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />

            <rect x="22" y="0" width="34" height="16" rx="5" fill="#a3a3a3" fillOpacity="0.14" />
            <text x="39" y="10.8" textAnchor="middle" fontSize="7.2" className="vo-svg-muted" fontWeight="600">主界面</text>

            <rect x="60" y="0" width="22" height="16" rx="5" fill="#a3a3a3" fillOpacity="0.14" />
            <g fill="none" stroke="#737373" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round">
              <rect x="66.5" y="4" width="9" height="8" rx="1.5" />
              <line x1="72" y1="4" x2="72" y2="12" />
            </g>
          </g>

          {/* 划词带入提问气泡（外层定位、内层动效） */}
          <g transform="translate(12, 36)">
            <g className="vo-qk-msg-in">
              <rect x="0" y="0" width="208" height="22" rx="6" fill="#f59e0b" fillOpacity="0.14" stroke="#f59e0b" strokeOpacity="0.45" strokeWidth="0.9" />
              <rect x="7" y="4.5" width="26" height="13" rx="3.5" fill="#f59e0b" fillOpacity="0.22" />
              <text x="20" y="13.5" textAnchor="middle" fontSize="7.5" className="vo-svg-amber-ink" fontWeight="600">划词</text>
              <rect x="39" y="8.5" width="118" height="5" rx="2.5" fill="#d97706" fillOpacity="0.55" />
            </g>
          </g>

          {/* AI 回答区（外层定位、内层动效） */}
          <g transform="translate(12, 65)">
            <g className="vo-qk-reply-in">
              <rect x="0" y="0" width="208" height="63" rx="7" className="vo-svg-ai-bg" strokeWidth="1" />
              <circle cx="12" cy="13" r="3.2" fill="#3b82f6" />
              <text x="20" y="15.8" fontSize="8" className="vo-svg-blue-ink" fontWeight="600">快捷窗口</text>
              <rect x="11" y="25" width="166" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.72" />
              <rect x="11" y="37" width="136" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.48" />
              <rect x="11" y="49" width="108" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.34" />
            </g>
          </g>

          {/* 底部输入框 */}
          <g transform="translate(12, 136)">
            <rect x="0" y="0" width="208" height="26" rx="8" className="vo-svg-doc-bg" strokeWidth="1" />
            <text x="11" y="16" fontSize="8" className="vo-svg-muted">随时输入提问…</text>
            <circle cx="193" cy="13" r="7" fill="#3b82f6" />
            <path d="M 190.8 13.5 L 193 10.8 L 195.2 13.5 M 193 10.8 L 193 15.8" fill="none" stroke="#ffffff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </g>
      </g>

      {/* 跨应用互动连线：左划词带入 → 居中快捷窗 → 右回填原应用 */}
      <path d="M 134 122 C 142 122, 146 105, 162 105" fill="none" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" className="vo-qk-beam-in-line" />
      <circle r="3.6" fill="#f59e0b" className="vo-qk-beam-in-dot" />

      <path d="M 358 154 C 372 154, 378 154, 392 154" fill="none" stroke="#10b981" strokeWidth="1.8" strokeLinecap="round" className="vo-qk-beam-out-line" />
      <circle r="3.6" fill="#10b981" className="vo-qk-beam-out-dot" />
    </svg>
  )
}

function CliSkillIllustration(): JSX.Element {
  return (
    <svg viewBox="0 0 520 228" className="w-full h-auto block select-none" aria-label="multideck CLI Skill 动画">
      {/* 左：外部 Coding Agent */}
      <g transform="translate(26, 34)">
        <rect x="0" y="0" width="180" height="158" rx="10" fill="#171717" stroke="#404040" strokeWidth="1.3" />
        <circle cx="14" cy="14" r="3.5" fill="#ef4444" fillOpacity="0.85" />
        <circle cx="25" cy="14" r="3.5" fill="#f59e0b" fillOpacity="0.85" />
        <circle cx="36" cy="14" r="3.5" fill="#10b981" fillOpacity="0.85" />
        <text x="48" y="17" fontSize="8.5" fill="#a3a3a3" fontWeight="600">外部 AI Agent</text>

        <rect x="12" y="30" width="156" height="22" rx="6" fill="#262626" stroke="#404040" strokeWidth="1" />
        <text x="20" y="44" fontSize="8.5" fill="#38bdf8" fontFamily="monospace">SKILL: multideck-cli</text>

        <text x="14" y="74" fontSize="8.2" fill="#a3a3a3" fontFamily="monospace">$ multideck task submit</text>
        <text x="18" y="88" fontSize="8.2" fill="#e5e5e5" fontFamily="monospace">  --research / --gen-image</text>
        <text x="14" y="110" fontSize="8.2" fill="#a3a3a3" fontFamily="monospace">$ multideck task status</text>
        <rect x="136" y="102" width="5" height="10" fill="#38bdf8" className="vo-cli-cursor" />

        <rect x="12" y="125" width="156" height="21" rx="5" fill="#10b981" fillOpacity="0.14" />
        <text x="20" y="139" fontSize="8.5" fill="#34d399" fontFamily="monospace">← 网页 AI 搜索 / 生图结果</text>
      </g>

      {/* 中：双向通信脉冲 */}
      <path d="M 206 102 L 314 102" fill="none" stroke="#3b82f6" strokeWidth="1.5" strokeDasharray="4 4" strokeOpacity="0.55" />
      <path d="M 314 126 L 206 126" fill="none" stroke="#10b981" strokeWidth="1.5" strokeDasharray="4 4" strokeOpacity="0.55" />
      <circle r="4" fill="#3b82f6" className="vo-cli-dot-out" />
      <circle r="4" fill="#10b981" className="vo-cli-dot-back" />

      <g transform="translate(222, 102)">
        <rect x="0" y="-10" width="76" height="20" rx="10" className="vo-svg-card-bg" strokeWidth="1.1" />
        <text x="38" y="3" textAnchor="middle" fontSize="8.5" fill="#2563eb" fontFamily="monospace" fontWeight="700">multideck</text>
      </g>

      {/* 右：MultiDeck 桌面端 */}
      <g transform="translate(314, 34)">
        <rect x="0" y="0" width="180" height="158" rx="10" className="vo-svg-card-bg vo-cli-desk-frame" strokeWidth="1.4" />
        <text x="13" y="18" fontSize="9" className="vo-svg-ink" fontWeight="600">MultiDeck</text>

        <rect x="12" y="28" width="74" height="86" rx="7" className="vo-svg-ai-bg" strokeWidth="1.1" />
        <text x="19" y="42" fontSize="8" fill="#1d4ed8" fontWeight="600">Gemini</text>
        <rect x="19" y="52" width="58" height="4.5" rx="2" fill="#3b82f6" fillOpacity="0.7" />
        <rect x="19" y="62" width="46" height="4.5" rx="2" fill="#3b82f6" fillOpacity="0.45" />
        <rect x="19" y="72" width="52" height="4.5" rx="2" fill="#3b82f6" fillOpacity="0.45" />

        <rect x="94" y="28" width="74" height="86" rx="7" className="vo-svg-ai-bg" strokeWidth="1.1" />
        <text x="101" y="42" fontSize="8" fill="#4338ca" fontWeight="600">Claude</text>
        <rect x="101" y="52" width="58" height="4.5" rx="2" fill="#6366f1" fillOpacity="0.7" />
        <rect x="101" y="62" width="50" height="4.5" rx="2" fill="#6366f1" fillOpacity="0.45" />
        <rect x="101" y="72" width="42" height="4.5" rx="2" fill="#6366f1" fillOpacity="0.45" />

        <rect x="12" y="124" width="156" height="22" rx="6" className="vo-svg-doc-bg" strokeWidth="1" />
        <circle cx="23" cy="135" r="3" fill="#10b981" />
        <text x="31" y="138" fontSize="8" className="vo-svg-muted">Daemon 运行中</text>
      </g>
    </svg>
  )
}

function FeedbackOnboardingIllustration(): JSX.Element {
  return (
    <svg viewBox="0 0 520 280" className="w-full h-auto block select-none" aria-label="问题反馈入口引导动画">
      <defs>
        <clipPath id="voFbWinClip">
          <rect x="34" y="34" width="452" height="224" rx="11" />
        </clipPath>
      </defs>

      {/* 应用设置窗口壳（顶部留出弹窗关闭按钮安全区） */}
      <rect x="34" y="34" width="452" height="224" rx="11" className="vo-svg-card-bg" strokeWidth="1.2" />

      <g clipPath="url(#voFbWinClip)">
        {/* 顶栏：模式胶囊 + 「设置」按钮 */}
        <rect x="34" y="34" width="452" height="24" className="vo-svg-desktop-bar" />
        <rect x="34" y="57" width="452" height="1" className="vo-svg-divider-fill" />
        <rect x="44" y="40" width="64" height="12" rx="6" fill="#a3a3a3" fillOpacity="0.14" />
        <rect x="47" y="42.5" width="22" height="7" rx="3.5" className="vo-svg-card-bg" strokeWidth="0.6" />
        <rect x="73" y="44" width="26" height="4" rx="2" className="vo-svg-line" />

        {/* 高亮的「设置」按钮 */}
        <rect x="116" y="39" width="52" height="14" rx="5" fill="#3b82f6" strokeWidth="1.2" className="vo-fb-gear-pill" />
        <circle cx="126" cy="46" r="3" fill="none" stroke="#3b82f6" strokeWidth="1.2" />
        <text x="134" y="48.8" fontSize="7.5" className="vo-svg-blue-ink" fontWeight="600">设置</text>

        {/* 左侧设置导航栏 */}
        <line x1="176" y1="58" x2="176" y2="258" className="vo-svg-divider-stroke" strokeWidth="1" />
        <text x="48" y="76" fontSize="9.5" className="vo-svg-ink" fontWeight="700">设置</text>

        {/* 常规导航项占位 */}
        <rect x="46" y="88" width="116" height="16" rx="4.5" fill="#a3a3a3" fillOpacity="0.08" />
        <rect x="54" y="93.5" width="48" height="4.5" rx="2" className="vo-svg-line" />
        <rect x="46" y="109" width="116" height="16" rx="4.5" fill="#a3a3a3" fillOpacity="0.08" />
        <rect x="54" y="114.5" width="58" height="4.5" rx="2" className="vo-svg-line" />
        <rect x="46" y="130" width="116" height="16" rx="4.5" fill="#a3a3a3" fillOpacity="0.08" />
        <rect x="54" y="135.5" width="42" height="4.5" rx="2" className="vo-svg-line" />
        <rect x="46" y="151" width="116" height="16" rx="4.5" fill="#a3a3a3" fillOpacity="0.08" />
        <rect x="54" y="156.5" width="52" height="4.5" rx="2" className="vo-svg-line" />

        {/* 导航项：关于（高亮脉冲） */}
        <rect x="46" y="172" width="116" height="19" rx="5" fill="#3b82f6" stroke="#3b82f6" strokeWidth="1" className="vo-fb-about-nav" />
        <circle cx="56" cy="181.5" r="3.2" fill="none" stroke="#3b82f6" strokeWidth="1.1" />
        <text x="64" y="184.5" fontSize="8" className="vo-svg-blue-ink" fontWeight="600">关于</text>

        {/* 左侧底部同行：MultiDeck + 问题反馈 ↗ */}
        <g transform="translate(46, 224)">
          <rect x="0" y="3" width="13" height="13" rx="3.5" fill="#3b82f6" fillOpacity="0.16" stroke="#3b82f6" strokeOpacity="0.35" strokeWidth="0.8" />
          <path d="M 3.5 11.5 L 5.5 7.5 L 7.5 10 L 9.5 6.5" fill="none" stroke="#3b82f6" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
          <text x="17" y="12.5" fontSize="8" className="vo-svg-ink" fontWeight="600">MultiDeck</text>

          {/* 问题反馈入口按钮 + 高亮框 */}
          <rect x="68" y="0" width="54" height="19" rx="5" fill="#3b82f6" strokeWidth="1.2" className="vo-fb-footer-pill" />
          <text x="73" y="12.5" fontSize="8" className="vo-svg-blue-ink" fontWeight="600">问题反馈</text>
          <path d="M 111 11 L 115.5 6.5 M 112.2 6.5 L 115.5 6.5 L 115.5 9.8" fill="none" stroke="#3b82f6" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        </g>

        {/* 引导飞线：设置按钮 -> 左下角「问题反馈」 */}
        <path d="M 142 54 C 142 98, 128 168, 126 226" fill="none" stroke="#3b82f6" strokeWidth="1.6" strokeDasharray="4 4" className="vo-fb-beam-line" />
        <circle r="3.6" fill="#3b82f6" className="vo-fb-beam-pulse" />

        {/* 右侧「关于」内容区 */}
        <g transform="translate(192, 68)">
          {/* 关于与更新卡片 */}
          <text x="2" y="8" fontSize="8.5" className="vo-svg-ink" fontWeight="700">关于与更新</text>
          <rect x="0" y="14" width="276" height="34" rx="7" className="vo-svg-doc-bg" strokeWidth="1" />
          <rect x="10" y="23" width="68" height="5" rx="2.5" className="vo-svg-line" />
          <rect x="10" y="34" width="102" height="4.5" rx="2" className="vo-svg-line" opacity="0.65" />
          <rect x="218" y="23" width="48" height="16" rx="5" fill="#a3a3a3" fillOpacity="0.16" />
          <text x="242" y="33.5" textAnchor="middle" fontSize="7.2" className="vo-svg-muted" fontWeight="600">检查更新</text>

          {/* 问题反馈（内嵌问卷卡） */}
          <text x="2" y="64" fontSize="8.5" className="vo-svg-ink" fontWeight="700">问题反馈</text>
          <rect x="0" y="70" width="276" height="106" rx="8" className="vo-svg-doc-bg vo-fb-form-card" strokeWidth="1.2" />

          {/* 卡片顶栏：标题 + 在浏览器中打开 */}
          <circle cx="14" cy="84" r="4" fill="#3b82f6" fillOpacity="0.2" stroke="#3b82f6" strokeWidth="1" />
          <text x="24" y="86.8" fontSize="8" className="vo-svg-ink" fontWeight="600">反馈建议与问题提交</text>
          <rect x="206" y="76" width="60" height="15" rx="4.5" fill="#3b82f6" fillOpacity="0.1" stroke="#3b82f6" strokeOpacity="0.35" strokeWidth="0.8" />
          <text x="236" y="86" textAnchor="middle" fontSize="7" className="vo-svg-blue-ink" fontWeight="600">浏览器打开 ↗</text>

          {/* 内嵌飞书问卷表单区 */}
          <rect x="10" y="97" width="256" height="70" rx="6" className="vo-svg-ai-bg" strokeWidth="0.9" />
          <text x="20" y="111" fontSize="7.5" className="vo-svg-blue-ink" fontWeight="600">飞书问卷 · 快速填写</text>

          <rect x="20" y="120" width="142" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.65" className="vo-fb-form-line" />
          <rect x="20" y="132" width="176" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.45" className="vo-fb-form-line" />
          <rect x="20" y="144" width="118" height="5.5" rx="2.5" fill="#3b82f6" fillOpacity="0.32" className="vo-fb-form-line" />

          <g className="vo-fb-submit-pill">
            <rect x="196" y="140" width="58" height="18" rx="9" fill="#10b981" />
            <text x="225" y="151.8" textAnchor="middle" fontSize="7.8" fill="#ffffff" fontWeight="600">✓ 已提交</text>
          </g>
        </g>

        {/* 左下角气泡提示（置于顶层，不被右侧面板遮挡） */}
        <g transform="translate(178, 222)">
          <g className="vo-fb-tip-badge">
            <rect x="0" y="0" width="112" height="22" rx="6" fill="#2563eb" />
            <path d="M -5 11 L 0 7.5 L 0 14.5 Z" fill="#2563eb" />
            <text x="56" y="14" textAnchor="middle" fontSize="8" fill="#ffffff" fontWeight="600">点击直达飞书问卷 ↗</text>
          </g>
        </g>
      </g>
    </svg>
  )
}

/**
 * 新版本功能引导弹窗：在安装或更新版本后首次打开首页时居中展示；
 * 含自由组合模式、文档工作台、快捷窗口、multideck CLI Skill 与问题反馈五页引导。
 * 用户关闭后记录版本号与安装标记，后续重启不再弹出，直至下次安装或更新。
 */
export default function VersionOnboardingModal(): JSX.Element | null {
  const [status, setStatus] = useState<CliIntegrationStatus | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [step, setStep] = useState(0)
  const [copied, setCopied] = useState(false)
  const [addingPath, setAddingPath] = useState(false)
  const [pathError, setPathError] = useState<string | null>(null)

  const currentPage = useAppStore((s) => s.currentPage)
  const updateModalOpen = useUpdateModalOpen()
  const updateState = useUpdateState()
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    void window.api.cliGetStatus().then((res) => {
      if (res.success && res.data) {
        setStatus(res.data)
      }
    })
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const shouldRender =
    currentPage === 'main' &&
    status !== null &&
    status.isPackaged &&
    !status.hintDismissed &&
    !dismissed &&
    !updateModalOpen &&
    updateState.phase !== 'preparingQuit' &&
    updateState.phase !== 'installing'

  const dismiss = useCallback((): void => {
    setDismissed(true)
    void window.api.cliDismissHint()
  }, [])

  useEffect(() => {
    if (!shouldRender) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowRight') {
        setStep((prev) => Math.min(TOTAL_STEPS - 1, prev + 1))
      } else if (event.key === 'ArrowLeft') {
        setStep((prev) => Math.max(0, prev - 1))
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [shouldRender])

  const handleCopyInstallCmd = async (): Promise<void> => {
    if (!status?.skillDir) return
    const text = buildSkillInstallCommand(status.skillDir)
    let ok = false
    if (window.api.writeClipboardText) {
      const res = await window.api.writeClipboardText(text)
      ok = res.success
    }
    if (!ok && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      ok = true
    }
    if (!ok) return
    setCopied(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 2000)
  }

  const handleOpenSkillDir = (): void => {
    if (!status?.skillDir) return
    void window.api.cliOpenLocation('skill')
  }

  const handleAddToPath = async (): Promise<void> => {
    setAddingPath(true)
    setPathError(null)
    try {
      const res = await window.api.cliAddToPath()
      if (!res.success) {
        setPathError(res.error || '加入 PATH 失败')
      }
      const next = await window.api.cliGetStatus()
      if (next.success && next.data) setStatus(next.data)
    } finally {
      setAddingPath(false)
    }
  }

  if (!shouldRender || !status) return null

  const needsAddToPath = status.supported && !status.onPath

  return (
    <Modal open={shouldRender} onClose={dismiss} size="lg" variant="glass" backdrop="dim">
      <button
        type="button"
        onClick={dismiss}
        aria-label="关闭"
        className="absolute right-3 top-3 z-20 flex h-8 w-8 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
      >
        <AppIcon name="close" size={16} />
      </button>

      {/* 等高叠放容器：前三页 SVG 280px 与第 4 页按钮行等高，锁定四页高度一致 */}
      <div className="grid">
        {/* 第 1 页：自由组合模式 */}
        <div
          aria-hidden={step !== 0}
          className={`col-start-1 row-start-1 flex flex-col transition-opacity duration-200 ${
            step === 0 ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="vo-hero-stage vo-anim-free flex w-full flex-1 items-center">
            <FreeWorkbenchIllustration />
          </div>
          <div className="px-6 pt-5 pb-4">
            <h2 className="text-title font-semibold text-text-primary dark:text-white">
              自由组合：自定义你的工作流
            </h2>
            <p className="mt-1.5 text-body leading-relaxed text-text-secondary dark:text-slate-300">
              按习惯自由拼装 AI、Agent、网页、文件、导图与终端并保存为预设。适合编程联调、边看网页边伴读、多模型评审等场景。
            </p>
          </div>
        </div>

        {/* 第 2 页：文档工作台 */}
        <div
          aria-hidden={step !== 1}
          className={`col-start-1 row-start-1 flex flex-col transition-opacity duration-200 ${
            step === 1 ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="vo-hero-stage vo-anim-wb flex w-full flex-1 items-center">
            <WorkbenchIllustration />
          </div>
          <div className="px-6 pt-5 pb-4">
            <h2 className="text-title font-semibold text-text-primary dark:text-white">
              文档工作台：围绕产物深度创作
            </h2>
            <p className="mt-1.5 text-body leading-relaxed text-text-secondary dark:text-slate-300">
              聚焦工作区内的内容与知识创作，以 Markdown / Office 等交付物为核心，AI 围绕当前文档协助编写、划词直问与 Diff 审阅。
            </p>
          </div>
        </div>

        {/* 第 3 页：快捷窗口 */}
        <div
          aria-hidden={step !== 2}
          className={`col-start-1 row-start-1 flex flex-col transition-opacity duration-200 ${
            step === 2 ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="vo-hero-stage vo-anim-quick flex w-full flex-1 items-center">
            <QuickWindowIllustration />
          </div>
          <div className="px-6 pt-5 pb-4">
            <h2 className="text-title font-semibold text-text-primary dark:text-white">
              快捷窗口：快捷键唤出，跨应用互动
            </h2>
            <p className="mt-1.5 text-body leading-relaxed text-text-secondary dark:text-slate-300">
              在任意应用中按下快捷键即可居中呼出（Windows：Ctrl + Shift + Space / macOS：⌘ + Shift + Space），划词带入提问并将结果回填。
            </p>
          </div>
        </div>

        {/* 第 4 页：multideck CLI Skill */}
        <div
          aria-hidden={step !== 3}
          className={`col-start-1 row-start-1 flex flex-col transition-opacity duration-200 ${
            step === 3 ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="vo-hero-stage vo-anim-cli flex w-full flex-1 items-center">
            <CliSkillIllustration />
          </div>
          <div className="px-6 pt-5 pb-4">
            <h2 className="text-title font-semibold text-text-primary dark:text-white">
              命令行工具 multideck 已就绪
            </h2>
            <p className="mt-1.5 text-body leading-relaxed text-text-secondary dark:text-slate-300">
              让外部 AI Agent 调用网页 AI 的搜索、生图与 Deep Research 等能力：把安装命令交给 Agent 执行，或手动复制 Skill 目录；关闭后可在「设置 → 快捷操作 → 命令行集成」随时复制安装命令。
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                tabIndex={step === 3 ? 0 : -1}
                disabled={!status.skillDir}
                onClick={() => { void handleCopyInstallCmd() }}
                className="h-9 rounded-lg bg-primary-fill px-4 text-body font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {copied ? '已复制' : '复制安装命令'}
              </button>
              <button
                type="button"
                tabIndex={step === 3 ? 0 : -1}
                disabled={!status.skillDir}
                onClick={handleOpenSkillDir}
                className="h-9 rounded-lg border border-gray-200 bg-sidebar px-4 text-body text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
              >
                打开 Skill 目录
              </button>
              {needsAddToPath && (
                <button
                  type="button"
                  tabIndex={step === 3 ? 0 : -1}
                  disabled={addingPath}
                  onClick={() => { void handleAddToPath() }}
                  className="h-9 rounded-lg border border-amber-300 bg-amber-50 px-3.5 text-label font-medium text-amber-700 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25"
                >
                  {addingPath ? '处理中…' : '加入 PATH'}
                </button>
              )}
            </div>
            {pathError && (
              <p className="mt-2 text-caption text-rose-600 dark:text-rose-400">{pathError}</p>
            )}
          </div>
        </div>

        {/* 第 5 页：问题反馈入口引导 */}
        <div
          aria-hidden={step !== 4}
          className={`col-start-1 row-start-1 flex flex-col transition-opacity duration-200 ${
            step === 4 ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="vo-hero-stage vo-anim-feedback flex w-full flex-1 items-center">
            <FeedbackOnboardingIllustration />
          </div>
          <div className="px-6 pt-5 pb-4">
            <h2 className="text-title font-semibold text-text-primary dark:text-white">
              有建议或问题？随时告诉我们
            </h2>
            <p className="mt-1.5 text-body leading-relaxed text-text-secondary dark:text-slate-300">
              使用中遇到异常或有新功能想法，可进入「设置」点击左下角「问题反馈」直达问卷，或在「设置 → 关于」内直接填写提交。
            </p>
          </div>
        </div>
      </div>

      {/* 极简底栏 */}
      <div className="flex items-center justify-between px-6 pb-5 pt-2">
        <div className="flex items-center gap-1.5" role="tablist" aria-label="引导页码">
          {STEP_LABELS.map((label, idx) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={step === idx}
              aria-label={label}
              onClick={() => setStep(idx)}
              className={`h-1.5 rounded-full transition-all duration-200 ${
                step === idx ? 'w-5 bg-primary-fill' : 'w-1.5 bg-slate-300 dark:bg-white/25'
              }`}
            />
          ))}
        </div>

        <div className="flex items-center gap-2">
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((prev) => Math.max(0, prev - 1))}
              className="h-8 rounded-lg px-3 text-label text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            >
              上一步
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (step < TOTAL_STEPS - 1) {
                setStep((prev) => prev + 1)
              } else {
                dismiss()
              }
            }}
            className="h-8 rounded-lg bg-primary-fill px-4 text-label font-medium text-white transition-opacity hover:opacity-90"
          >
            {step === TOTAL_STEPS - 1 ? '完成' : '下一步'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
