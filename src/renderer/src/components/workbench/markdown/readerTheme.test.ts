import { describe, expect, it } from 'vitest'
import { resolveReaderTheme } from '../../../../../shared/utils/readerTheme'

describe('resolveReaderTheme', () => {
  it('follows the resolved app theme only for auto', () => {
    expect(resolveReaderTheme('auto', 'light')).toEqual({ mode: 'light', surface: 'paper' })
    expect(resolveReaderTheme('auto', 'dark')).toEqual({ mode: 'dark', surface: 'dark' })
  })

  it('preserves explicit light surfaces inside a dark app', () => {
    expect(resolveReaderTheme('light', 'dark')).toEqual({ mode: 'light', surface: 'paper' })
    expect(resolveReaderTheme('sepia', 'dark')).toEqual({ mode: 'light', surface: 'sepia' })
    expect(resolveReaderTheme('green', 'dark')).toEqual({ mode: 'light', surface: 'green' })
  })

  it('preserves an explicit dark reader surface inside a light app', () => {
    expect(resolveReaderTheme('dark', 'light')).toEqual({ mode: 'dark', surface: 'dark' })
  })
})
