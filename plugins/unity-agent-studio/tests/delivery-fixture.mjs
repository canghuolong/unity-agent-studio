import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const tasks=['art','audio','code','test'].map((role,i)=>({role,task:'制作 '+role,criterion:'核对 '+role,
  dependsOn:i===2?['art','audio']:i===3?['art','audio','code']:[]}))
const reviews=tasks.map(({role})=>({role,decision:'pass',evidence:'已交付'}))
const art='<!doctype html><html><body>晶体</body></html>\n'
const code=name=>'CrystalPickupFx.cs\n~~~cs\nclass CrystalPickupFx {\n  [Tooltip("推荐 '+name+'")]\n}\n~~~\n'
const row=(root,role)=>root.dispatch.tasks.find(r=>r.role===role)

export async function fixture(t,options={}){
  const calls=[],clips=[]
  const w=workspace(t,{...options,run:async req=>{
    if(req.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'水晶',tasks})}
    if(req.outputSchema?.properties.reviews){
      calls.push({role:'lead',prompt:req.prompt})
      return {result:JSON.stringify({summary:'复核结果',reviews})}
    }
    const role=req.prompt.split('\n用户任务\n').at(-1).split('制作 ')[1]?.split('\n')[0]
    calls.push({role,prompt:req.prompt})
    if(role==='art')return {result:'CrystalPickup.html\n~~~html\n'+art+'~~~'}
    if(role==='audio'){
      const n=clips.length?1:2
      for(let i=0;i<n;i++)clips.push(await req.renderSound({preset:'magic',durationMs:350+clips.length,seed:10+i,pitch:1,level:45}))
      return {result:'音效交付'}
    }
    if(role==='code'&&options.writeSource)return options.writeSource(req,clips)
    if(role==='code')return {result:options.code?.(clips)||code(clips.length===2?clips[0].name:clips.at(-1).name)}
    if(role==='test')return {result:options.test?.(clips)||'对照 CrystalPickup.html 和 CrystalPickupFx.cs\n已检查 '+(clips.length===2?clips[1].name:clips.at(-1).name)+'，Unity 尚未实测'}
    throw Error('unexpected worker')
  }})
  await w.open(w.a)
  const send=(action,p={})=>w.send(action,{path:w.a,...p})
  if(options.writeSource){
    const config=(await send('agents',{scope:'project'})).profiles.code
    await send('agent.save',{scope:'project',role:'code',revision:config.revision,config:{...config,access:'write'}})
  }
  const plan=await w.done(await send('start',{role:'lead',prompt:'水晶拾取',plan:true}))
  async function grant(root,tasks){
    const state=await send('state')
    return {id:root.id,version:root.dispatch.version,tasks,approved:true,contextToken:state.context.token,
      revisions:Object.fromEntries(Object.entries(state.agents).map(([k,v])=>[k,v.revision])),
      parallel:state.parallelFullAccess,branch:state.project.git.branch}
  }
  const first=await w.done(await send('dispatch.approve',await grant(plan,tasks.map(r=>({...r,access:r.role==='code'&&options.writeSource?'write':'read',...(r.role==='audio'&&{renderAudio:true})})))))
  assert.equal(first.status,'done',first.error)
  const next=await w.done(await send('dispatch.rework',await grant(first,tasks.map(({role})=>role==='audio'?
    {role,action:'revise',access:'read',renderAudio:true,feedback:'空灵',clipIndex:1}:{role,action:'keep'}))))
  assert.equal(next.status,'done',next.error)
  calls.length=0
  const read=(root=next)=>send('acceptance.get',{id:root.id})
  const select=(p={})=>send('acceptance.select',{id:next.id,version:0,confirmed:true,...p})
  return {...w,first,next,calls,clips,send,read,select,grant}
}


export {art,code,row,tasks}

export function interrupt(w,role){
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const root=structuredClone(w.next)
  const put=t=>db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(t),t.id)
  // Simulate the previous host stopping mid-batch, before the startup sweep.
  root.status='running'
  root.dispatch.phase=role?'executing':'summarizing'
  if(role){
    const member=row(root,role)
    const child=JSON.parse(db.prepare('SELECT body FROM tasks WHERE id=?').get(member.id).body)
    child.status=member.status='running'
    child.result=''
    put(child)
  }
  put(root)
  db.prepare('DELETE FROM acceptance WHERE task=?').run(root.id)
  db.close()
  w.restart()
}
