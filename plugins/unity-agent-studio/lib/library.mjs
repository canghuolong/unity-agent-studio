import {randomUUID} from 'node:crypto'

const stale='提示词或收藏已更新，请刷新列表后重试'
const fields={
  'library.list':[],
  'library.save':['revision','id','title','category','body'],
  'library.delete':['revision','id'],
  'library.favorite':['revision','kind','id','enabled'],
  'library.move':['revision','kind','id','delta']
}
const line=(text,max)=>typeof text==='string'&&text.length<=max&&!/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text)
const validId=id=>typeof id==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,127}$/u.test(id)&&
  !['constructor','prototype'].includes(id)

function changePrompt(action,p,data){
  const {id,title,category='',body}=p
  const {prompts,favorites}=data
  const index=prompts.findIndex(x=>x.id===id)
  if(action==='library.delete'){
    if(index<0)throw Error('找不到此提示词，请刷新列表')
    prompts.splice(index,1)
    data.favorites=favorites.filter(x=>x.kind!=='prompt'||x.id!==id)
    return
  }
  if(id!==undefined&&index<0)throw Error('找不到此提示词，请刷新列表')
  if(!line(title,60)||!title.trim())throw Error('请输入 1 至 60 字的单行标题')
  if(!line(category,24))throw Error('分类请填写 24 字以内的单行文字')
  if(typeof body!=='string'||!body.trim()||body.length>4600||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(body))
    throw Error('请输入 1 至 4600 字的提示词正文')
  if(index<0&&prompts.length>=100)throw Error('已保存 100 条提示词，请先删除旧条目')
  const updated=Math.max(Date.now(),(prompts[0]?.updated||0)+1)
  if(index>=0)prompts.splice(index,1)
  prompts.unshift({id:id??randomUUID(),title:title.trim(),category:category.trim(),body,updated})
}

function changeFavorite(action,p,{prompts,favorites}){
  const {kind,id,enabled,delta}=p
  if(!['role','specialty','workflow','skill','prompt'].includes(kind)||!validId(id))throw Error('收藏类型或标识无效')
  if(kind==='prompt'&&!prompts.some(x=>x.id===id))throw Error('找不到此提示词，请刷新列表')
  const index=favorites.findIndex(x=>x.kind===kind&&x.id===id)
  if(action==='library.move'){
    if(![1,-1].includes(delta)||index<0||!favorites[index+delta])throw Error('无法移动此收藏，请核对位置')
    const [item]=favorites.splice(index,1)
    favorites.splice(index+delta,0,item)
    return true
  }
  if(typeof enabled!=='boolean')throw Error('请指定收藏状态')
  if(enabled===(index>=0))return false
  if(enabled){
    if(favorites.length>=100)throw Error('已收藏 100 项，请先取消部分收藏')
    favorites.unshift({kind,id})
  }else favorites.splice(index,1)
  return true
}

// One bounded snapshot per project keeps prompt deletion and its matching
// favorite removal atomic. A stale tab cannot overwrite either collection.
export function createLibrary(db){
  db.exec('CREATE TABLE IF NOT EXISTS studio_library(project TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL)')
  const read=db.prepare('SELECT revision,body FROM studio_library WHERE project=?')
  const insert=db.prepare('INSERT INTO studio_library(project,revision,body) VALUES(?,1,?) ON CONFLICT(project) DO NOTHING')
  const update=db.prepare('UPDATE studio_library SET revision=revision+1,body=? WHERE project=? AND revision=?')
  return function library(action,p){
    if(Array.isArray(p)||Object.keys(p).some(k=>k!=='path'&&!fields[action].includes(k)))throw Error('提示词或收藏参数无效')
    const row=read.get(p.path)
    const revision=row?.revision??0
    const data=row?JSON.parse(row.body):{prompts:[],favorites:[]}
    if(action==='library.list')return {revision,...data}
    if(p.revision!==revision)throw Error(stale)
    if(action==='library.save'||action==='library.delete')changePrompt(action,p,data)
    else if(!changeFavorite(action,p,data))return {revision,...data}
    const body=JSON.stringify(data)
    const write=row?update.run(body,p.path,revision):insert.run(p.path,body)
    if(!write.changes)throw Error(stale)
    return {revision:revision+1,...data}
  }
}
