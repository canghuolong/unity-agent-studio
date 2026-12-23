import {digest,trackedSource} from './evidence.mjs'
import {codeBlocks} from './handoff.mjs'
import {nameOf} from './dispatch.mjs'

const documentStart=/^\s*(?:<!doctype\s+html\b|<html\b)/i
const documentEnd=/<\/html\s*>\s*$/i

// Read only completed deliveries in the selected project. A new summary owns
// no workers of its own. Its immutable approved rows point to the first batch.
function* members(db,t,warn){
  if(t.role!=='lead')return
  const plan=t.dispatch
  if(plan?.phase==='complete'&&plan.approvedAt){
    const find=db.prepare('SELECT body FROM tasks WHERE project=? AND id=?')
    for(const row of plan.tasks){
      if(row.status!=='done')continue
      const record=find.get(t.path,row.id)
      const child=record&&JSON.parse(record.body)
      if(!child?.dispatched||child.id!==row.id||child.path!==t.path||child.status!=='done'||
        child.parent!==(row.sourceParent||plan.originId||t.id)||child.role!==row.role){
        warn(nameOf(row.role)+'交付归属无法核对，已跳过')
        continue
      }
      const ref=t.handoff?.items?.find(x=>x.id===child.role+'.result')
      if(ref&&digest(child.result)!==ref.sha256){
        warn(nameOf(row.role)+'交付内容已变化，已跳过')
        continue
      }
      yield child
    }
  }else if(t.team){
    const rows=db.prepare("SELECT body FROM tasks WHERE project=? AND json_extract(body,'$.parent')=? ORDER BY rowid")
    for(const row of rows.iterate(t.path,t.id)){
      const child=JSON.parse(row.body)
      if(!child.dispatched&&child.path===t.path&&child.status==='done')yield child
    }
  }
}

// No client-supplied file name, HTML or child ID. Source is returned only
// to the review pane, never to task polling, the model or the saved verdict.
export function reviewPreviews(db,t,lookup){
  const effects=[],issues=new Set(),seen=new Set()
  const warn=message=>issues.add(message)
  const reads={left:8*1024*1024}
  let left=2*1024*1024
  function add(task,html,file){
    const bytes=Buffer.byteLength(html)
    if(effects.length>=8||bytes>left){
      warn('预览上限为 8 份、合计 2 MiB。超过上限的内容已整份跳过。')
      return
    }
    // HTML5 permits omitting the outer html/body tags. Never repair a
    // cut-off script or document to make it appear previewable.
    const whole=/<html\b/i.test(html)
    const complete=whole?documentEnd.test(html):/<\/(?:canvas|svg|script|style|div|main|body)\s*>\s*$/i.test(html)
    if(!complete||html.includes('\0')){
      warn(nameOf(task.role)+'交付的 HTML 不完整，已跳过')
      return
    }
    const sha256=digest(html)
    if(seen.has(sha256))return
    seen.add(sha256)
    left-=bytes
    const title=html.match(/<title\b[^>]*>([^<]{1,180})<\/title\s*>/i)?.[1].trim()
    effects.push({title:title||file?.split('/').pop()||'特效 '+(effects.length+1),role:task.role,sha256,bytes,html})
  }
  function collect(task){
    const body=task.result||''
    if(documentStart.test(body))add(task,body)
    else for(const {lang,code} of codeBlocks(body)){
      const isHTML=/^html?$/i.test(lang)||(!lang&&code&&documentStart.test(code))
      if(!isHTML)continue
      if(code)add(task,code)
      else warn(nameOf(task.role)+'交付的 HTML 不完整，已跳过')
    }
    if(!task.writable||!task.path)return
    const saved=lookup.get(task.id)
    if(!saved)return
    for(const file of JSON.parse(saved.body).tracked){
      if(!/^Assets\/.+\.html?$/i.test(file.path)||file.hash==='deleted')continue
      const html=trackedSource(task.path,file,reads)
      if(html)add(task,html,file.path)
      else warn(file.path+' 已变化、过大或校验失败，已跳过')
    }
  }
  for(const child of members(db,t,warn))collect(child)
  collect(t)
  return {effects,warnings:[...issues]}
}
