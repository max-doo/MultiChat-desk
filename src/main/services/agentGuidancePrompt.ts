/**
 * Static tool-usage guidance appended to every agent system prompt. Kept
 * separate from shellEnvironmentPrompt (which carries fresh per-turn facts):
 * these are stable behavioral rules that must not drift with the environment.
 *
 * Reading guidance exists because truncated reads used to cascade into
 * measure-then-slice PowerShell loops; `read` output is exempt from the
 * compression hard cap, so the cheapest correct path is always the read tool
 * itself. Keep this short — one line per rule, no restating tool schemas.
 */
export function fileReadingGuidancePrompt(): string {
  return (
    '<file-reading-strategy>\n' +
    'Prefer the read tool for file contents; its output is never truncated when produced, so a file under ' +
    'its own size limit arrives complete in one call. If read reports truncation, continue with the exact ' +
    'offset it prints until the file is finished — never guess offsets, never probe file length first, and ' +
    'never reassemble content with shell array slicing.\n' +
    'When you only need specific parts of a large file, locate them first with the command tool (rg on any ' +
    'platform when available, otherwise grep or findstr), then read just those ranges with offset/limit. Read a file end-to-end ' +
    'only when the task actually requires its full content.\n' +
    'The context-compression archive directory holds complete copies of oversized outputs for recovery. ' +
    'For file content always prefer re-reading the source file; use archive copies only to recover command ' +
    'output that cannot simply be re-run, and read them with offset/limit like any other file.\n' +
    '</file-reading-strategy>'
  )
}
