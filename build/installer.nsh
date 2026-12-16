# 环境变量变更广播：SMTO_ABORTIFHUNG(0x0002) 让已挂起的顶层窗口立即跳过 + 1s 超时。
# NSIS 自带的 SendMessage /TIMEOUT= 等价于 SMTO_NORMAL，每个无响应窗口会各吃满超时
#（参考 Scoop #6706：27 个挂起窗口 × 5s 卡死 2 分多钟）。
!macro McBroadcastEnvChange
  System::Call 'user32::SendMessageTimeoutW(p 0xFFFF, i 0x001A, p 0, t "Environment", i 0x0002, i 1000, *p .r0)'
!macroend

!define MC_INSTALLER_PREFS_KEY "Software\MultiDeck\Installer"
!define MC_CLI_ADD_TO_PATH_VALUE "CliAddToPath"

!ifndef BUILD_UNINSTALLER
  # nsDialogs 会连带引入 LogicLib / WinMessages（HWND_BROADCAST / WM_SETTINGCHANGE / BST_CHECKED）
  !include nsDialogs.nsh

  Var CliPathCheckbox
  Var CliAddToPath

  # 品牌更名升级路径归一化：1.3.x 老版本在卸载注册表键里存的 InstallLocation 以 \MultiChat 结尾。
  # electron-builder 的目录记忆直接复读该值，而 assistedInstaller 的 instFilesPre 会对
  # 不含 "MultiDeck" 子串的路径再追加一层 \MultiDeck，形成 MultiChat\MultiDeck 嵌套安装。
  # 这里在 setInstallMode*（页面阶段才读注册表）之前把注册表里的尾巴改掉，
  # 对页面模式与静默模式同样生效。仅处理升级遗留：全新安装无此键不触发。
  !macro MbNormalizeLegacyInstallLocation
    StrCpy $R2 ""
    StrCpy $R6 ""
    ReadRegStr $R2 HKLM "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"
    ${If} $R2 != ""
      StrCpy $R6 "HKLM"
    ${EndIf}
    ${If} $R2 == ""
      ReadRegStr $R2 HKCU "${UNINSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $R2 != ""
        StrCpy $R6 "HKCU"
      ${EndIf}
    ${EndIf}
    ${If} $R2 != ""
      StrLen $R3 $R2
      IntOp $R3 $R3 - 10
      StrCpy $R4 $R2 10 $R3
      ${If} $R4 == "\MultiChat"
        StrLen $R3 $R2
        IntOp $R3 $R3 - 10
        StrCpy $R5 $R2 $R3
        StrCpy $R5 "$R5\MultiDeck"
        ${If} $R6 == "HKLM"
          WriteRegStr HKLM "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$R5"
        ${Else}
          WriteRegStr HKCU "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$R5"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !macroend

  # 品牌更名遗留快捷方式清理：electron-builder 卸载旧版时只按注册表 ShortcutName 删除旧快捷方式，
  # 且该删除随卸载器的 SHELL_CONTEXT 走单一视图——allusers 卸载器只删共享开始菜单，
  # 用户级残留的 MultiChat.lnk 会成为死角。残留的 lnk 内嵌 System.AppUserModel.ID
  # (com.multichat.app) 与新程序一致但指向已删除的 MultiChat.exe，Windows 任务栏按 AUMID
  # 反向匹配到它，导致跳转列表显示旧名 "MultiChat"、任务栏图标因目标缺失而空白。
  # 安装侧按字面路径补删（幂等，文件不存在即无操作），覆盖用户级与共享两级开始菜单及桌面。
  # 放在 customInstall（安装成功路径）而非 customInit：用户在目录页取消安装时，
  # 旧版本仍在使用，其快捷方式不应被预先清理。
  !macro MbRemoveLegacyShortcuts
    SetShellVarContext current
    Delete "$SMPROGRAMS\MultiChat.lnk"
    Delete "$SMPROGRAMS\MultiChat\MultiChat.lnk"
    Delete "$DESKTOP\MultiChat.lnk"
    RMDir "$SMPROGRAMS\MultiChat"
    SetShellVarContext all
    Delete "$SMPROGRAMS\MultiChat.lnk"
    Delete "$SMPROGRAMS\MultiChat\MultiChat.lnk"
    Delete "$DESKTOP\MultiChat.lnk"
    RMDir "$SMPROGRAMS\MultiChat"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${Else}
      SetShellVarContext current
    ${EndIf}
    # 刷新桌面/开始菜单图标缓存视图
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  !macroend

  # 更新流程允许旧进程短暂退出；非更新安装则要求用户先关闭应用。
  !macro customCheckAppRunning
    Push $R8
    Push $R9
    StrCpy $R8 "0"
    mc_app_check_loop:
      nsExec::Exec `%SYSTEMROOT%\System32\cmd.exe /c tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO csv | %SYSTEMROOT%\System32\find.exe "${APP_EXECUTABLE_FILENAME}"`
      Pop $R9
      ${If} $R9 != 0
        Goto mc_app_check_done
      ${EndIf}
      ${If} ${isUpdated}
        IntOp $R8 $R8 + 1
        ${If} $R8 >= 60
          MessageBox MB_OK|MB_ICONEXCLAMATION "检测到 ${PRODUCT_NAME} 仍在运行，更新已停止。请退出后重试。" /SD IDOK
          Quit
        ${EndIf}
        Sleep 500
        Goto mc_app_check_loop
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION "检测到 ${PRODUCT_NAME} 正在运行，请先退出后再安装。" /SD IDOK
      Quit
    mc_app_check_done:
    Pop $R9
    Pop $R8
  !macroend

  # 静默安装 / 更新流程跳过自定义页时，沿用上次安装的 CLI PATH 选择。
  !macro customInit
    StrCpy $CliAddToPath "1"
    ReadRegStr $0 HKCU "${MC_INSTALLER_PREFS_KEY}" "${MC_CLI_ADD_TO_PATH_VALUE}"
    ${If} $0 == "0"
      StrCpy $CliAddToPath "0"
    ${ElseIf} $0 == "1"
      StrCpy $CliAddToPath "1"
    ${EndIf}
    !insertmacro MbNormalizeLegacyInstallLocation
  !macroend

  !macro customPageAfterChangeDir
    Page custom CliOptionsPageCreate CliOptionsPageLeave
  !macroend

  Function CliOptionsPageCreate
    GetDlgItem $1 $HWNDPARENT 1037
    SendMessage $1 ${WM_SETTEXT} 0 "STR:可选功能"
    GetDlgItem $1 $HWNDPARENT 1038
    SendMessage $1 ${WM_SETTEXT} 0 "STR:命令行工具（供终端与 AI Agent 调用）"

    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 14u "命令行工具 multideck"
    Pop $1

    ${NSD_CreateCheckbox} 0 24u 100% 14u "安装 multideck 命令并加入 PATH（推荐）"
    Pop $CliPathCheckbox
    ${If} $CliAddToPath == "1"
      ${NSD_SetState} $CliPathCheckbox ${BST_CHECKED}
    ${Else}
      ${NSD_SetState} $CliPathCheckbox ${BST_UNCHECKED}
    ${EndIf}

    ${NSD_CreateLabel} 14u 46u 86% 34u "安装后可在任意终端及 AI Agent（Codex、Claude Code 等）中调用 multideck 驱动本应用；卸载时会自动从 PATH 移除。"
    Pop $1

    nsDialogs::Show
  FunctionEnd

  Function CliOptionsPageLeave
    ${NSD_GetState} $CliPathCheckbox $CliAddToPath
  FunctionEnd

  # 按分号分段精确匹配 HKCU Path 中是否已存在 $INSTDIR\cli；结果写入 $9（"1"/"0"）
  Function CliPathHasCliDir
    StrCpy $9 "0"
    ReadRegStr $0 HKCU "Environment" "Path"
    StrCpy $4 $0
    ${While} $4 != ""
      StrLen $5 $4
      StrCpy $6 0
      ${While} $6 < $5
        StrCpy $7 $4 1 $6
        ${If} $7 == ";"
          ${ExitWhile}
        ${EndIf}
        IntOp $6 $6 + 1
      ${EndWhile}
      StrCpy $8 $4 $6
      IntOp $2 $6 + 1
      StrLen $3 $4
      IntOp $3 $3 - $2
      ${If} $3 > 0
        StrCpy $4 $4 $3 $2
      ${Else}
        StrCpy $4 ""
      ${EndIf}
      ${If} $8 == "$INSTDIR\cli"
        StrCpy $9 "1"
        ${ExitWhile}
      ${EndIf}
    ${EndWhile}
  FunctionEnd

  Function AddCliDirToPath
    Call CliPathHasCliDir
    ${If} $9 == "1"
      Return
    ${EndIf}
    ReadRegStr $0 HKCU "Environment" "Path"
    ${If} $0 == ""
      StrCpy $1 "$INSTDIR\cli"
    ${Else}
      StrCpy $2 $0 1 -1
      ${If} $2 == ";"
        StrCpy $1 "$0$INSTDIR\cli"
      ${Else}
        StrCpy $1 "$0;$INSTDIR\cli"
      ${EndIf}
    ${EndIf}
    # WriteRegExpandStr 保住 REG_EXPAND_SZ，避免展开型 PATH 项被固化
    WriteRegExpandStr HKCU "Environment" "Path" $1
    !insertmacro McBroadcastEnvChange
  FunctionEnd

  !macro customInstall
    !insertmacro MbRemoveLegacyShortcuts
    ${If} $CliAddToPath == "1"
      Call AddCliDirToPath
    ${EndIf}
    WriteRegStr HKCU "${MC_INSTALLER_PREFS_KEY}" "${MC_CLI_ADD_TO_PATH_VALUE}" "$CliAddToPath"
    # electron-builder 不写 InstallLocation；补写供 Agent/脚本从卸载键反推安装目录定位 CLI
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
    # 覆盖安装标记：每次安装/更新都重写，应用内 Agent Skill 引导据此重新弹出，用户关闭时清除
    FileOpen $0 "$INSTDIR\cli\.install-stamp" w
    FileWrite $0 "1"
    FileClose $0
  !macroend

  !macro customFinishPage
    !ifndef HIDE_RUN_AFTER_FINISH
      Function StartApp
        ${if} ${isUpdated}
          StrCpy $1 "--updated"
        ${else}
          StrCpy $1 ""
        ${endif}
        
        # 检查安装程序当前的权限级别
        UserInfo::GetAccountType
        Pop $0
        ${If} $0 == "Admin"
          # 如果以管理员权限运行安装包，使用 ExecShellAsUser 降权启动
          # 这里改用直接的可执行文件路径，避免使用快捷方式链接 $launchLink 时由于 Shell 刷新延迟或 COM 降权通信超时导致安装程序卡死 1 分钟左右
          ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\MultiDeck.exe" "open" "$1"
        ${Else}
          # 如果是普通用户权限运行，则直接使用普通 ExecShell 启动，不触发降权逻辑
          ExecShell "open" "$INSTDIR\MultiDeck.exe" "$1"
        ${EndIf}
      FunctionEnd

      !define MUI_FINISHPAGE_RUN
      !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !endif

    !define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\readme.txt"
    !define MUI_FINISHPAGE_SHOWREADME_TEXT "固定到任务栏"
    !define MUI_FINISHPAGE_SHOWREADME_FUNCTION PinToTaskbar
    !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

    !insertmacro MUI_PAGE_FINISH
  !macroend

  Function PinToTaskbar
    StrCpy $0 "$INSTDIR\MultiDeck.exe"
    StrCpy $1 "$PLUGINSDIR\pin_to_taskbar.ps1"

    FileOpen $2 $1 w
    FileWrite $2 "param([string]$$ExePath)$\r$\n"
    FileWrite $2 "$$ErrorActionPreference = 'SilentlyContinue'$\r$\n"
    FileWrite $2 "if (-not (Test-Path -LiteralPath $$ExePath)) { exit 0 }$\r$\n"
    FileWrite $2 "$$lnkPath = Join-Path $$env:TEMP 'MultiDeck-taskbar-pin.lnk'$\r$\n"
    FileWrite $2 "$$wsh = New-Object -ComObject WScript.Shell$\r$\n"
    FileWrite $2 "$$s = $$wsh.CreateShortcut($$lnkPath)$\r$\n"
    FileWrite $2 "$$s.TargetPath = $$ExePath$\r$\n"
    FileWrite $2 "$$s.WorkingDirectory = (Split-Path -Path $$ExePath)$\r$\n"
    FileWrite $2 "$$s.Save()$\r$\n"
    FileWrite $2 "$$shell = New-Object -ComObject Shell.Application$\r$\n"
    FileWrite $2 "$$folder = $$shell.Namespace((Split-Path -Path $$lnkPath))$\r$\n"
    FileWrite $2 "$$item = $$folder.ParseName((Split-Path -Path $$lnkPath -Leaf))$\r$\n"
    FileWrite $2 "if ($$null -ne $$item) { $$item.InvokeVerb('taskbarpin') }$\r$\n"
    FileWrite $2 "Remove-Item -LiteralPath $$lnkPath -Force$\r$\n"
    FileClose $2

    ExecWait '"$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\pin_to_taskbar.ps1" -ExePath "$INSTDIR\MultiDeck.exe"'
  FunctionEnd
