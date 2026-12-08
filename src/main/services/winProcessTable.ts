/**
 * Windows 进程表内核态枚举（x64/arm64 指针布局）。
 *
 * 用途：终端关闭确认的子进程树查询与杀树枚举。替代原先的 powershell +
 * Get-CimInstance 全表查询——该方案单次成本实测 3~5 秒（powershell 冷启动
 * ~2.3s + CIM 全表），全部卡在用户点击关闭后的等待窗口。内核枚举在进程内
 * 完成，实测全表（450+ 进程）毫秒级。
 *
 * 实现：koffi FFI 调用 ntdll!NtQuerySystemInformation(SystemProcessInformation)。
 * SYSTEM_PROCESS_INFORMATION 是未文档化结构，但布局自 NT 3.x 起稳定且被
 * Process Explorer / psutil 等广泛依赖；以下偏移仅适用 64 位指针（x64/arm64
 * 一致），x86 直接放弃（本项目 win 仅分发 x64）。
 *
 *   0x00 ULONG  NextEntryOffset
 *   0x38 USHORT ImageName.Length        （UNICODE_STRING.Length）
 *   0x40 PVOID  ImageName.Buffer        （UNICODE_STRING.Buffer，指向本缓冲区内）
 *   0x50 PVOID  UniqueProcessId
 *   0x58 PVOID  InheritedFromUniqueProcessId
 *
 * 局限：拿不到 commandLine（命令行在进程 PEB 内，需逐进程 ReadProcessMemory，
 * 成本与权限要求高）。调用方展示层按 commandLine 为空设计。
 *
 * 失败返回 null：ffi 不可用、API 异常、布局校验失败——调用方按「查询失败」
 * 契约整体降级（关闭确认直通/杀树走 taskkill 兜底）。
 */

export interface WinProcessTableRow {
  pid: number
  ppid: number
  name: string
}

const SYSTEM_PROCESS_INFORMATION = 5
const STATUS_INFO_LENGTH_MISMATCH = -1073741820 // 0xC0000004

// SYSTEM_PROCESS_INFORMATION 字段偏移（64 位指针布局）
const OFF_NEXT_ENTRY = 0x00
const OFF_IMAGE_NAME_LENGTH = 0x38
const OFF_IMAGE_NAME_BUFFER = 0x40
const OFF_UNIQUE_PID = 0x50
const OFF_INHERITED_PID = 0x58
// 单条目最小跨距：InheritedFromUniqueProcessId 之后的 NumberOfThreads 等字段
// 不读取，但条目本身远大于此，防御性下限防止畸形数据死循环
const MIN_ENTRY_SPAN = 0x60

type NtQuerySystemInformationFn = (
  cls: number,
  buf: Buffer,
  len: number,
  retLen: number[]
) => number

let cachedQueryFn: NtQuerySystemInformationFn | null | undefined

/** 惰性绑定 ntdll 查询函数；失败缓存 null 不再重试（本进程内不会自愈）。 */
function resolveQueryFn(): NtQuerySystemInformationFn | null {
  if (cachedQueryFn !== undefined) return cachedQueryFn
  try {
    const koffi = require('koffi') as typeof import('koffi')
    const ntdll = koffi.load('ntdll.dll')
    cachedQueryFn = ntdll.func(
      'long __stdcall NtQuerySystemInformation(int cls, _Out_ void *buf, ulong len, _Out_ ulong *retLen)'
    ) as NtQuerySystemInformationFn
  } catch {
    cachedQueryFn = null
  }
  return cachedQueryFn
}

/**
 * 枚举全系统进程表。返回 null 表示查询失败（FFI 不可用或内核调用异常）。
 * 非 Windows 平台恒 null。
 */
export function enumerateWindowsProcessTable(): WinProcessTableRow[] | null {
  if (process.platform !== 'win32') return null
  // 32 位指针布局不同；本项目仅分发 x64，arm64 与 x64 同布局
  if (process.arch !== 'x64' && process.arch !== 'arm64') return null
  const query = resolveQueryFn()
  if (!query) return null

  // 进程表在查询期间会增长：固定缓冲可能不够用，按 INFO_LENGTH_MISMATCH 倍增重试
  let size = 256 * 1024
  let buf: Buffer | null = null
  let usedBytes = 0
  for (let attempt = 0; attempt < 6; attempt++) {
    const candidate = Buffer.alloc(size)
    const retLen = [0]
    const status = query(SYSTEM_PROCESS_INFORMATION, candidate, size, retLen)
    if (status === 0) {
      buf = candidate
      usedBytes = retLen[0]
      break
    }
    if (status === STATUS_INFO_LENGTH_MISMATCH) {
      size *= 2
      continue
    }
    return null // 其它 NTSTATUS（权限/参数异常）不自愈
  }
  if (!buf || usedBytes <= 0) return null

  const koffi = require('koffi') as typeof import('koffi')
  const baseAddr = BigInt(koffi.address(buf).toString())
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)

  const rows: WinProcessTableRow[] = []
  let offset = 0
  for (;;) {
    const nextOffset = view.getUint32(offset + OFF_NEXT_ENTRY, true)
    const nameLen = view.getUint16(offset + OFF_IMAGE_NAME_LENGTH, true)
    const nameBufPtr = view.getBigUint64(offset + OFF_IMAGE_NAME_BUFFER, true)
    const pid = Number(view.getBigUint64(offset + OFF_UNIQUE_PID, true))
    const ppid = Number(view.getBigUint64(offset + OFF_INHERITED_PID, true))

    let name = ''
    if (nameLen > 0 && nameBufPtr !== 0n) {
      const rel = Number(nameBufPtr - baseAddr)
      // ImageName.Buffer 恒指向本次查询缓冲区内部；越界视为布局漂移，放弃整体
      // （返回部分错误数据比返回 null 更危险——杀树决策依赖它）
      if (rel < 0 || rel + nameLen > buf.length) return null
      name = buf.toString('utf16le', rel, rel + nameLen)
    }
    rows.push({ pid, ppid, name })

    if (nextOffset === 0) break
    if (nextOffset < MIN_ENTRY_SPAN) return null // 畸形数据防死循环
    offset += nextOffset
    // 解析边界用内核实际写入字节数而非缓冲区全长——缓冲区按倍增策略超额分配，
    // 尾部的零填充区不是合法条目
    if (offset + MIN_ENTRY_SPAN > usedBytes) return null
  }
  return rows
}
