@echo off
rem 清理已移除 worktree 的残留目录（node_modules 硬链接曾被运行中的 dev 会话占用）
rem 用法：关闭所有 multideck dev/electron 会话后双击或执行本脚本
for %%D in (D:\Project\MultiChat-desk-kbsidebar D:\Project\MultiChat-desk-excel.trash D:\Project\MultiChat-desk-word D:\Project\MultiChat-desk-tiptap D:\Project\MultiChat-desk\scratch\wr-browseruse-nodemodules) do (
  if exist "%%D" (
    rmdir /s /q "%%D"
    if exist "%%D" (echo [FAIL] %%D 仍被占用) else (echo [OK] %%D 已删除)
  ) else (
    echo [OK] %%D 不存在
  )
)