!else
  !include nsDialogs.nsh

  Var UnClearCacheCheckbox
  Var UnShouldClearCache

  !macro customCheckAppRunning
    Push $R8
    Push $R9
    StrCpy $R8 "0"
    un_mc_app_check_loop:
      nsExec::Exec `%SYSTEMROOT%\System32\cmd.exe /c tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO csv | %SYSTEMROOT%\System32\find.exe "${APP_EXECUTABLE_FILENAME}"`
      Pop $R9
      ${If} $R9 != 0
        Goto un_mc_app_check_done
      ${EndIf}
      ${If} ${isUpdated}
        IntOp $R8 $R8 + 1
        ${If} $R8 >= 60
          MessageBox MB_OK|MB_ICONEXCLAMATION "检测到 ${PRODUCT_NAME} 仍在运行，卸载已停止。请退出后重试。" /SD IDOK
          Quit
        ${EndIf}
        Sleep 500
        Goto un_mc_app_check_loop
      ${EndIf}
      MessageBox MB_OK|MB_ICONEXCLAMATION "检测到 ${PRODUCT_NAME} 正在运行，请先退出后再卸载。" /SD IDOK
      Quit
    un_mc_app_check_done:
    Pop $R9
    Pop $R8
  !macroend

  !macro customUnWelcomePage
    !insertmacro MUI_UNPAGE_WELCOME
    UninstPage custom un.ClearCachePageCreate un.ClearCachePageLeave
  !macroend
  
  !macro customUnInit
    Call un.checkAppRunning
  !macroend

  !macro customUnInstall
    ${If} $UnShouldClearCache == "1"
      Call un.DeleteLocalCache
    ${EndIf}
    Call un.RemoveCliDirFromPath
    ${IfNot} ${isUpdated}
      DeleteRegKey HKCU "${MC_INSTALLER_PREFS_KEY}"
    ${EndIf}
  !macroend

  # 从 HKCU Path 中精确移除 $INSTDIR\cli 分段并广播变更
  Function un.RemoveCliDirFromPath
    ReadRegStr $0 HKCU "Environment" "Path"
    StrCpy $R0 ""
    StrCpy $R1 "0"
    StrCpy $4 $0
    ${While} $4 != ""
      StrLen $5 $4
      StrCpy $6 0
      ${While} $6 < $5
        StrCpy $7 $4 1 $6
        ${If} $7 == ";"
          ${ExitWhile}
        ${EndIf}
        IntOp $6 $6 + 1
      ${EndWhile}
      StrCpy $8 $4 $6
      IntOp $2 $6 + 1
      StrLen $9 $4
      IntOp $9 $9 - $2
      ${If} $9 > 0
        StrCpy $4 $4 $9 $2
      ${Else}
        StrCpy $4 ""
      ${EndIf}
      ${If} $8 == "$INSTDIR\cli"
        StrCpy $R1 "1"
      ${ElseIf} $8 != ""
        ${If} $R0 == ""
          StrCpy $R0 $8
        ${Else}
          StrCpy $R0 "$R0;$8"
        ${EndIf}
      ${EndIf}
    ${EndWhile}
    ${If} $R1 == "1"
      WriteRegExpandStr HKCU "Environment" "Path" $R0
      !insertmacro McBroadcastEnvChange
    ${EndIf}
  FunctionEnd

  Function un.ClearCachePageCreate
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 24u "可选：删除本机缓存与登录信息（Cookie/Session）。"
    Pop $1

    ${NSD_CreateCheckbox} 0 32u 100% 12u "清除本地缓存"
    Pop $UnClearCacheCheckbox

    nsDialogs::Show
  FunctionEnd

  Function un.ClearCachePageLeave
    ${NSD_GetState} $UnClearCacheCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $UnShouldClearCache "1"
    ${Else}
      StrCpy $UnShouldClearCache "0"
    ${EndIf}
  FunctionEnd

  Function un.DeleteLocalCache
    StrCpy $0 "$APPDATA\${APP_FILENAME}"
    RMDir /r "$0\Cache"
    RMDir /r "$0\GPUCache"
    RMDir /r "$0\Code Cache"
    RMDir /r "$0\Session"
    RMDir /r "$0\Partitions\shared"
    !ifdef APP_PACKAGE_NAME
      StrCpy $1 "$APPDATA\${APP_PACKAGE_NAME}"
      RMDir /r "$1\Cache"
      RMDir /r "$1\GPUCache"
      RMDir /r "$1\Code Cache"
      RMDir /r "$1\Session"
      RMDir /r "$1\Partitions\shared"
    !endif
    # 品牌更名兜底：迁移正常时老目录已不存在，仅覆盖迁移失败/降级残留的死角
    StrCpy $2 "$APPDATA\MultiChat"
    RMDir /r "$2\Cache"
    RMDir /r "$2\GPUCache"
    RMDir /r "$2\Code Cache"
    RMDir /r "$2\Session"
    RMDir /r "$2\Partitions\shared"
    StrCpy $3 "$APPDATA\multichat"
    RMDir /r "$3\Cache"
    RMDir /r "$3\GPUCache"
    RMDir /r "$3\Code Cache"
    RMDir /r "$3\Session"
    RMDir /r "$3\Partitions\shared"
  FunctionEnd
!endif
