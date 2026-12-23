import { realpathSync } from 'node:fs'
import { basename, dirname, relative } from 'node:path'
import { resolveSources } from './markdown.mjs'

// Match explicit local references, never the suffix of a URL or a parent path.
// No directory scans, recursive imports, scripts or arbitrary path arguments.
const reference = /(?:^|[\s(\x60"'“])(?:\.\/)?((?:GUIDE|CHECKLIST|catalog|references\/[\p{L}\p{N}_-]{1,96})\.md)(?=$|[\s)\x60"'”,，。;；]|[.!?](?:\s|$))/giu
const sensitive = /(?:^|[\/_-])(?:private|secrets?|credentials?|passwords?|tokens?|api[_-]?keys?|SKILL)(?:[._-]|$)/i

// Snapshot only after the app-server confirms the exact selected SKILL.md files.
// Reuse the Markdown reader's path, link, opened-file, UTF-8 and size checks.
export function skillReferences(skills, clean) {
  const files = new Map(), list = []
  let attempts = 0, skipped = false
  for (const [index, skill] of skills.entries()) {
    const root = dirname(skill.path)
    let instructions
    try {
      if (relative(realpathSync.native(root),root)) throw new Error()
      instructions = resolveSources(root,[basename(skill.path)])[0].text
    } catch {
      skipped = true
      continue
    }
    const seen = new Set()
    for (const [,source] of instructions.matchAll(reference)) {
      if (seen.has(source)) continue
      seen.add(source)
      if (++attempts > 16) { skipped = true; break }
      try {
        if (sensitive.test(source) || clean(source)!==source) throw new Error()
        const text = clean(resolveSources(root,[source])[0].text)
        const id = 's'+(files.size+1)
        const ref = {id,skill:skill.name,position:index+1,source}
        const file = {...ref,text}
        if (JSON.stringify(file).length > 64000) throw new Error()
        files.set(id,file)
        list.push({...ref,text:text.slice(0,300),truncated:text.length>300})
      } catch {
        skipped = true
      }
    }
  }
  return {list,skipped,read:({id})=>files.get(id)}
}
