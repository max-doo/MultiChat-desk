---
name: multideck-cli
description: Delegate prompts to real web AI platforms (ChatGPT, Gemini, Claude, DeepSeek, Grok, Qwen, Kimi, Doubao, Perplexity, ChatGLM, YiYan, YuanBao, Arena) through the MultiDeck desktop app's logged-in browser sessions via its local CLI. Use when the user wants to ask an external AI a question, run Deep Research / web research on a platform, get a second opinion, draft or review a design/plan/document with another model, follow up inside an existing web conversation, or fan out one query to multiple platforms. Requires the MultiDeck desktop app to be running; do NOT use for tasks the local agent can do itself or for non-AI CLI work.
---

# MultiDeck CLI

> **Migration note (MultiChat → MultiDeck):** the CLI command is now `multideck` and this skill directory is `multideck-cli`. Any previously copied `multichat-cli` skill folder and the `multichat` command no longer work — delete the old copied folder and re-copy this one.

Drive the MultiDeck desktop app's AI-platform webview sessions from the command line. The CLI is a thin client over a local daemon (named pipe + token auth, handled automatically); every command talks to the running app.

## Invocation

Resolve the CLI entrypoint in this order:

1. **`cli.json` manifest** (same dir as `daemon.token`; the running app rewrites it on startup) → `cliCmdPath`. One file read gives the definitive path — check it first. Packaged installs use the productName dir `MultiDeck`; dev builds use package name `multideck` (dev instances may add `-dev` or `instance-<id>` suffixes) — probe both, plus pre-rebrand `MultiChat`/`multichat` as fallback:
   - Windows: `%APPDATA%\MultiDeck\cli.json` (packaged), `%APPDATA%\multideck\cli.json` (dev)
   - macOS: `~/Library/Application Support/MultiDeck/cli.json` (packaged), `~/Library/Application Support/multideck/cli.json` (dev)
   - Linux: `$XDG_CONFIG_HOME/MultiDeck/cli.json` or `~/.config/MultiDeck/cli.json` (packaged), lowercase `multideck` for dev
2. `multideck` if already on `PATH` (the Windows installer offers "install multideck command and add to PATH" during setup). Note: a PATH added during install only reaches *new* processes — a long-running agent shell inherits its parent's stale PATH, so "command not found" here means stale environment, not a missing install. Do NOT conclude the CLI is absent; continue to step 3/4.
3. Repo dev build: `node out/cli/index.js` (built by `npm run build:cli`, part of `npm run build`). Plain Node works — no `ELECTRON_RUN_AS_NODE` needed for the bundled file.
4. Packaged install: `cli\multideck.cmd` under the Windows install dir, or `multideck.sh` at `MultiDeck.app/Contents/` (macOS); these set `ELECTRON_RUN_AS_NODE=1` internally. If a `.sh` entrypoint is not executable (`Permission denied`), invoke it through `sh`/`bash` instead of relying on the exec bit.

   On Windows, locate the install dir **deterministically** from the uninstall registry — do not search the disk or guess paths. (electron-builder does not write `InstallLocation`; derive it from `DisplayIcon`/`UninstallString`):

   ```powershell
   Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
                    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -EA SilentlyContinue |
     ? { $_.DisplayName -like 'MultiDeck*' } | % {
       if ($_.DisplayIcon) { Split-Path ($_.DisplayIcon -split ',')[0].Trim('"') }
       elseif ($_.UninstallString -match '^"([^"]+)"') { Split-Path $Matches[1] }
     } | select -First 1
   # then: <dir>\cli\multideck.cmd
   ```

   Portable (zip) installs and pre-manifest builds have no `cli.json`/uninstall entry — fall back to the running process path (the daemon must be running for tasks anyway) or set `MULTIDECK_CLI`:

   ```powershell
   (Get-Process MultiDeck -EA SilentlyContinue | select -First 1 -Expand Path | Split-Path) + '\cli\multideck.cmd'
   ```

Examples below use `multideck`; substitute the resolved entrypoint.

## Preflight (always do this first)

```bash
multideck daemon status   # app running? exit 0 = yes
multideck platforms       # adapted platforms + capabilities
```

