import { describe, expect, it } from 'vitest'
import { fileReadingGuidancePrompt } from './agentGuidancePrompt'
import { shellEnvironmentPrompt } from './shell'

describe('shellEnvironmentPrompt', () => {
  it('win32 + pwsh.exe: includes PowerShell glob hint without 5.1 && restriction or macOS hint', () => {
    const prompt = shellEnvironmentPrompt(
      'D:\\Repo',
      ['powershell'],
      () => 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'win32'
    )
    expect(prompt).toContain('Command tool: powershell.')
    expect(prompt).toContain('PowerShell does not expand globs for native executables')
    expect(prompt).not.toContain('5.1')
    expect(prompt).not.toContain('&&')
    expect(prompt).not.toContain('BSD userland')
  })

  it('win32 + powershell.exe: includes both PowerShell glob hint and 5.1 &&/|| hint', () => {
    const prompt = shellEnvironmentPrompt(
      'D:\\Repo',
      ['powershell'],
      () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'win32'
    )
    expect(prompt).toContain('PowerShell does not expand globs for native executables')
    expect(prompt).toContain('Windows PowerShell 5.1 does not support && or ||.')
  })

  it('darwin + /bin/bash or empty executable: includes Bash 3.2 and BSD userland hint without PowerShell hint', () => {
    for (const exe of ['/bin/bash', '']) {
      const prompt = shellEnvironmentPrompt('/Users/dev/repo', ['bash'], () => exe, 'darwin')
      expect(prompt).toContain('Command tool: bash.')
      expect(prompt).toContain('Bash 3.2')
      expect(prompt).toContain('BSD userland')
      expect(prompt).not.toContain('PowerShell')
    }
  })

  it('darwin + homebrew bash: includes BSD userland hint without Bash 3.2 restriction', () => {
    const prompt = shellEnvironmentPrompt(
      '/Users/dev/repo',
      ['bash'],
      () => '/opt/homebrew/bin/bash',
      'darwin'
    )
    expect(prompt).toContain('BSD userland')
    expect(prompt).not.toContain('Bash 3.2')
  })

  it('linux + /bin/bash: omits Windows and macOS syntax hints', () => {
    const prompt = shellEnvironmentPrompt('/home/dev/repo', ['bash'], () => '/bin/bash', 'linux')
    expect(prompt).toContain('Command tool: bash.')
    expect(prompt).not.toContain('PowerShell')
    expect(prompt).not.toContain('BSD userland')
  })

  it('no matching shell tool: reports no command tool and emits no syntax hints', () => {
    const prompt = shellEnvironmentPrompt('D:\\Repo', ['read', 'grep'], () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'win32')
    expect(prompt).toContain('No command tool is available in this turn.')
    expect(prompt).not.toContain('PowerShell does not expand globs')
    expect(prompt).not.toContain('5.1')
  })
})

describe('fileReadingGuidancePrompt', () => {
  it('routes search, discovery, and listing to built-in grep/find/ls instead of command tool rg/findstr', () => {
    const prompt = fileReadingGuidancePrompt()
    expect(prompt).toContain('Use grep, find, and ls')
    expect(prompt).not.toContain('command tool (rg')
    expect(prompt).not.toContain('findstr')
  })
})
