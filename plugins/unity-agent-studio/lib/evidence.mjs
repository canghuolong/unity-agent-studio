import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

export const digest=value=>createHash('sha256').update(value).digest('hex')

// Track only files reported by a writable run, never a path supplied via an
// evidence upload or by a model tool. Do not store source bytes in the report.
function checkedBytes(root,name,budget) {
  const limit=8*1024*1024
  const parts=name.split('/')
  const path=join(root,...parts)
  for(let i=0;i<parts.length;i++){
    const info=lstatSync(join(root,...parts.slice(0,i+1)),{throwIfNoEntry:false})
    if(!info)return
    if(info.isSymbolicLink() || (i<parts.length-1?!info.isDirectory():!info.isFile()||info.nlink!==1))
      throw Error('文件无法跟踪')
    if(i===parts.length-1) {
      if(info.size>limit||info.size>budget.left)throw Error('文件超过校验上限')
      budget.left-=info.size
    }
  }
  if(relative(path,realpathSync.native(path)))throw Error('文件路径已改变')
  const bytes=readFileSync(path)
  if(bytes.length>limit)throw Error('文件超过校验上限')
  return bytes
}
function fingerprint(root,name,budget) {
  const bytes=checkedBytes(root,name,budget)
  return bytes?digest(bytes):'deleted'
}

// The name and hash must come from the completed writer's verified record.
// A new file at the same name must never be substituted for that delivery.
export function trackedSource(root,{path,hash},budget){
  if(!root||hash==='deleted'||!/^Assets\//.test(path)||!/[.](?:cs|shader|hlsl|cginc|compute|js|mjs|ts|html?|css|txt|md|uxml|uss)$/i.test(path)||
    path.split('/').some(p=>!p||p.startsWith('.')||/[\\:\x00-\x1f]/.test(p)))return
  try{
    const bytes=checkedBytes(root,path,budget)
    if(bytes&&digest(bytes)===hash&&!bytes.includes(0))return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  }catch{} // Non-text, removed, or outside the bounded set. Keep the hash only.
}
export function trackFiles(root,files) {
  const budget={left:32*1024*1024},tracked=[],seen=new Set()
  let skipped=0
  for(const file of files){
    if(!root||typeof file!=='string'||!file||file.length>1500){skipped++;continue}
    const path=(isAbsolute(file)?relative(root,file):file).replaceAll('\\','/')
    if(!/^(Assets|Packages|ProjectSettings)\//.test(path)||path.split('/').some(s=>
      !s||s.startsWith('.')||/[\x00-\x1f:<>|"?*]|[. ]$/.test(s))) {skipped++;continue}
    if(seen.has(path))continue
    seen.add(path)
    if(tracked.length>=32){skipped++;continue}
    try{
      const row={path,hash:fingerprint(root,path,budget)}
      tracked.push(row)
      // A .meta change matters even when the asset itself did not change.
      if(path.startsWith('Assets/')){
        const mate=path.endsWith('.meta')?path.slice(0,-5):path+'.meta'
        row.mateHash=fingerprint(root,mate,budget)
        row.mate=mate
      }
    }catch{skipped++}
  }
  return {tracked,skipped}
}
export function changedFiles(path,tracked){
  const budget={left:32*1024*1024}
  return tracked.filter(f=>{
    try{return fingerprint(path,f.path,budget)!==f.hash||!!f.mate&&fingerprint(path,f.mate,budget)!==f.mateHash}catch{return true}
  }).map(f=>f.path)
}

// Only accept the aggregate counters of a Unity/NUnit 3 test-run. No shell,
// external entities, XML rendering or per-test output is used.
export function nunitSummary(bytes){
  const invalid=()=>{throw Error('请提供包含完整 test-run 统计的 Unity Test Framework / NUnit 3 XML')}
  const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim().replace(/^<\?xml\s[^?]*\?>\s*/,'')
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))invalid()
  const top=/^<test-run\s+([^>]{1,8192})>/.exec(xml)
  if(!top||!(/<\/test-run>$/.test(xml)||xml===top[0]&&top[1].endsWith('/')))invalid()
  const attrs=Object.create(null)
  const header=top[1].replace(/\/\s*$/,'').trim()
  const token=/([-\w:]+)\s*=\s*("[^"]*"|'[^']*')(\s+|$)/y
  let pos=0
  while(pos<header.length){
    token.lastIndex=pos
    const field=token.exec(header)
    if(!field||Object.hasOwn(attrs,field[1]))invalid()
    attrs[field[1]]=field[2].slice(1,-1)
    pos=token.lastIndex
  }
  const counts={}
  for(const k of ['total','passed','failed','skipped','inconclusive']){
    if(!/^\d{1,9}$/.test(attrs[k]))invalid()
    counts[k]=Number(attrs[k])
  }
  const {total,passed,failed,skipped,inconclusive}=counts
  if(!total||total!==passed+failed+skipped+inconclusive)invalid()
  return {...counts,passedAll:passed===total&&attrs.result==='Passed'}
}
export function parseAttachment({kind,base64}){
  if(typeof base64!=='string'||!base64||base64.length>232000||!/^[\w+/]+={0,2}$/.test(base64))throw Error('证据文件无效或过大')
  const bytes=Buffer.from(base64,'base64')
  if(bytes.length>170*1024||bytes.toString('base64')!==base64)throw Error('单个附件不能超过 170 KiB')
  const meta={id:randomUUID(),kind,bytes:bytes.length,sha256:digest(bytes)}
  if(kind==='nunit'){
    meta.mime='application/xml'
    meta.summary=nunitSummary(bytes)
  } else if(kind==='image'){
    if(bytes.length>=45 && bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
      bytes.toString('ascii',12,16)==='IHDR'&&bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND'&&
      bytes.readUInt32BE(16)*bytes.readUInt32BE(20)<=16000000)meta.mime='image/png'
    else if(bytes.length>32&&bytes.readUInt16BE(0)===0xffd8&&bytes.readUInt16BE(bytes.length-2)===0xffd9)meta.mime='image/jpeg'
    else throw Error('仅支持有效的 PNG 或 JPEG 截图')
  } else throw Error('证据类型无效')
  return {meta,bytes}
}
