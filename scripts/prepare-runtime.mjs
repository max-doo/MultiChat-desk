#!/usr/bin/env node
/*
 * prepare-runtime.mjs — 打包期运行时准备（必须幂等，可反复执行）。
 *
 * 职责：
 * 1. 把 scripts/shared/ensure-python.mjs 复制到 build/runtime/shared/
 *    （electron-builder extraResources 把 build/runtime 整目录拷到 resources/runtime）。
 * 2. 生成 node 入口 shim 到 build/runtime/bin/：
 *    - node.cmd（Windows，嵌套 shell 兜底；顶层 PowerShell 的 node 由 spawnHook 注入，
 *      不依赖此 shim）。%* 转发的 cmd 二次分词局限已知，仅作兜底。
 *    - node（POSIX sh，mac/linux）。
 * 3. 准备 Agent find / grep 依赖的 fd / rg 二进制和许可证到 build/runtime/search-tools/，
 *    按 <platform>-<arch> 分目录（mac 目标同时产出 x64 与 arm64，同名二进制会互相覆盖）。
 * 4. 对 build/skills/ 下每个含 package.json 的 skill 执行 npm install --omit=dev，
 *    node_modules 随 skill 目录一起进包；用户机器运行时无 npm，依赖必须打包期就位。
 * 5. 输出体积报告。
 *
 * .gitignore 全局忽略 node_modules/ 与 build/runtime/，因此每次打包（含换机/CI）
 * 都必须先跑本脚本——已接线进 package.json 的 build 脚本链。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

/*
 * fd / rg 随包分发（Agent 的 find / grep 工具依赖）。
 *
 * 内核解析顺序（utils/tools-manager.js getToolPath）：先查自身 bin 目录
 * （PI_CODING_AGENT_DIR 或 ~/.pi/agent/bin），再查系统 PATH。MultiDeck 不接管
 * 那个私有目录（用户可能同时在用 pi CLI，写进去会互相污染），而是把随包二进制
 * 所在目录前置进主进程 PATH —— find/grep 的 spawn 不传 env，继承主进程环境，
 * commandExists 同样读 process.env.PATH，所以这条链路上只需 PATH 命中即可。
 *
 * 版本钉死 + sha256 校验：下载地址由版本号与平台拼出，校验值写在本表里，
 * 任何一项对不上就失败（构建期失败优于分发一个被篡改的二进制）。
 * 覆盖 electron-builder.yml 声明的全部目标：win x64、mac x64/arm64、linux x64/arm64。
 */
const SEARCH_TOOLS = [
  {
    name: "fd",
    version: "10.5.2",
    tagPrefix: "v",
    repo: "sharkdp/fd",
    binary: "fd",
    checksums: {
      "win32-x64": "7edac75ef96b7e9a01ebb251a21ee86ea365a09adcfb865f1ec3346a906153b6",
      "darwin-x64": "0f02e6000a8c896cd254cf4dccc7da1e604e77a32c6783609eed5e4cb07785e3",
      "darwin-arm64": "81bf98a16d3d7230e4a9123fcede243d71ea31a577113476ed43f1cdf4773162",
      "linux-x64": "7e2d07fa2b8807642aaec67b7e2972a9fbe4db26fcb340a7372392db42b26694",
      "linux-arm64": "63ea52cb31586e6d98efa2f06d73d542f16c7d0c4af0f07b579aaf9714cf907a",
    },
  },
  {
    name: "rg",
    version: "16.0.0",
    tagPrefix: "",
    repo: "BurntSushi/ripgrep",
    binary: "rg",
    checksums: {
      "win32-x64": "f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931",
      "darwin-x64": "aa9183b0e0bfac03c5818895ad18b75001c402d230063898abfe5a58cd413caa",
      "darwin-arm64": "5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1",
      "linux-x64": "54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0",
      "linux-arm64": "374f1886be881e8e8683d7107278f7af1b6017fda75eb97de71f5783f42b0110",
    },
  },
];

