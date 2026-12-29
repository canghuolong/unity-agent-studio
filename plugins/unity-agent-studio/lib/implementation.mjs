// Observe approved targets on disk. Git's index, agent events and patches are
// deliberately not inputs. A missing or incomplete scan is never a zero delta.
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,openSync,opendirSync,readSync,realpathSync,writeFileSync} from 'node:fs'
import {isUtf8} from 'node:buffer'
import {basename,dirname,isAbsolute,join,relative} from 'node:path'
import {digest} from './evidence.mjs'
import {checkTargetPath,outputFor} from './goals.mjs'

const excluded=/^(?:Library|Temp|Logs?|Obj|Builds?|UserSettings|node_modules|__pycache__|MemoryCaptures)$/i
const generated=/\.(?:log|tmp|cache|bak|swp|suo|user|sln|csproj)(?:\.meta)?$|~$/i
const unsafe=part=>!part||part.startsWith('.')||/[\\:\x00-\x1f<>|"?*]|[. ]$/.test(part)
const mate=path=>path.startsWith('Assets/')?(path.endsWith('.meta')?path.slice(0,-5):path+'.meta'):undefined
const missing={exists:false,hash:null}
const stat=file=>lstatSync(file,{throwIfNoEntry:false})
const signature=data=>digest(JSON.stringify(data))
const fingerprint=({project,rootId,entries})=>signature([project,rootId,Object.keys(entries).sort().map(k=>[k,entries[k]])])
function checkStable(before,now){
  if(!now||!['dev','ino','size','mtimeMs','ctimeMs','nlink'].every(k=>before[k]===now[k]))throw Error('文件在扫描时变化')
}

function repoRoot(project){
  for(let dir=project;dir!==dirname(dir);dir=dirname(dir)){
    const marker=stat(join(dir,'.git'))
    if(!marker)continue
    if(marker.isFile()||marker.isDirectory())return dir
    break
  }
  throw Error('未能确认 Git 根目录')
}

function locate(path,project,repo){
  const local=path.startsWith('repo:')?path.slice(5):path
  const parts=local.split('/')
  if(parts.length>48||parts.some(part=>unsafe(part)||excluded.test(part)||generated.test(part)))throw Error('路径越界或属于生成目录')
  const root=local===path?project:repo
  let file=root
  for(const [index,part] of parts.entries()){
    file=join(file,part)
    const info=stat(file)
    if(!info)return join(root,...parts)
    if(info.isSymbolicLink())throw Error('目标路径含链接')
    if(index<parts.length-1&&!info.isDirectory())throw Error('父路径不是目录')
  }
  return file
}

// Open only regular files, never junctions or multiply-linked source files.
// The size cap applies even when a file grows while it is being read.
function inspectFile(file,info,budget){
  if(!info.isFile()||info.nlink!==1)throw Error('无法安全读取文件')
  if(info.size>16*1024*1024||(budget.bytes-=info.size)<0)throw Error('文件读取超过上限')
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0))
  try{
    checkStable(info,fstatSync(fd))
    const data=Buffer.allocUnsafe(info.size)
    let pos=0
    while(pos<data.length){
      const n=readSync(fd,data,pos,data.length-pos)
      if(!n)throw Error('未能完整读取文件')
      pos+=n
    }
    checkStable(info,fstatSync(fd))
    return data
  }finally{closeSync(fd)}
}

// Reuse the same path, descriptor and link checks for a restricted correction.
// A hash alone cannot distinguish a same-content replacement.
export function inspectSource(project,path){
  if(!isAbsolute(project)||relative(project,realpathSync.native(project))||!path.startsWith('Assets/'))throw Error('项目或资源路径无效')
  const file=locate(checkTargetPath(path),project),info=stat(file)
  if(!info||relative(file,realpathSync.native(file)))throw Error('文件缺失或路径已变化')
  const bytes=inspectFile(file,info,{bytes:2*1024*1024})
  if(!bytes.length||bytes.includes(0)||!isUtf8(bytes))throw Error('请核对 UTF-8 源文件及配套文件')
  const {dev,ino}=lstatSync(file,{bigint:true})
  if(Number(dev)!==info.dev||Number(ino)!==info.ino)throw Error('文件已变化')
  return {file,bytes,identity:dev+'-'+ino,hash:digest(bytes)}
}