- If `daemon status` fails (`DAEMON_UNAVAILABLE`, exit 1): the desktop app is not running — tell the user to start MultiDeck. Do not retry loops.
- `platforms` returns `[{id, deepResearch, imageGeneration, imageDownload, busySignal, followUp, signedIn?, loginRequired}]`. Use it to pick a platform instead of hardcoding: `deepResearch=true` → `--research` is safe; `imageDownload=true` → `--gen-image` is safe (the submit-time check requires a configured download chain only; `imageGeneration` separately reports whether the page has a "generate image" mode toggle — a platform with `imageGeneration=true` but `imageDownload=false`, e.g. chatglm/kimi today, can open image mode in the UI but `--gen-image` still gets `CAPABILITY_UNSUPPORTED`). `busySignal=adapted` → the page's stop-streaming button is selector-adapted (currently chatgpt/claude/gemini/deepseek); `generic` (all other platforms) → completion relies on reply-stability heuristic — still works and is the normal path on those platforms, just less certain.
- `signedIn` is resolved from the app's `persist:shared` state through two channels that are both always consulted: account **cookies** (chatgpt/gemini/doubao/grok/qwen/yiyan/arena by name; chatglm/yuanbao by name **plus value**, because their guest sessions write the same cookie with `is_guest:true` / an `a_did_` prefix) and page **localStorage** (deepseek `userToken`, kimi `refresh_token`). `true` = logged in, `false` = guest, omitted = unknown (no list configured, or the page could not be read — e.g. Cloudflare interstitial for claude/perplexity). **Guest ≠ logged in**: gemini/doubao/yiyan/chatglm can answer as a guest but are still not logged in and are subject to guest quotas. `loginRequired=true` means guest mode cannot send at all (deepseek/qwen/claude/grok) — for those, `signedIn=false` fails fast at submit with `AUTH_REQUIRED` before any page work. Check with `multideck auth [platform]`; that command may load the site once to read localStorage, so it is slower than `platforms` (which stays cookie-only plus already-open pages and can report `unknown` for kimi/deepseek).
- `AUTH_REQUIRED` means the platform is not logged in (cookie check) or the page turned out to be a login wall/captcha before sending; `AUTH_LOST` means it dropped to one mid-task — in both cases ask the user to re-login in the app, then resubmit. `PAGE_NOT_READY` is now the fallback for unknown causes (slow render, load failure).
- Login detection covers `task.*` only. The legacy `exec`/`collect` actions return unstructured errors and are not part of this check.

## Core workflow: submit → wait → result

Tasks are async. `submit` returns a `taskId` immediately; the daemon runs the page automation (new conversation → inject prompt → poll reply until stable).

```bash
# Phase 1 — submit WITHOUT --wait: the taskId comes back in one round trip.
# Capture it before any blocking call.
multideck task submit --platform gemini --query "对比 Electron 与 Tauri 的内存占用" --json

# Phase 2 — block on the status long-poll. If your shell/tool has a short
# foreground timeout, run this as a BACKGROUND command, not foreground.
multideck task status <taskId> --wait 300 --json

# One-shot variant for interactive shells only (no taskId until the call ends):
multideck task submit --platform gemini --query "..." --wait 300 --json

# Full result (usually unnecessary: a done status view already embeds `reply`)
multideck task result <taskId> --json
```

**If a submit call is killed or times out in your harness, the daemon-side task keeps running** — killing the client never cancels it. `submit --wait` emits the submit ack (`{"taskId":...,"phase":...}`) on **stderr** as soon as the task is accepted, before it blocks — capture stderr to keep the taskId even if the call is killed. Without it (older CLIs): `multideck task list --all` to recover the live taskId, `task cancel <taskId>` to stop it, or resubmit with the same `--idempotency-key` (in-memory dedupe returns the existing task instead of queueing a duplicate). Blindly resubmitting without a key creates a duplicate that queues behind the first on the same platform (per-platform FIFO), doubling the wait.

**Query text on Windows: prefer stdin or `--query-file` over `--query`.** Prompts go through the `.cmd` shim's `%*`, which mangles embedded quotes/special chars — especially with non-ASCII text. `cat file | multideck ...` and `--query-file` bypass this entirely.

