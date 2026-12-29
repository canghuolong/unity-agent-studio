import test from 'node:test'
import assert from 'node:assert/strict'
import {repairFixture} from './quality-fixture.mjs'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'
import {setImmediate as tick} from 'node:timers/promises'

const tasks=['art','audio','code','test'].map(role=>({role,task:'创作 '+role,criterion:'复核 '+role,dependsOn:role==='test'?['code']:[]}))
const notes=[{role:'art',action:'keep'},{role:'audio',action:'revise',clipIndex:1,feedback:'增加一点空灵感',access:'read',renderAudio:true},
  {role:'code',action:'revise',feedback:'补充运行测试',access:'read'},{role:'test',action:'retest',feedback:'在修改后复测',access:'read'}]
const row=(root,role)=>root.dispatch.tasks.find(r=>r.role===role)
const plan=JSON.stringify({summary:'水晶反馈',tasks})
const reviews=JSON.stringify({summary:'已汇总',reviews:tasks.map(({role})=>({role,decision:'pass',evidence:'检查 '+role}))})
async function fixture(t,opts={}){
  const calls=[]
  let audio=0
  const w=workspace(t,{run:async req=>{
    if(req.outputSchema?.properties.tasks)return {result:plan}
    if(req.outputSchema?.properties.reviews){calls.push('lead');return {result:reviews}}
    const task=req.prompt.split('\n用户任务\n').at(-1)
    const role=tasks.find(x=>task.includes(x.task))?.role
    calls.push(role)
    if(role==='audio'){
      audio++
      for(let i=0;i<2;i++)await req.renderSound({preset:'magic',durationMs:150+audio*80+i,seed:8+i,level:45,pitch:1})
      if(audio>1)await opts.revisedAudio?.(req)
      return {result:'音频交付 '+audio}
    }
    if(role==='test'&&audio>1)await opts.retest?.(req)
    if(role==='art')return {result:'~~~html\n<html><body><div>原特效</div></body></html>\n~~~'}
    return {result:'成员交付 '+role}
  }})
  const send=(action,payload={})=>w.send(action,{path:w.a,...payload})
  await w.open(w.a)
  const draft=await w.done(await send('start',{role:'lead',plan:true,prompt:'制作水晶'}))
  const grant=async(root,rows=notes)=>{
    const state=await send('state')
    return {id:root.id,version:root.dispatch.version,tasks:structuredClone(rows),approved:true,contextToken:state.context.token,
      revisions:Object.fromEntries(Object.entries(state.agents).map(([k,v])=>[k,v.revision])),parallel:state.parallelFullAccess,branch:state.project.git.branch}
  }
  const original=await w.done(await send('dispatch.approve',await grant(draft,tasks.map(r=>({...r,access:'read',...(r.role==='audio'&&{renderAudio:true})})))))
  assert.equal(original.status,'done',original.error)
  calls.length=0
  const redo=async(root,rows=notes)=>w.done(await send('dispatch.rework',await grant(root,rows)))
  return {...w,original,send,grant,redo,calls}
}

test('only selected roles rerun, using previous text and clip B; verification waits for every change',async t=>{
  let heard=false,verified=false
  const w=await fixture(t,{
    revisedAudio:async req=>{
      assert.match(req.prompt,/音频交付 1/)
      assert.match(req.prompt,/音效 B/)
      assert.match(req.prompt,/增加一点空灵感/)
      assert.equal((await req.readDelivery({id:'audio.wav.2',offset:0})).encoding,'base64')
      await tick()
      heard=true
    },
    retest:async req=>{
      assert.ok(heard)
      for(const id of ['audio.result','code.result'])assert.ok(await req.readDelivery({id,offset:0}))
      verified=true
    }
  })
  const a=w.original
  const old=await w.send('detail',{id:a.id})
  const b=await w.redo(a)
  assert.equal(b.status,'done',b.error)
  assert.equal(b.dispatch.edition,2)
  assert.ok(heard&&verified)
  assert.deepEqual(w.calls.sort(),['audio','code','lead','test'])
  assert.equal(row(a,'art').id,row(b,'art').id)
  assert.notEqual(row(a,'audio').id,row(b,'audio').id)
  const child=await w.send('detail',{id:row(b,'audio').id})
  assert.equal(child.previousId,row(a,'audio').id)
  assert.equal(child.previousTurns.length,1)
  assert.equal(b.audioSource,child.id)
  assert.ok((await w.send('acceptance.previews',{id:b.id})).effects[0].html.includes('原特效'))
  assert.equal((await w.send('acceptance.get',{id:b.id})).verdict,'pending')
  assert.deepEqual(await w.send('detail',{id:a.id}),old)
  w.restart()
  const listing=await w.send('dispatch.versions',{id:a.id})
  assert.equal(listing.latestId,b.id)
  assert.deepEqual(listing.items.map(x=>x.id),[a.id,b.id])
  assert.equal(listing.items[1].tasks.find(x=>x.role==='art').action,'keep')
  await assert.rejects(w.send('dispatch.rework',await w.grant(a)),/最新|旧版|已有/)
})