// A test may be created beside a known assembly definition, never in a new
// directory. Recheck the directory itself, including case-only collisions.
export function testAnchor(project,path,definition,expected){
  if(!/^Assets\/.+\.cs$/.test(path)||!definition.endsWith('.asmdef')||dirname(path)!==dirname(definition))
    throw Error('只能在已核实的测试程序集目录中新增用例。')
  const owner=inspectSource(project,definition)
  const file=locate(checkTargetPath(path),project),folder=dirname(file)
  const info=lstatSync(folder,{bigint:true})
  const anchor={path:definition,hash:owner.hash,identity:owner.identity,folder:info.dev+'-'+info.ino}
  if(!info.isDirectory()||relative(folder,realpathSync.native(folder))||
    expected&&Object.keys(anchor).some(k=>anchor[k]!==expected[k]))throw Error('测试目录或程序集定义已变化。')
  return {file,folder,anchor}
}

export function testDestination(project,path,definition,expected){
  const {file,folder,anchor}=testAnchor(project,path,definition,expected)
  const key=name=>name.normalize('NFC').toLowerCase()
  const name=key(basename(file)),dir=opendirSync(folder)
  try{
    let n=0
    for(let entry;(entry=dir.readSync());){
      if(++n>8192)throw Error('测试目录超出核对范围。')
      const existing=key(entry.name)
      if(existing===name||existing===name+'.meta')throw Error('测试脚本或 .meta 已有占用，未覆盖文件。')
    }
  }finally{dir.closeSync()}
  return {file,anchor}
}

export function createTestSource(project,path,anchor,code){
  const {file}=testDestination(project,path,anchor.path,anchor)
  let fd
  try{
    fd=openSync(file,'wx')
    const info=fstatSync(fd,{bigint:true})
    if(!info.isFile()||info.nlink!==1n||relative(file,realpathSync.native(file)))throw Error()
    writeFileSync(fd,code,'utf8')
    fsyncSync(fd)
    const check=inspectSource(project,path)
    if(check.identity!==info.dev+'-'+info.ino||check.hash!==digest(code))throw Error()
    return {path,identity:check.identity,hash:check.hash}
  }catch{throw Error('未能安全创建测试文件，请核对 '+path+' 和配套 .meta。')}
  finally{if(fd!==undefined)closeSync(fd)}
}

