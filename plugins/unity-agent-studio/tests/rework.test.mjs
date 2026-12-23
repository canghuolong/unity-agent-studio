import test from 'node:test'
import assert from 'node:assert/strict'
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