test('recheck → rework → recheck retains mixed ownership and selected earlier delivery, without replaying grants',async t=>{
  const w=await fixture(t)
  const recheck=async r=>{
    const a=await w.grant(r)
    return w.done(await w.send('dispatch.resummarize',{id:r.id,version:a.version,confirmed:true,revision:a.revisions.lead,contextToken:a.contextToken}))
  }
  const a=await recheck(w.original)
  const b=await w.redo(a)
  const c=await recheck(b)
  assert.equal(c.status,'done',c.error)
  assert.equal((await w.send('acceptance.previews',{id:c.id})).effects.length,1)
  assert.equal(c.audioSource,row(b,'audio').id)
  const d=await w.redo(c,notes.map(item=>item.role==='audio'?{role:'audio',action:'keep',sourceId:row(a,'audio').id}:item))
  assert.equal(d.status,'done',d.error)
  assert.equal(d.audioSource,row(w.original,'audio').id)
  assert.equal(d.dispatch.edition,3)
  assert.equal((await w.send('dispatch.versions',{id:d.id})).items.length,5)
})

test('a user can recombine an earlier sound and current artwork without rerunning workers',async t=>{
  const w=await fixture(t)
  const a=w.original,b=await w.redo(a)
  w.calls.length=0
  const c=await w.redo(b,tasks.map(({role})=>({role,action:'keep',sourceId:row(role==='audio'?a:b,role).id})))
  assert.equal(c.status,'done',c.error)
  assert.deepEqual(w.calls,['lead'])
  assert.equal(c.audioSource,a.audioSource)
  assert.equal((await w.send('acceptance.get',{id:c.id})).verdict,'pending')
})

