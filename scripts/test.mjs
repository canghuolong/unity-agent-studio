import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'

// Windows runners can use short names or junctions in TEMP/TMP. macOS can
// expose the same temporary directory as /var and /private/var via TMPDIR.
// Keep fixture paths canonical without weakening the project's link checks.
const temp = realpathSync.native(tmpdir())
const result = spawnSync(process.execPath, [
  '--disable-warning=ExperimentalWarning', '--test', '--test-reporter=spec',
  'plugins/unity-agent-studio/tests/*.test.mjs', 'tests/*.test.mjs'
], {
  cwd: new URL('../', import.meta.url), stdio: 'inherit', windowsHide: true,
  env: {...process.env, TEMP: temp, TMP: temp, TMPDIR: temp}
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