/** 平台键 → 上游 release 资产名后缀（与 pi 的 getReleaseTarget 保持一致）。 */
const RELEASE_TARGETS = {
  "win32-x64": { target: "x86_64-pc-windows-msvc", ext: "zip" },
  "darwin-x64": { target: "x86_64-apple-darwin", ext: "tar.gz" },
  "darwin-arm64": { target: "aarch64-apple-darwin", ext: "tar.gz" },
  "linux-x64": { target: "x86_64-unknown-linux-musl", ext: "tar.gz" },
  "linux-arm64": { target: "aarch64-unknown-linux-musl", ext: "tar.gz" },
};

/**
 * 每次核对上游归档的固定 SHA-256，再用归档原件校验复用的二进制和许可证。
 * 归档缓存放在打包范围外，不会重复引入安装包。
 */
async function fetchSearchTool(tool, platformKey, destDir) {
  const spec = RELEASE_TARGETS[platformKey];
  const checksum = tool.checksums[platformKey];
  if (!spec || !checksum) {
    throw new Error("[prepare-runtime] " + tool.name + ": 不支持的平台 " + platformKey);
  }
  const isWindows = platformKey.startsWith("win32");
  const binaryName = tool.binary + (isWindows ? ".exe" : "");
  const assetPrefix = tool.name === "fd" ? "fd-" + tool.tagPrefix : "ripgrep-";
  const assetName = assetPrefix + tool.version + "-" + spec.target + "." + spec.ext;
  const sha256 = (data) => createHash("sha256").update(data).digest("hex");
  const cacheRoot = path.join(repoRoot, "scratch", "search-tool-archives");
  const cachedArchive = path.join(cacheRoot, assetName);
  fs.mkdirSync(cacheRoot, { recursive: true });

  let buffer;
  try {
    buffer = fs.readFileSync(cachedArchive);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const download = !buffer || sha256(buffer) !== checksum;
  if (download) {
    const url = "https://github.com/" + tool.repo + "/releases/download/" +
      tool.tagPrefix + tool.version + "/" + assetName;
    console.log("[prepare-runtime] downloading " + assetName);
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error("[prepare-runtime] 下载失败 HTTP " + response.status + ": " + url);
    buffer = Buffer.from(await response.arrayBuffer());
    const actual = sha256(buffer);
    if (actual !== checksum) {
      throw new Error("[prepare-runtime] " + assetName + " 校验失败：期望 " + checksum + "，实际 " + actual);
    }
  }

  // 解包使用已验证的同一份字节，不重新读取缓存路径。
  const tmpPrefix = tool.name + "-";
  const tmpRoot = fs.mkdtempSync(path.join(cacheRoot, tmpPrefix));
  const archivePath = path.join(tmpRoot, assetName);
  try {
    fs.writeFileSync(archivePath, buffer);
    const systemTar = process.platform === "win32" && process.env.SystemRoot
      ? path.join(process.env.SystemRoot, "System32", "tar.exe")
      : "";
    execFileSync(systemTar && fs.existsSync(systemTar) ? systemTar : "tar", [
      "xf", archivePath, "-C", tmpRoot,
    ], { stdio: "pipe" });

    const nested = path.join(tmpRoot, assetName.replace(/\.(tar\.gz|zip)$/, ""));
    const sourceDir = fs.existsSync(path.join(nested, binaryName)) ? nested : tmpRoot;
    const notices = fs.readdirSync(sourceDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^(?:LICENSE|COPYING|NOTICE|UNLICENSE|COPYRIGHT|AUTHORS)(?:$|[._-])/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    if (!notices.some((name) => /^(?:LICENSE|COPYING|UNLICENSE)(?:$|[._-])/i.test(name))) {
      throw new Error("[prepare-runtime] " + assetName + " 缺少上游许可证，拒绝打包");
    }

    const licenseDir = path.join(destDir, "licenses", tool.name);
    const files = [[binaryName, destDir], ...notices.map((name) => [name, licenseDir])];
    let refreshed = 0;
    for (const [name, dest] of files) {
      const source = path.join(sourceDir, name);
      if (!fs.lstatSync(source).isFile()) throw new Error("[prepare-runtime] 归档条目不是常规文件: " + name);
      const destPath = path.join(dest, name);
      const expected = sha256(fs.readFileSync(source));
      let matches = false;
      try {
        const info = fs.lstatSync(destPath);
        if (!info.isFile()) throw new Error("[prepare-runtime] 缓存条目不是常规文件: " + destPath);
        matches = sha256(fs.readFileSync(destPath)) === expected;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (!matches) {
        fs.mkdirSync(dest, { recursive: true });
        fs.copyFileSync(source, destPath);
        if (sha256(fs.readFileSync(destPath)) !== expected) {
          throw new Error("[prepare-runtime] 随包文件写入后校验失败: " + destPath);
        }
        refreshed++;
      }
      if (!isWindows && name === binaryName) fs.chmodSync(destPath, 0o755);
    }

    if (download) fs.renameSync(archivePath, cachedArchive);
    // 旧版本戳已由受校验的归档替代，不随包分发。
    fs.rmSync(path.join(destDir, "." + tool.binary + ".stamp"), { force: true });
    console.log(
      "[prepare-runtime] " + tool.name + " " + tool.version + " (" + platformKey + ") verified: " +
      files.length + " files, " + refreshed + " refreshed"
    );
  } finally {
    // mkdtemp 只在受控归档缓存下创建一个有已知前缀的直接子目录。
    if (path.dirname(tmpRoot) === cacheRoot && path.basename(tmpRoot).startsWith(tmpPrefix)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
}

/**
 * 随包二进制根目录：build/runtime/search-tools/<platform>-<arch>/。
 * 必须按平台+架构分目录——mac 目标同时产出 x64 与 arm64 两个 DMG，两个架构的
 * 二进制同名（fd / rg），平铺会互相覆盖；electron-builder 也不按架构拆分
 * extraResources 的源目录。运行时由 agentRuntimeEnv 按 process.arch 选目录。
 */
function searchToolsDirFor(platformKey) {
  // 惰性求值：本函数在 repoRoot 声明之后才被调用，避免模块顶层的暂时性死区。
  return path.join(repoRoot, "build", "runtime", "search-tools", platformKey);
}

/** 深度优先遍历（不递归进符号链接），返回文件绝对路径列表 */
function walkFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/**
 * skill node_modules 体积裁剪（实测压缩后省约 3.5MB）：
 * - @types/* 与 *.d.ts/.d.cts/.d.mts：纯编译期产物，运行时永远不会被 require。
 * - *.umd.cjs / *.iife.js：浏览器传统打包产物。删除前先解析所在包的 package.json，
 *   凡 main/module/exports/browser 任意字段引用到该文件名的一律保留——
 *   docx 的 main 恰好指向 index.umd.cjs，但 exports 优先于 main 且不引用 umd/iife。
 */
function pruneNodeModules(skillDir) {
  const nmRoot = path.join(skillDir, "node_modules");
  if (!fs.existsSync(nmRoot)) return { removed: 0, bytes: 0 };
  let removed = 0;
  let bytes = 0;
  const removeFile = (file) => {
    try {
      bytes += fs.statSync(file).size;
      fs.rmSync(file);
      removed++;
    } catch {
      // 单个失败不阻断整体裁剪
    }
  };
  const pkgEntryRefs = new Map(); // pkgDir -> Set<basename>
  const entryRefsOf = (pkgDir) => {
    if (pkgEntryRefs.has(pkgDir)) return pkgEntryRefs.get(pkgDir);
    const refs = new Set();
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
      const text = JSON.stringify({
        main: pkg.main,
        module: pkg.module,
        browser: pkg.browser,
        exports: pkg.exports,
      });
      for (const match of text.matchAll(/([\w.-]+\.(?:umd\.cjs|iife\.js))/g)) {
        refs.add(match[1]);
      }
    } catch {
      // 无 package.json 的目录保守起见不裁剪 umd/iife——refs 保持为空时调用方跳过
    }
    pkgEntryRefs.set(pkgDir, refs);
    return refs;
  };
  const isTypesDir = (file) =>
    file.split(path.sep).includes("@types");
  for (const file of walkFiles(nmRoot)) {
    const base = path.basename(file);
    if (isTypesDir(file) || /\.d\.(ts|cts|mts)$/.test(base)) {
      removeFile(file);
      continue;
    }
    if (/\.(umd\.cjs|iife\.js)$/.test(base)) {
      // 找到所属包目录（node_modules/[@scope/]<pkg>/...）
      const rel = path.relative(nmRoot, file).split(path.sep);
      const pkgDir = rel[0].startsWith("@")
        ? path.join(nmRoot, rel[0], rel[1])
        : path.join(nmRoot, rel[0]);
      if (!fs.existsSync(path.join(pkgDir, "package.json"))) continue;
      if (!entryRefsOf(pkgDir).has(base)) removeFile(file);
    }
  }
  return { removed, bytes };
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeDir = path.join(repoRoot, "build", "runtime");
const sharedDir = path.join(runtimeDir, "shared");
const binDir = path.join(runtimeDir, "bin");
const skillsRoot = path.join(repoRoot, "build", "skills");

/** 本次打包要落哪些平台：按 electron-builder.yml 的目标推导，可经环境变量覆盖。 */
function resolveTargetPlatforms() {
  const explicit = (process.env.MULTIDECK_BUNDLE_PLATFORMS || "").trim();
  if (explicit) {
    return explicit.split(",").map((entry) => entry.trim()).filter(Boolean);
  }
  // mac 目标同时产出 x64 与 arm64 两个 DMG，必须两个架构都落盘；
  // win 仅声明 x64；linux 无显式配置，按 x64 出（arm64 交给环境变量按需开启）。
  if (process.platform === "darwin") return ["darwin-x64", "darwin-arm64"];
  if (process.platform === "win32") return ["win32-x64"];
  return ["linux-x64"];
}

function sizeOf(dir) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += sizeOf(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  } catch {
    // ignore
  }
  return total;
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1);
}

// 1. 共享脚本
fs.mkdirSync(sharedDir, { recursive: true });
fs.copyFileSync(path.join(repoRoot, "scripts", "shared", "ensure-python.mjs"), path.join(sharedDir, "ensure-python.mjs"));
console.log("[prepare-runtime] shared/ensure-python.mjs copied");

// 2. node shim（打包版安装布局：<root>/MultiDeck.exe + <root>/resources/runtime/bin）
//    resources/runtime/bin 上溯三级到应用根：bin → runtime → resources → <root>
fs.mkdirSync(binDir, { recursive: true });
const cmdShim = [
  "@echo off",
  "rem MultiDeck bundled node entry (ELECTRON_RUN_AS_NODE passthrough).",
  "rem top-level PowerShell node comes from the spawnHook-injected function;",
  "rem this shim only covers nested shells (cmd / powershell -Command inside scripts).",
  "set ELECTRON_RUN_AS_NODE=1",
  '"%~dp0..\\..\\..\\MultiDeck.exe" %*',
  "",
].join("\r\n");
fs.writeFileSync(path.join(binDir, "node.cmd"), cmdShim, "utf8");

// POSIX：macOS 的 exe 在 Contents/MacOS/<productName>；linux 在应用根。
// resources/runtime/bin 上溯三级：bin → runtime → resources → <root>
const shShim = [
  "#!/bin/sh",
  "# MultiDeck bundled node entry (ELECTRON_RUN_AS_NODE passthrough).",
  'ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"',
  'if [ -x "$ROOT/MultiDeck" ]; then EXE="$ROOT/MultiDeck"',
  'elif [ -x "$ROOT/MacOS/MultiDeck" ]; then EXE="$ROOT/MacOS/MultiDeck"',
  'elif [ -x "$ROOT/../MacOS/MultiDeck" ]; then EXE="$ROOT/../MacOS/MultiDeck"',
  'else echo "MultiDeck executable not found" >&2; exit 1; fi',
  'ELECTRON_RUN_AS_NODE=1 exec "$EXE" "$@"',
  "",
].join("\n");
fs.writeFileSync(path.join(binDir, "node"), shShim, "utf8");
try {
  fs.chmodSync(path.join(binDir, "node"), 0o755);
} catch {
  // Windows 上 chmod 语义有限；mac/linux 打包时由 electron-builder 保留权限
}
console.log("[prepare-runtime] bin/node.cmd + bin/node generated");

// 3. fd / rg 随包二进制（Agent 的 find / grep 工具依赖；缺了内核会去 GitHub 现下载，
//    离线或受限网络下必然失败，所以构建期就位）。版本钉死 + sha256 校验。
const targetPlatforms = resolveTargetPlatforms();
for (const platformKey of targetPlatforms) {
  const destDir = searchToolsDirFor(platformKey);
  fs.mkdirSync(destDir, { recursive: true });
  for (const tool of SEARCH_TOOLS) {
    await fetchSearchTool(tool, platformKey, destDir);
  }
}
console.log(`[prepare-runtime] search tools bundled for: ${targetPlatforms.join(", ")}`);

// 4. skill npm 依赖预装（幂等：package.json mtime 未变且 node_modules 存在则跳过）。
// 目录分层：internal/ 下是侧边 Agent 的挂载根，multideck-cli 在根部（外部 agent 专属），
// 两者都是 skill——预装扫描必须递归一层找到所有含 package.json 的 skill 目录。
function collectSkillDirs(root) {
  const out = [];
  const scan = (dir, depth) => {
    if (depth > 2) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (fs.existsSync(path.join(full, "SKILL.md"))) {
        out.push(full);
      } else {
        scan(full, depth + 1);
      }
    }
  };
  scan(root, 0);
  return out;
}

let installed = 0;
let skipped = 0;
if (fs.existsSync(skillsRoot)) {
  for (const skillDir of collectSkillDirs(skillsRoot)) {
    const relName = path.relative(skillsRoot, skillDir).split(path.sep).join("/");
    const pkgPath = path.join(skillDir, "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    const stampPath = path.join(skillDir, "node_modules", ".prepare-stamp");
    const pkgMtime = fs.statSync(pkgPath).mtimeMs;
    let upToDate = false;
    try {
      upToDate = fs.existsSync(stampPath) && Number(fs.readFileSync(stampPath, "utf8")) >= pkgMtime;
    } catch {
      upToDate = false;
    }
    if (upToDate) {
      skipped++;
      continue;
    }
    console.log(`[prepare-runtime] npm install --omit=dev in build/skills/${relName}`);
    // Windows 上 execFile 无法直接 spawn npm.cmd（Node CVE-2024-27980 修复后 EINVAL），
    // 参数全部是固定字面量，走 shell 字符串没有注入面。
    const installCmd = "npm install --omit=dev --no-audit --no-fund --loglevel=error";
    execSync(installCmd, { cwd: skillDir, stdio: "inherit", shell: true });
    const pruned = pruneNodeModules(skillDir);
    console.log(
      `[prepare-runtime] pruned ${pruned.removed} files (${mb(pruned.bytes)} MB) from ${relName}/node_modules`
    );
    fs.writeFileSync(stampPath, String(Date.now()), "utf8");
    installed++;
  }
}
console.log(`[prepare-runtime] skill deps: ${installed} installed, ${skipped} up-to-date`);

// 5. 体积报告
let skillTotal = 0;
if (fs.existsSync(skillsRoot)) {
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    skillTotal += sizeOf(path.join(skillsRoot, entry.name));
  }
}
console.log(`[prepare-runtime] build/skills total: ${mb(skillTotal)} MB (uncompressed, incl. node_modules)`);
console.log(`[prepare-runtime] build/runtime total: ${mb(sizeOf(runtimeDir))} MB`);