test('invalid source, clip, privileges, stale state and double approval cannot start more tasks',async t=>{
  const w=await fixture(t)
  const root=w.original,base=await w.grant(root)
  const swap=patch=>notes.map(r=>r.role==='audio'?{...r,...patch}:r)
  for(const bad of [{approved:false},{parallel:true},{version:44},{contextToken:'old'},{revisions:{}},
    {tasks:notes.slice(1)},{tasks:[...notes,notes[0]]},{tasks:notes.map(({role})=>({role,action:'keep'}))},
    {tasks:swap({clipIndex:7})},{tasks:swap({access:'full'})},{tasks:swap({access:'write'})},
    {tasks:swap({sourceId:row(root,'art').id})},{tasks:swap({feedback:' '})},{originId:root.id}]){
    await assert.rejects(w.send('dispatch.rework',{...base,...bad}))
  }
  assert.equal(w.calls.length,0)
  const results=await Promise.allSettled([w.send('dispatch.rework',base),w.send('dispatch.rework',base)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  await w.done(results.find(r=>r.status==='fulfilled').value)
  await w.open(w.b)
  await assert.rejects(w.send('dispatch.versions',{id:root.id}),/项目/)
  await assert.rejects(w.send('dispatch.rework',base),/项目/)
})

test('editing an older acceptance does not make it the latest recheck within an edition',async t=>{
  const w=await fixture(t)
  const a=await w.grant(w.original)
  const result=await w.done(await w.send('dispatch.resummarize',{id:w.original.id,version:a.version,confirmed:true,
    revision:a.revisions.lead,contextToken:a.contextToken}))
  const record=await w.send('acceptance.get',{id:w.original.id})
  await w.send('acceptance.review',{id:w.original.id,version:record.version,decision:'return',
    items:record.criteria.map(()=>({status:'insufficient',evidence:'仅改旧记录'}))})
  const history=await w.send('dispatch.versions',{id:w.original.id})
  assert.equal(history.latestId,result.id)
  assert.deepEqual(history.items.map(v=>v.id),[w.original.id,result.id])
  await assert.rejects(w.send('dispatch.rework',a),/最新|更新/)
})

test('lead recheck and rework honor an explicit memory selection even when project defaults differ',async t=>{
  const w=await fixture(t)
  const source=await w.run({role:'lead',prompt:'制作水晶的验收经验'})
  await w.send('acceptance.review',{id:source.id,version:0,decision:'accept',items:[{status:'pass',evidence:'拾取时应保留两种音色'}]})
  const g=await w.grant(w.original)
  const p={id:w.original.id,confirmed:true,version:g.version,revision:g.revisions.lead,contextToken:g.contextToken}
  await assert.rejects(w.send('dispatch.resummarize',{...p,useMemory:'yes'}))
  const root=await w.done(await w.send('dispatch.resummarize',{...p,useMemory:true}))
  assert.equal(root.memories?.[0].taskId,source.id)
  await w.send('memory.configure',{revision:0,recall:true})
  const a=await w.grant(root)
  await assert.rejects(w.send('dispatch.rework',{...a,useMemory:'yes'}))
  const next=await w.done(await w.send('dispatch.rework',{...a,useMemory:false}))
  assert.equal(next.status,'done')
  assert.equal(next.memories,undefined)
})

test('repair retains original worker IDs, relationships and evidence while only code enters a new round',async t=>{
  const w=await repairFixture(t)
  const source=await w.send('detail',{id:w.id}),previous=row(source,'code'),kept=row(source,'test')
  function read(){
    const db=new DatabaseSync(join(w.profile,'studio.sqlite'),{readOnly:true})
    try{return db.prepare('SELECT t.body task, a.body review FROM tasks t JOIN acceptance a ON t.id=a.task WHERE t.id=?').get(kept.id)}
    finally{db.close()}
  }
  const original=read()
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.phase,'awaiting_review')
  const current=await w.send('detail',{id:done.newTaskId})
  assert.equal(current.dispatch.previousBatchId,source.id)
  assert.equal(current.dispatch.edition,2)
  assert.deepEqual(current.goal,source.goal)
  assert.equal(row(current,'test').id,kept.id)
  assert.equal(row(current,'test').action,'keep')
  assert.deepEqual(row(current,'test').dependsOn,kept.dependsOn)
  assert.equal(row(current,'test').sourceParent,source.id)
  assert.equal(row(current,'code').action,'revise')
  assert.equal(row(current,'code').id,done.writerId)
  const child=await w.send('detail',{id:done.writerId})
  assert.equal(child.previousId,previous.id)
  assert.equal(child.round,2)
  assert.equal(child.parent,current.id)
  assert.deepEqual(read(),original)
  assert.equal((await w.send('detail',{id:kept.id})).assessment.stale,true)
  assert.equal((await w.preview()).action,'blocked')
})

test('repair preserves all original criteria including lead-only checks and refuses to drop them after isolation',async t=>{
  const w=await repairFixture(t,{knowledge:true})
  assert.equal(w.first.criteria.at(-1).entryId,'required')
  const {profiles:{lead}}=await w.send('agents',{scope:'project'})
  await w.send('agent.save',{scope:'project',role:'lead',revision:lead.revision,config:{...lead,access:'isolated'}})
  const blocked=await w.preview()
  assert.equal(blocked.repair.ready,false)
  assert.match(blocked.repair.reason.message,/验收|资料|知识/)
  await assert.rejects(w.approve(blocked))
  assert.equal(w.requests.length,0)
  const current=(await w.send('agents',{scope:'project'})).profiles.lead
  await w.send('agent.save',{scope:'project',role:'lead',revision:current.revision,config:{...current,access:lead.access}})
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.phase,'awaiting_review',JSON.stringify(done.reason))
  const review=await w.send('acceptance.get',{id:done.newTaskId})
  assert.deepEqual(review.criteria,w.first.criteria)
  assert.deepEqual(review.knowledge,w.first.knowledge)
  assert.doesNotMatch(w.requests[0].prompt,/复查开关顺序|主控专用验收资料/)
})

test('ordinary rework of a legacy team delivery remains available with both automatic paths disabled',async t=>{
  const w=await fixture(t)
  const original=await w.send('acceptance.get',{id:w.original.id})
  for(const [revision,feature] of ['retest','repair'].entries())
    await w.send('correction.configure',{feature,enabled:false,revision})
  w.restart()
  const prior=await w.send('acceptance.get',{id:w.original.id})
  assert.equal(prior.correction,undefined)
  assert.deepEqual(prior.criteria,original.criteria)
  const next=await w.redo(w.original)
  assert.equal(next.status,'done',next.error)
  assert.equal(next.dispatch.previousBatchId,w.original.id)
  assert.equal(row(next,'art').id,row(w.original,'art').id)
  assert.equal((await w.send('acceptance.get',{id:next.id})).correction,undefined)
  assert.equal((await w.send('acceptance.report',{id:w.original.id})).markdown.includes('定向纠错'),false)
})
