// Shared by the composer and the authoritative check at dispatch time.
export const taskLimit=3

export function schedulingIssue(busy,{selected,team,writable,fullAccess},parallel){
  if(!busy.length)return ''
  if(team||busy.some(t=>t.team))return '工作区忙，团队协作需要独占工作区，请等待当前任务结束。'
  if(busy.some(t=>selected.includes(t.role)))return '当前角色忙，每个角色一次只能执行一项任务。'
  // A lead coordinating approved workers holds its role without a model turn.
  busy=busy.filter(t=>(t.dispatchPhase||t.dispatch?.phase)!=='executing')
  if(!busy.length)return ''
  if(busy.length+selected.length>taskLimit)return '当前工作区忙，最多同时运行 '+taskLimit+' 个角色，双人审图占两个名额。'
  if((writable&&!fullAccess)||busy.some(t=>t.writable&&!t.fullAccess))
    return '工作区忙，普通写入任务需要独占工作区，请等待当前任务结束。'
  if(!parallel&&(fullAccess||busy.some(t=>t.fullAccess)))
    return '工作区忙，可开启「完全权限并行」与其他角色同时执行，或等待当前任务结束。'
  return ''
}

// Compare names only. Never access a path taken from a prompt or an event.
export const targetLimit=200
const slash=value=>value.replaceAll('\\','/').normalize('NFC')
export function addTargets(targets,paths,root){
  const prefix=slash(root||'').replace(/\/+$/,'')+'/'
  for(const path of paths){
    if(targets.size>=targetLimit)break
    if(typeof path!=='string'||!path||path.length>1500||/[\x00-\x1f]/.test(path))continue
    let name=slash(path.trim())
    if(name.toLowerCase().startsWith(prefix.toLowerCase()))name=name.slice(prefix.length)
    if(/^(?:\/|[a-z]+:)/i.test(name))continue
    const parts=name.split('/').filter(x=>x&&x!=='.')
    if(!parts.length||parts.includes('..'))continue
    name=parts.join('/')
    // A Unity asset and its importer metadata need to be reviewed together.
    if(/^Assets\//i.test(name))name=name.replace(/\.meta$/i,'')
    const key=name.toLowerCase()
    if(!targets.has(key))targets.set(key,name)
  }
  return targets
}

export function promptTargets(text,root){
  const paths=[]
  // Quoted paths can contain spaces. Recognise Unity paths next to Chinese text.
  for(const token of text.matchAll(/[\x60"'“‘]([^\x60"'”’\n\r]+)[\x60"'”’]|[^\s\x60"'“”‘’。；，、！？：（）【】()<>,;!?\[\]{}|]+/gu)){
    let path=token[1]||token[0].replace(/[.]+$/,'')
    if(!token[1])path=path
      .replace(/^[^\\/.:]*\p{Script=Han}(?=(?:Assets|Packages|ProjectSettings)[\\/])/iu,'')
      .replace(/(\.[a-zA-Z0-9_-]{1,24})\p{Script=Han}[^.\\/]*$/u,'$1')
    if(/^v?\d+(?:\.\d+)+(?:[abfp]\d+)?$/i.test(path))continue
    if(/\.[a-zA-Z0-9_-]{1,24}$/.test(path))paths.push(path)
  }
  return addTargets(new Map(),paths,root)
}

// Diff-only notifications are a hint, never proof of a completed file write.
export function diffPaths(diff){
  const paths=[]
  for(const header of diff.matchAll(/^--- (?:a\/([^\r\n\t]+)|\/dev\/null)\r?\n\+\+\+ (?:b\/([^\r\n\t]+)|\/dev\/null)/gm)){
    if(header[1])paths.push(header[1])
    if(header[2])paths.push(header[2])
    if(paths.length>=400)break
  }
  return paths
}
