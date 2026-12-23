import {randomUUID} from 'node:crypto'
import {checkedTasks,workerIds} from './dispatch.mjs'

const step=(role,task,criterion,dependsOn=[])=>({role,task,criterion,dependsOn})
const examples=[
  {id:'pickup',revision:1,name:'拾取反馈制作与联调',tasks:[
    step('art','为「{{目标}}」制作可直接预览的拾取特效，附可运行源码和触发说明。','可预览，特效可重复触发'),
    step('audio','为「{{目标}}」制作可试听的两个原创 WAV 变体，说明时长与差异。','两份 WAV 可解码并能试听'),
    step('code','根据美术与音效交付，为「{{目标}}」给出完整的 Unity 触发代码和接入步骤。','代码说明特效与音效的触发点',['art','audio']),
    step('test','核对「{{目标}}」的特效、声音和接入逻辑，明确实测证据和待确认项。','覆盖重复拾取和资源缺失行为',['art','audio','code'])
  ]},
  {id:'regression',revision:1,name:'缺陷修复与回归',tasks:[
    step('code','复现并定位「{{目标}}」，按本次权限给出最小修复或可审阅补丁。','可复现，能说明修复依据'),
    step('test','按修复内容验证「{{目标}}」，记录边界用例、结果和未验证项。','列出回归证据和剩余风险',['code']),
    step('review','审查「{{目标}}」的修复，检查兼容性、资源引用及回滚方式。','每项发现均能定位或明确说明未验证',['code'])
  ]}
]
const valid=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n&&!/[\x00-\x1f\x7f]/.test(s)
const stale='模板已更新或不存在，请刷新列表'
export function createWorkflows(db){
  db.exec('CREATE TABLE IF NOT EXISTS workflows (project TEXT NOT NULL,id TEXT PRIMARY KEY,revision INTEGER NOT NULL,name TEXT NOT NULL,body TEXT NOT NULL,updated INTEGER NOT NULL,UNIQUE(project,name))')
  const list=db.prepare('SELECT id,name,body,revision,updated FROM workflows WHERE project=? ORDER BY updated DESC')
  const remove=db.prepare('DELETE FROM workflows WHERE project=? AND id=? AND revision=?')
  const update=db.prepare('UPDATE workflows SET name=?,body=?,revision=revision+1,updated=? WHERE project=? AND id=? AND revision=?')
  const insert=db.prepare('INSERT INTO workflows VALUES (?,?,1,?,?,?)')
  return function workflow(action,p,agents){
    const {path,id,revision}=p
    if(!path)throw Error('请先连接项目，再使用工作流模板')
    const items=list.all(path).map(({body,...record})=>({...record,tasks:JSON.parse(body)}))
    if(action==='workflow.list')return {items,examples:structuredClone(examples)}
    const selected=items.find(x=>x.id===id)
    const available=workerIds(agents)
    if(action==='workflow.save'){
      if(id!==undefined&&(!selected||selected.revision!==revision))throw Error(stale)
      if(!valid(p.name,54))throw Error('请输入 1 至 54 字的单行模板名称')
      const name=p.name.trim()
      if(items.some(x=>x.name===name&&x.id!==id))throw Error('名称已存在，请换一个名称或更新原模板')
      if(!Array.isArray(p.tasks))throw Error('请提供步骤')
      // Copy only authored text and dependencies. Never serialize grants,
      // evidence, task references, approvals or the original conversation.
      const tasks=checkedTasks(p.tasks.map(row=>({role:row?.role,task:row?.task,criterion:row?.criterion,dependsOn:row?.dependsOn})),undefined,available)
      const encoded=JSON.stringify(tasks)
      if(selected){
        if(!update.run(name,encoded,Date.now(),path,id,revision).changes)throw Error(stale)
        return {id,revision:revision+1}
      }
      if(items.length>=64)throw Error('已有 64 个模板，请更新或移除旧模板')
      const key=randomUUID()
      insert.run(path,key,name,encoded,Date.now())
      return {id:key,revision:1}
    }
    if(action==='workflow.delete'){
      if(!selected||selected.revision!==revision||!remove.run(path,id,revision).changes)throw Error(stale)
      return {id}
    }
    const source=selected||examples.find(x=>x.id===id)
    if(!source||source.revision!==revision)throw Error(stale)
    if(!valid(p.prompt,300)||Object.keys(p).some(k=>!['path','id','revision','prompt'].includes(k)))throw Error('请输入 1 至 300 字的单行本次目标，套用后再审核权限')
    const prompt=p.prompt.trim()
    const replace=value=>value.replaceAll('{{目标}}',()=>prompt)
    const steps=source.tasks.map(r=>({...r,task:r.task.includes('{{目标}}')?replace(r.task):'本次目标 · '+prompt+'\n'+r.task,criterion:replace(r.criterion)}))
    return {prompt,dispatch:{workflow:{id,revision,name:source.name},phase:'review',version:1,criteria:[],
      summary:'来自「'+source.name+'」 · 请逐项核对本次目标、前置任务与权限。',tasks:checkedTasks(steps,undefined,available)}}
  }
}