**stdin caveat:** stdin is only read when *neither* `--query` nor `--query-file` is given — explicit args always win. On CLI builds ≤1.3.1 stdin was read unconditionally first, so an always-open stdin pipe hung every submit regardless of flags; if you're stuck on such a build, feed a closed stdin: `'' | multideck task submit ...` (PowerShell) or `printf '' | multideck task submit ...` / `</dev/null` (bash).

`scripts/run_task.sh` (bash) / `scripts/run_task.ps1` (PowerShell) wrap the submit+poll loop, including entrypoint resolution — prefer them over hand-rolling polling:

```bash
scripts/run_task.sh --platform chatgpt --poll 600 --query "评审以下设计：..."
cat prompt.md | scripts/run_task.sh --platform claude        # stdin query
bash scripts/run_task.sh --platform chatgpt --query "..."    # fallback if not executable
scripts/run_task.ps1 -Platform deepseek -Query "..."         # PowerShell
```

Response contract (stdout, `--json` is the default — never pass prompts/results through stderr):

```json
{ "success": true, "data": { "taskId": "...", "phase": "done", "reply": "<markdown>", "conversationUrl": "...", "replyChars": 1234, "elapsedMs": 42000 } }
```

- Phases: `queued → preparing → sending → generating → done|failed|cancelled`. A `--wait` that expires mid-task still returns `success:true` with the live phase — judge completion by `data.phase` reaching a terminal state (`done`/`failed`/`cancelled`), never by exit code or `success` alone.
- `queued`/`queuedPosition` means the platform's session slot(s) are busy (per-platform FIFO; different platforms run in parallel). Image-generation tasks share 3 slots, so `queued` there means all 3 are occupied.
- When `phase=done`, `data.reply` is the full Markdown answer and `data.conversationUrl` enables follow-ups.
- `--text` flag switches to human-readable output; omit it in automation.

## Opening URLs in the in-app browser

`browser open <url>` opens an http(s) URL in MultiDeck's embedded browser surface (workbench sidebar/editor web tab or free-workbench web pane — not the external system browser):

```bash
multideck browser open http://127.0.0.1:4173/        # reuse the tab already showing this URL if any
multideck browser open <url> --new                   # force a fresh tab even if the URL is open
```

- Reuse is URL-exact (after URL normalization): an existing same-URL tab is activated instead of duplicated — including hibernated tabs, which reload on activation. Use this for launcher scripts so repeated starts focus the tool rather than stacking tabs.
- Fails with `success:false` + `code` when the app can't host the page right now: `NO_SURFACE` (not in workbench/free-workbench mode), `NO_MAIN_WINDOW`, `CREATE_FAILED`, `OPEN_URL_TIMEOUT`. Launcher scripts should fall back to the system browser on failure so worst case degrades to the old behavior:

```bat
rem Windows .bat pattern — match the JSON success flag with a whitespace-tolerant
rem regex (never match fixed "success": true — compact output has no spaces,
rem and pre-1.3.2 .cmd shims swallow exit codes, so the exit code alone is not enough).
call multideck browser open "http://127.0.0.1:4173/" 2>nul | findstr /r /c:"\"success\" *: *true" >nul 2>nul
if errorlevel 1 start "" "http://127.0.0.1:4173/"
```

- When the app is not running at all the pipe connect fails fast (`DAEMON_UNAVAILABLE`) — same fallback applies. Do not retry loops.

## Recipes

**Deep research / web research** (long-running report; only on `deepResearch=true` platforms):

```bash
multideck task submit --platform gemini --research \
  --query-file research-brief.md --timeout 1800 --json
# then keep polling in background: task status <taskId> --wait 600
```

**Draft or review a plan/design** (large context → stdin or `--query-file`, 100k char cap):

```bash
cat design.md | multideck task submit --platform claude --json
# then: task status <taskId> --wait 300
```