function scan(t,targets,expectedRoot){
  const {path:project}=t
  const ordinary=t.profile?.access==='write'||t.writable&&!t.fullAccess
  if(!project||!isAbsolute(project)||relative(project,realpathSync.native(project)))throw Error('项目路径无效或已变化')
  if(!stat(join(project,'Assets'))?.isDirectory())throw Error('Unity 项目的 Assets 目录已变化')
  if(!targets.some(row=>row.action!=='preserve')&&!outputFor(t.goal,t.role))throw Error('没有本角色的实施目标')
  const repo=targets.some(row=>row.path.startsWith('repo:'))?repoRoot(project):null
  const rootId=signature(repo)
  if(expectedRoot!==undefined&&rootId!==expectedRoot)throw Error('Git 根目录已变化')
  const entries=Object.create(null),budget={left:4096,bytes:128*1024*1024}
  const physical=new Map(),visited=new Set(),checks=new Map(targets.filter(row=>row.absent).map(row=>[row.path,row.absent]))
  function visit(file,path,target,recursive,child=false){
    if(--budget.left<0||path.length>1500||path.split('/').length>48)throw Error('扫描数量或深度超过上限')
    const key=process.platform==='win32'?file.toLowerCase():file
    if(physical.has(key)&&physical.get(key)!==path)throw Error('同一文件对应多项目标路径，请去除别名')
    physical.set(key,path)
    const info=stat(file)
    if(!info&&child)throw Error('扫描时文件已移除')
    if(!info)return
    if(info.isSymbolicLink()||relative(file,realpathSync.native(file)))throw Error('目标路径含链接或别名')
    if(!info.isDirectory()){
      const data=inspectFile(file,info,budget)
      const entry={exists:true,hash:digest(data)}
      if(checks.has(path)&&!data.includes(0)&&isUtf8(data))entry.contains=data.includes(checks.get(path))
      entries[path]=entry
      return
    }
    if(ordinary&&target.action!=='preserve')throw Error('普通写入不允许目录目标')
    if(path.endsWith('.meta'))throw Error('.meta 必须是文件')
    entries[path]={exists:true,hash:null,directory:true}
    if(!recursive||visited.has(path))return
    visited.add(path)
    const dir=opendirSync(file)
    try{
      for(let item;(item=dir.readSync());){
        const name=item.name
        if(name.startsWith('.')||excluded.test(name)||generated.test(name)||
          (target.action==='modify'&&/\.(md|markdown|rst|txt|adoc)(?:\.meta)?$/i.test(name)&&!/(?:^|:)docs\//.test(path))){
          if(--budget.left<0)throw Error('扫描数量超过上限')
          continue
        }
        if(unsafe(name))throw Error('文件名无法安全核对')
        visit(join(file,name),path+'/'+name,target,true,true)
      }
    }finally{dir.closeSync()}
    checkStable(info,stat(file))
  }
  for(const row of targets){
    const {path}=row
    try{
      checkTargetPath(path,row.action==='preserve')
      visit(locate(path,project,repo),path,row,true)
      const pair=mate(path)
      if(pair)visit(locate(pair,project,repo),pair,row,false)
    }catch(error){
      // OS errors can include absolute paths outside the authorized scope.
      throw Error(path+' · '+(error.code?'无法读取目标文件':error.message))
    }
  }
  return {entries,rootId,fingerprint:fingerprint({project,rootId,entries})}
}

const assigned=t=>(t.goal?.targets||[]).filter(row=>row.role===t.role||row.action==='preserve')
const identity=(t,targets)=>({project:t.path,taskId:t.id,batchId:t.parent||t.id,round:t.round||1,role:t.role,scope:signature(targets)})
const matches=(t,record)=>record&&Object.entries(identity(t,assigned(t))).every(([k,v])=>record[k]===v)
export function baseline(t,expectedRoot){
  const targets=assigned(t),record={...identity(t,targets),at:Date.now(),insufficient:false,gaps:[]}
  try{return {...record,...scan(t,targets,expectedRoot)}}
  catch(error){return {...record,insufficient:true,fingerprint:'',gaps:['证据不足 · '+(error.code?'无法读取项目':error.message)]}}
}

export function validBaseline(t,before){
  return !!(matches(t,before)&&before.entries&&before.rootId&&!before.insufficient&&before.fingerprint===fingerprint(before))
}

function differences(targets,before,after){
  const changes=[],violations=[],added=new Map(),deleted=new Map()
  const preserved=targets.filter(row=>row.action==='preserve')
  const edits=targets.filter(row=>row.action!=='preserve')
  for(const path of [...new Set([...Object.keys(before),...Object.keys(after)])].sort()){
    const a=before[path]?.directory?missing:before[path]||missing
    const b=after[path]?.directory?missing:after[path]||missing
    if(a.hash===b.hash)continue
    const change={path,type:!a.exists?'add':!b.exists?'delete':'modify',before:a,after:b,mate:mate(path)}
    // Approval for a .meta file alone never grants a change to its source.
    const covers=p=>p.path===path||path.startsWith(p.path+'/')||path.endsWith('.meta')&&p.path===change.mate
    if(preserved.some(covers)||!edits.some(covers)){
      violations.push(change)
      continue
    }
    changes.push(change)
    if(change.type!=='modify'){
      const map=a.exists?deleted:added,key=a.hash||b.hash
      map.set(key,map.has(key)?null:change)
    }
  }
  // Only unique exact-content moves have an unambiguous old and new path.
  const moves=new Set()
  for(const [hash,destination] of added){
    const source=deleted.get(hash)
    if(!source||!destination)continue
    moves.add(source)
    Object.assign(destination,{type:'rename',from:source.path,before:source.before})
  }
  return {changes:changes.filter(c=>!moves.has(c)),violations,paths:changes.map(c=>c.path)}
}

function inspectTargets(targets,before,after,paths,violations){
  const gaps=new Set(violations.map(c=>'应原样保留 · '+c.path))
  const folders=[...new Set([...Object.keys(before),...Object.keys(after)])]
    .filter(path=>!!before[path]?.directory!==!!after[path]?.directory)
  for(const path of [...paths,...folders]){
    const pair=mate(path)
    if(pair&&!!after[path]!==!!after[pair])gaps.add('资源与 .meta 不成对 · '+(path.endsWith('.meta')?path:pair))
  }
  for(const {path,action,absent} of targets){
    const old=before[path],now=after[path],pair=mate(path)
    const changed=paths.some(p=>p===path||p.startsWith(path+'/')&&!p.endsWith('.meta'))
    if(action==='delete'){
      if(now)gaps.add('尚未删除 · '+path)
      if(pair&&after[pair])gaps.add('尚未删除配套文件 · '+pair)
    }else if(action==='preserve'){
      if(!old||!now)gaps.add('应原样保留 · '+path)
    }else if(!now)gaps.add('缺少目标文件 · '+path)
    else{
      if(!changed&&paths.includes(pair)&&!targets.some(row=>row.path===pair))gaps.add('仅配套文件变化 · '+pair)
      if(action==='add'&&old&&changed)gaps.add('预期新增，原路径已存在 · '+path)
      if(action==='add'&&now.directory&&!Object.keys(after).some(p=>p.startsWith(path+'/')&&!after[p].directory&&!p.endsWith('.meta')))
        gaps.add('目录内缺少新增文件 · '+path)
      if(action==='modify'&&(!old||!changed&&!absent))gaps.add('未按要求修改 · '+path)
      if(absent&&changed&&old?.contains!==true)gaps.add('变更前未确认存在「'+absent+'」，无法证明本次清理 · '+path)
      if(absent&&now.contains!==false)gaps.add('未能确认已清除「'+absent+'」 · '+path)
    }
  }
  return [...gaps]
}

export function finishImplementation(t,before){
  const targets=assigned(t)
  const record={...identity(t,targets),rootId:before?.rootId,startedAt:before?.at,finishedAt:Date.now(),beforeFingerprint:before?.fingerprint,
    fingerprint:'',changes:[],insufficient:true,unnecessary:false}
  if(!validBaseline(t,before))
    return {...record,gaps:before?.gaps?.length?before.gaps:['证据不足 · 执行前基线丢失或不属于本轮任务']}
  const after=baseline(t,before.rootId)
  if(after.insufficient)return {...record,gaps:after.gaps}
  const {changes,paths,violations}=differences(targets,before.entries,after.entries)
  const gaps=inspectTargets(targets,before.entries,after.entries,paths,violations)
  return {...record,changes,violations,gaps,insufficient:false,unnecessary:before.fingerprint===after.fingerprint&&!gaps.length,fingerprint:after.fingerprint}
}

export function checkImplementation(t,record,scans){
  if(!matches(t,record)||!record.beforeFingerprint||!record.fingerprint||!record.rootId||record.insufficient)
    return {stale:false,insufficient:true,gaps:record?.gaps?.length?record.gaps:['证据不足 · 缺少本轮实施记录'],fingerprint:''}
  // One list response often contains the worker, reviewer and several
  // summaries of the same files. Reuse only their live digest, never
  // across requests or when deciding a human approval.
  const key=JSON.stringify([t.path,record.rootId,record.scope,!!t.fullAccess])
  let current=scans?.get(key)
  if(!current){
    const {fingerprint,insufficient,gaps}=baseline(t,record.rootId)
    current={fingerprint,insufficient,gaps}
    scans?.set(key,current)
  }
  const stale=!current.insufficient&&current.fingerprint!==record.fingerprint
  return {stale,insufficient:current.insufficient,fingerprint:current.fingerprint,
    gaps:[...record.gaps,...current.gaps,...(stale?['目标文件已变化，请重新核对并复验']:[])]}
}
