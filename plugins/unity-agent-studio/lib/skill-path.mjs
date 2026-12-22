import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

// Only accept a Codex-discovered skill in a skills folder belonging to this
// project. A Unity project may be below the repository root (or a worktree).
export function projectLocation(cwd, file) {
  try {
    if (!isAbsolute(cwd) || !isAbsolute(file) || !/[/\\]SKILL\.md$/i.test(file)
        || /[\x00-\x1f]/.test(file) || /^[\\/]{2}/.test(file)) return
    const start = resolve(cwd)
    let folder = start, owner, root = start
    while (true) {
      for (const dir of ['.agents', '.codex']) {
        const local = relative(join(folder, dir, 'skills'), file)
        if (!isAbsolute(local) && !local.startsWith('..' + sep) && local.split(sep).length > 1) owner = folder
      }
      const marker = lstatSync(join(folder, '.git'), { throwIfNoEntry: false })
      if (marker?.isFile() || marker?.isDirectory()) { root = folder; break }
      if (dirname(folder) === folder) break
      folder = dirname(folder)
    }
    if (!owner || (root === start && owner !== start)) return
    const rel = relative(root, file)
    if (isAbsolute(rel) || rel.startsWith('..' + sep) || rel.includes(':')) return
    // Reject junctions and symlinks as well as redirected files. The selected
    // root itself was canonicalized by inspectProject.
    if (!lstatSync(file).isFile() || relative(realpathSync.native(file), file)) return
    return rel.split(sep).join('/')
  } catch { return }
}