**Follow-up in the same conversation** (keeps the model's context):

```bash
multideck task submit --platform chatgpt --conversation <conversationUrl> \
  --query "把第 3 节展开成实施步骤" --json
# then: task status <taskId> --wait 300
```

**Attach image(s)** — UI/screenshot/style analysis, design review (repeatable up to 10, `query` optional when at least one image is given):

```bash
multideck task submit --platform gemini \
  --image ./docs/home.png --image ./docs/settings.png \
  --query "分析这几张截图的 UI 风格并给出改进建议" --json
# image-only: no --query/--query-file → stdin is still read for optional text;
# feed a closed stdin (printf '' | multideck ... or </dev/null) so it can't hang.
printf '' | multideck task submit --platform claude --image ./shot.png --json
# then: task status <taskId> --wait 300
```

**Generate an image** — send an image prompt and have MultiDeck save the produced image under the artifact dir:

```bash
# Requires imageDownload=true on the platform (check `multideck platforms`);
# the submit-time capability check only looks at the download chain, not
# imageGeneration — a platform without a "generate image" mode toggle can
# still satisfy --gen-image if your prompt itself drives image output.
# The prompt itself drives generation — --gen-image does NOT toggle any
# "image mode" button; it just sends the query and captures the produced image.
# Currently: chatgpt, yiyan, gemini, grok, qwen, doubao, yuanbao.
# --gen-image conflicts with --research.
multideck task submit --platform gemini --gen-image \
  --query "生成一只在窗边晒太阳的橘猫" --timeout 600 --json
# then: task status <taskId> --wait 600 --json
```

When `phase=done`, `data.imageFiles` holds the absolute path(s) of image(s) saved during the capture window — typically one (MultiDeck clicks the newest image's native download button), but every `will-download` intercepted for that webview is collected, so check the array rather than assuming `[0]` is the only entry. `data.imageError` carries a non-fatal reason if the click/download missed (the text reply is still returned). A platform that refuses generation because the account is out of image quota ends `failed` with `PLATFORM_LIMIT_REACHED` instead of waiting for the timeout. Artifacts land under `--artifact-dir` (default `<cwd>/.multideck/`): images → `<dir>/image/`, reply TXT → `<dir>/task-results/`.

> **How it works**: `--gen-image` sends your prompt as a normal message (no "image mode" toggling), then polls the page until a loaded image element appears in the platform's generation container (layout size is not trusted — background windows render galleries at 0×0), clicks the native download button, and intercepts Electron's `will-download` to save the file. When the download button cannot be reached, the image source is extracted and saved directly. A refusal that is not quota-related (wrong prompt, no image produced) still completes `done` with the text reply and `imageError='生成超时未检测到图片'` — the text is never lost.

**Persisted artifacts**: every finished task writes its reply to `<artifact-dir>/task-results/{platform}-{taskId[:8]}.txt` (default `<cwd>/.multideck/task-results/`); the done-view JSON exposes it as `data.replyFile`. With `--text`, those paths go to **stderr** (`saved:` / `image:` lines) so stdout stays a clean reply body.

**Fan out one query to several platforms** (submit each without `--wait` — returns instantly; then one blocking status call per task, in background):

```bash
for p in chatgpt gemini claude; do
  multideck task submit --platform $p --query-file q.md   # capture each taskId
done
multideck task status <id1> --wait 600 &
multideck task status <id2> --wait 600 &
multideck task status <id3> --wait 600 &
wait
```

**Cancel / inspect**:

```bash
multideck task cancel <taskId>     # idempotent; prompt may already be sent if past `sending`
multideck task list --all          # active + persisted history
```

## Limits & semantics

- `--timeout` = task hard timeout (default 600s chat / 1800s research, max 7200). `--queue-timeout` = max time in queue (default = timeout). `--wait` = this call's block time only — it does not extend the task timeout.
- `--idempotency-key <key>` = same platform+key while the task is live (or finished in-memory) returns the existing taskId instead of queueing a duplicate — pass a stable key when your submit might be retried. In-memory only; an app restart forgets it.
- `--gen-image` sends the prompt and captures the produced image via the platform's native download button, falling back to direct extraction when the button is unreachable; requires `imageDownload` capability (else `CAPABILITY_UNSUPPORTED`). Mutually exclusive with `--research`. The produced image is saved to `<artifact-dir>/image/{platform}-{taskId[:8]}-{seq}.{ext}` and reported via `data.imageFiles`. Image-generation tasks on one platform run in up to 3 independent background windows: the first 3 start together, and any slot that finishes picks up the next queued task in submit order. `--conversation` follow-ups stay on the platform's single serialized queue.
- `--artifact-dir <path>` overrides the artifact root (default `<cwd>/.multideck`). The CLI resolves it to an absolute path before sending; use it to keep task artifacts inside a specific project instead of the launch directory.
- Task artifacts persist on disk: `reply` text → `<artifact-dir>/task-results/{platform}-{taskId[:8]}.txt` (`data.replyFile`), generated image → `<artifact-dir>/image/…` (`data.imageFiles`). These paths survive app restarts (recorded in `agent-tasks/*.json`).
- Query input: stdin is read only when neither `--query` nor `--query-file` is given. Max 100,000 chars → `INVALID_PARAMS` when exceeded.
- `--image <path>` attaches a local image to the task; repeatable up to 10 files. Relative paths resolve client-side to absolute; the file must exist → `INVALID_PARAMS` (exit 2) otherwise. Uploads reuse the app's drag-drop file-upload path (per file: drop → platform finishes parsing → next file); a platform that rejects the file type or never finishes parsing surfaces as `SEND_FAILED` with the reason. `query` may be empty when ≥1 `--image` is given (image-only ask).
- Client lifetime ≠ task lifetime: a killed/disconnected CLI call leaves the daemon task running and still holding its platform queue slot. Recover with `task list --all`, stop with `task cancel <taskId>`.
- `--model` is **declarative metadata only** — it does not switch the model in the web page; the page's currently selected model is used. Say so if the user expects real model switching.
- `--conversation` URL must belong to the same platform and be a conversation URL (not home/login page), else `INVALID_PARAMS`.
- A task occupies a background session window: text tasks and `--conversation` follow-ups serialize per platform, while independent `--gen-image` tasks use up to 3 slots (text and image tasks run in separate windows and can overlap). Slots share `persist:shared`, so the platform sees several simultaneous sessions on one account — if the site rate-limits or rejects concurrent generations, lower the batch size. UI actions (logout, account switch) can kill running tasks (`AUTH_LOST`/`SESSION_LOST`) — warn the user not to touch those accounts in the app while tasks run.
- Replies and queries are sensitive: quote only what's needed; do not exfiltrate conversation contents to third parties.

## Error codes (top-level `code` field; exit codes 0 ok / 1 failed / 2 bad params)

**Do not trust the exit code alone on Windows installs ≤1.3.1** — the shipped `multideck.cmd` shim swallowed it (`endlocal` reset `ERRORLEVEL`), so every command exited 0. Always branch on the JSON `success`/`code` fields.

| code | meaning | agent action |
|---|---|---|
| `DAEMON_UNAVAILABLE` | app not running / unauthorized | ask user to start MultiDeck; stop retrying |
| `INVALID_PARAMS` | bad/missing args, bad `--conversation` URL, query >100k | fix arguments and retry |
| `PLATFORM_UNKNOWN` | platform has no selectors | pick another id from `platforms` |
| `CAPABILITY_UNSUPPORTED` | e.g. `--research` on non-adapted platform | drop flag or switch platform |
| `AUTH_REQUIRED` | not logged in (cookie says guest on a login-required platform), or login wall/captcha before sending | ask user to log in in the app, then resubmit |
| `PAGE_NOT_READY` | page not ready for an undetermined reason (load fail/slow render) | ask user to check login in app |
| `AUTH_LOST` | session jumped to login wall mid-task | ask user to re-login; resubmit |
| `NOT_BLANK_CONVERSATION` | "new chat" page wasn't blank | retry; if persistent, report bug |
| `SESSION_LOST` | window destroyed / app quit | resubmit after app restart |
| `SEND_FAILED` | prompt injection/submit or `--image` upload failed | retry once; then report |
| `PLATFORM_LIMIT_REACHED` | platform refused image generation (quota/usage limit) | do not retry; wait for quota reset or switch platform |
| `TASK_TIMEOUT` / `QUEUE_TIMEOUT` | hit hard/queue timeout | resubmit with larger `--timeout` |
| `TASK_CANCELLED` | cancelled by caller | — |
| `TASK_NOT_FOUND` | unknown taskId | check `task list --all` |
| `INTERNAL` | uncategorized | report with taskId |
