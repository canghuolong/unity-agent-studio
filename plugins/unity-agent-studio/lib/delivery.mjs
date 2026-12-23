import {memberOf} from './rework.mjs'
import {digest,changedFiles,trackedSource} from './evidence.mjs'
import {sourceBlocks} from './handoff.mjs'
import {nameOf} from './dispatch.mjs'
import {checkLinks,unityEvidence} from './references.mjs'

const roles=['art','audio','code']
const base=path=>path.split('/').at(-1)
const fingerprint=picks=>digest(JSON.stringify(picks.map(p=>p.key)))
const keyOf=p=>digest(JSON.stringify([p.role,p.taskId,p.edition,p.source,p.path,p.name,p.sha256]))
const extensions={art:/\.(?:html?|shader|hlsl|vfx|prefab|png|jpe?g|svg|fbx|anim)$/i,
  code:/\.(?:cs|lua|js|mjs|ts|shader|hlsl|cginc|compute|uxml|uss)$/i}

function blocks(child){
  const {role,result}=child
  if(/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(result)&&/<\/html\s*>\s*$/i.test(result))
    return [{source:role+'.result',name:'HTML 交付',sha256:digest(result),kind:'html'}]
  const values=[]
  let cursor=0
  for(const {id,name,lang,code} of sourceBlocks(role,result)){
    const index=result.indexOf(code,cursor)
    const heading=result.slice(Math.max(cursor,index-320),index)
    cursor=index+code.length
    const html=/^html?$/i.test(lang)
    if(html&&!/<\/(?:html|canvas|svg|script|style|div|main|body)\s*>\s*$/i.test(code))continue
    if(!html&&!/^(?:csharp|cs|c#|shader|hlsl|cginc|glsl|python|py|js|jsx|javascript|ts|typescript|lua|css|cpp|c)$/i.test(lang))continue
    // Use a filename only when it occurs in the delivery. A class name
    // alone is not proof of a saved Unity asset or its on-disk filename.
    const names=heading.match(/[\p{L}\p{N}_.-]{1,110}\.(?:html?|cs|lua|js|ts|shader|hlsl|cginc|css|cpp|py)\b/giu)
    const file=names?.at(-1)
    const named=file&&(html?/\.html?$/i.test(file):extensions.code.test(file)||/\.(?:css|cpp|py)$/i.test(file))
    values.push({source:id,name:named?file:name,kind:html?'html':'source',sha256:digest(code),named,bytes:Buffer.byteLength(code)})
  }
  // Prefer a named full source over tiny API usage examples in the same answer.
  const main=values.some(v=>v.named)
  return values.filter(v=>!main||v.named||v.kind==='html'||v.bytes>=512).map(({named,bytes,...v})=>v)
}

function readPicks(keys,options){
  if(!Array.isArray(keys)||keys.length>roles.length||keys.some(k=>typeof k!=='string'||k.length!==64))
    throw Error('最终版本选项无效')
  const picks=options.filter(p=>keys.includes(p.key))
  if(picks.length!==keys.length||new Set(picks.map(p=>p.role)).size!==keys.length)
    throw Error('请为每个角色选择一份本次派发中可核对的交付')
  return picks
}

// All source IDs, edition numbers, filenames and content hashes come from
// archived approved tasks. No client-supplied path or source is opened.
export function createDeliveries({db,detail,versions,getSound}){
  const lookup=db.prepare('SELECT body FROM acceptance WHERE task=?')
  const file=db.prepare('SELECT content FROM review_files WHERE task=? AND id=?')
  const read=id=>JSON.parse(lookup.get(id)?.body||'{}')
  function index(root){
    const {items}=versions(root.id)
    const options=[],warnings=new Set(),members=new Map(),seen=new Set()
    const active=new Set(root.dispatch.tasks.map(r=>r.id))
    const budget={left:32*1024*1024}
    // Stop at this edition. An old report must not see a future delivery.
    for(const item of items){
      if(item.status!=='done')continue
      const owner=item.id===root.id?root:detail(item.id)
      if(owner.dispatch.phase!=='complete')continue
      for(const row of owner.dispatch.tasks){
        if(row.status!=='done'||seen.has(row.id)||!roles.includes(row.role)&&row.role!=='test')continue
        seen.add(row.id)
        const role=row.role
        try{
          const child=memberOf(owner,row,detail)
          if(child.path!==root.path||child.id!==row.id)throw Error()
          const manifests=[owner.handoff?.items||[]]
          if(active.has(child.id)&&owner.id!==root.id){
            const retained=root.dispatch.tasks.find(r=>r.id===child.id)
            if(retained.role!==role||memberOf(root,retained,detail).id!==child.id)throw Error()
            manifests.push(root.handoff?.items||[])
          }
          const manifest=manifests.flat()
          const resultHash=digest(child.result)
          if(manifest.some(f=>f.id===role+'.result'&&f.sha256!==resultHash))throw Error()
          const evidence=read(child.id)
          const entry={child,evidence,owner,texts:[{where:nameOf(role)+'交付',body:child.result}]}
          members.set(child.id,entry)
          function add(data){
            if(data.kind!=='file'&&manifest.some(x=>x.id===data.source&&x.sha256!==data.sha256))throw Error()
            const pick={role,taskId:child.id,edition:item.edition,...data}
            options.push({...pick,key:keyOf(pick)})
          }
          if(role==='audio'){
            for(const [i,clip] of (child.audio||[]).entries()){
              try{
                if(child.audioSource&&child.audioSource!==child.id)throw Error()
                getSound(child,i)
                add({name:clip.name,sha256:clip.sha256,source:'audio.wav.'+(i+1),kind:'wav',clipIndex:i,
                  durationMs:clip.spec.durationMs,refined:!!clip.refinement})
              }catch{warnings.add('第 '+item.edition+' 版音效 '+(i+1)+' 不存在或校验失败')}
            }
            continue
          }
          if(role!=='test')for(const value of blocks(child))add(value)
          if(!child.writable||!child.path)continue
          const tracked=evidence.tracked||[]
          const changed=new Set(changedFiles(child.path,tracked))
          for(const [i,f] of tracked.entries()){
            if(!f.path.startsWith('Assets/')||f.hash==='deleted'||f.path.endsWith('.meta'))continue
            if(changed.has(f.path)){
              if(active.has(child.id))warnings.add(f.path+' 已变化，跳过核对')
              continue
            }
            if(extensions[role]?.test(f.path))add({source:role+'.file.'+(i+1),kind:'file',name:base(f.path),path:f.path,sha256:f.hash})
            if((role==='code'||role==='test')&&/\.(?:cs|js|lua|ts|md|txt|uxml)$/i.test(f.path)){
              const body=trackedSource(child.path,f,budget)
              if(body!==undefined)entry.texts.push({where:f.path,body})
              else warnings.add(f.path+' 无法读取或超过核对上限')
            }
          }
        }catch{warnings.add('第 '+item.edition+' 版'+nameOf(role)+'交付归属或内容无法核对')}
      }
      if(item.id===root.id)break
    }
    const order=p=>roles.indexOf(p.role)*2+Number(!active.has(p.taskId))
    options.sort((a,b)=>order(a)-order(b)||b.edition-a.edition)
    const suggested=roles.flatMap(role=>{
      const list=options.filter(p=>p.role===role&&active.has(p.taskId))
      return list.length===1?list:[]
    })
    return {options,members,suggested,warnings}
  }

  function inspect(t,record,keys){
    const {options,members,suggested,warnings}=index(t)
    const saved=record.selection?.picks||[]
    const missing=saved.filter(p=>!options.some(o=>o.key===p.key))
    const picks=keys!==undefined?readPicks(keys,options):
      saved.length?options.filter(p=>saved.some(s=>s.key===p.key)):suggested
    const hash=fingerprint(picks)
    const confirmed=!!saved.length&&record.selection.hash===hash&&!missing.length
    const failed=missing.map(p=>'最终选定的 '+p.name+' 已无法核对，请重新选定')
    for(const warn of failed)warnings.add(warn)
    function reports(task,r){
      const texts=[]
      for(const [i,f] of (r.files||[]).entries()){
        if(f.kind!=='nunit')continue
        const bytes=file.get(task.id,f.id)?.content
        if(!bytes||digest(bytes)!==f.sha256){
          warnings.add(nameOf(task.role)+' NUnit 附件 '+(i+1)+' 校验失败')
          continue
        }
        texts.push({fileId:f.id,where:nameOf(task.role)+' NUnit 附件 '+(i+1),body:Buffer.from(bytes).toString('utf8'),report:true})
      }
      return texts
    }
    const manual=reports(t,record)
    const historical=picks.filter(p=>!t.dispatch.tasks.some(r=>r.id===p.taskId&&r.role===p.role)).map(p=>p.role)
    const unreliable=!!(record.dispatchIssues?.length||record.stale?.length||failed.length||warnings.size)
    const result=checkLinks({t,options,picks,members,manual,reports,failed,unreliable})
    const unity=unityEvidence(record.files,confirmed&&!record.stale?.length?record.selection:null,manual)
    return {options,suggested,picks,hash,confirmed,historical,failed,warnings:[...warnings],unity,...result}
  }
  function select(t,record,p){
    if(p.version!==record.version)throw Error('验收记录已变更，请刷新后再提交')
    if(Object.keys(p).some(k=>!['path','id','version','keys','confirmed'].includes(k))||!Array.isArray(p.keys))
      throw Error('最终版本参数无效')
    const result=inspect(t,record,p.keys)
    if(versions(t.id).latestId!==t.id)throw Error('请在最新完成的派发中选定最终版本')
    if(p.confirmed!==true)throw Error('请明确确认最终版本')
    if(result.confirmed||!result.picks.length&&!record.selection)throw Error('请先更改选定版本')
    if(record.selection)record.selectionHistory=[...(record.selectionHistory||[]),record.selection].slice(-30)
    if(result.picks.length)record.selection={picks:result.picks,at:Date.now(),since:record.version+1,hash:result.hash}
    else delete record.selection
    record.verdict='pending'
    record.items=[]
  }
  function source(id){
    const {selection,selectionHistory,version}=read(id)
    return selection||selectionHistory?{selection,deliveryVersion:version}:{}
  }
  function carry(t,rows,{recheck=false}={}){
    const {selection}=source(t.id)
    if(!selection)return
    const picks=selection.picks.filter(p=>recheck||rows.some(r=>r.role===p.role&&r.id===p.taskId))
    if(!picks.length)return
    const sourcePicks=readPicks(picks.map(p=>p.key),index(t).options)
    return {picks:sourcePicks,at:selection.at,since:0,hash:fingerprint(sourcePicks),from:t.id}
  }
  return {inspect,select,source,carry}
}
