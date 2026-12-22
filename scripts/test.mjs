import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'

// macOS can expose the same temporary directory as /var and /private/var.
// Keep fixture paths canonical without weakening the project's link checks.
const result = spawnSync(process.execPath, [
  '--disable-warning=ExperimentalWarning', '--test', '--test-reporter=spec',
  'plugins/unity-agent-studio/tests/*.test.mjs', 'tests/*.test.mjs'
], {
  cwd: new URL('../', import.meta.url), stdio: 'inherit', windowsHide: true,
  env: {...process.env, TMPDIR: realpathSync.native(tmpdir())}
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
