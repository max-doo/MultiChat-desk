import { useMemo } from 'react'
import { providerIconSvg } from '../../../assets/providers'

interface ProviderIconProps {
  providerId: string
  name: string
  size?: number
  className?: string
}

/**
 * 供应商品牌图标：内置供应商渲染品牌 SVG（单色随 currentColor 适配深浅主题），
 * 自定义网关等未知供应商退化为首字母圆形标记。
 */
export function ProviderIcon({ providerId, name, size = 18, className = '' }: ProviderIconProps): JSX.Element {
  const svg = useMemo(() => providerIconSvg(providerId), [providerId])
  if (svg) {
    return (
      <span
        aria-hidden
        className={`inline-flex shrink-0 items-center justify-center text-text-primary [&>svg]:h-full [&>svg]:w-full ${className}`}
        style={{ width: size, height: size }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    )
  }
  const letter = (name.trim()[0] ?? providerId[0] ?? '?').toUpperCase()
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-primary-fill/10 font-medium text-primary ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.55)) }}
    >
      {letter}
    </span>
  )
}
