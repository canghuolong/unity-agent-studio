import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const list=(w,args={})=>w.send('desk.list',{path:w.a,...args})
const pin=(w,role,pinned,path=w.a)=>w.send('desk.pin',{path,role,pinned})
const summary=async w=>(await w.send('state')).desk

test('desk opens exact questions first, then plans and then pending human reviews, without answering them',async t=>{
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'审核安排',tasks:[
      {role:'art',task:'检查效果',criterion:'观察颜色',dependsOn:[]}]})}
    if(r.prompt.endsWith('需要回复'))await r.askUser([{header:'颜色',question:'水晶用什么颜色？',options:[]}],r.signal)
    return {result:'完整交付不可出现在待办中'}
  }})
  await w.open(w.a)
  const first=await w.run({criteria:['无异常']})
  const plan=await w.run({role:'lead',plan:true,prompt:'整理派发'})
  const job=await w.send('start',{role:'code',path:w.a,prompt:'需要回复'})
  await tick()
  const state=await w.send('state')
  assert.ok(!JSON.stringify(state).includes('水晶用什么颜色'))
  assert.deepEqual(state.desk.counts,{reply:1,plan:1,review:1})
  const {items}=await list(w)
  assert.deepEqual(items.map(i=>[i.kind,i.id]),[['reply',job.id],['plan',plan.id],['review',first.id]])
  assert.equal(items[0].question,'水晶用什么颜色？')
  assert.ok(!JSON.stringify(items).includes('完整交付'))
  assert.equal(w.calls.length,3)
  const task=await w.send('detail',{id:job.id})
  await w.send('reply',{id:job.id,path:w.a,requestId:task.question.id,answers:['蓝色']})
  await w.done(job)
  assert.deepEqual((await summary(w)).counts,{reply:0,plan:1,review:2})
  const review=await w.send('acceptance.get',{id:first.id,path:w.a})
  await w.send('acceptance.review',{id:first.id,path:w.a,version:review.version,decision:'accept',
    items:[{status:'pass',evidence:'核对无异常'}]})
  assert.deepEqual((await list(w,{kind:'review'})).items.map(i=>i.id),[job.id])
  assert.equal((await list(w,{kind:'plan'})).items[0].id,plan.id)
  assert.equal((await w.send('detail',{id:plan.id})).status,'review')
})

test('desk spans old tasks and pages, keeps child questions but collapses completed editions and turns',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const insert=db.prepare('INSERT INTO tasks VALUES(?,?,?,?)')
  let clock=0
  function row(id,options={},path=w.a){
    const body={id,path,role:'lead',created:++clock,prompt:id,status:'done',verdict:'pending',...options}
    insert.run(id,path,body.created,JSON.stringify(body))
  }
  row('old')
  row('other-project',{},w.b)
  row('previous')
  row('continued',{previousId:'previous'})
  row('first',{dispatch:{approvedAt:1}})
  row('summary',{dispatch:{approvedAt:2,originId:'first'}})
  row('edition',{dispatch:{approvedAt:3,seriesId:'first',edition:2}})
  row('late-recheck',{dispatch:{approvedAt:4,seriesId:'first',edition:1}})
  row('failed',{status:'failed',dispatch:{seriesId:'first',edition:3}})
  row('retained',{role:'art',parent:'first',dispatched:true})
  row('team-member',{role:'design',parent:'first'})
  row('child',{role:'art',parent:'first',status:'running',question:{id:'q',items:[{question:'确认材质？'}]}})
  for(let i=0;i<8;i++)row('next'+i)
  for(let i=0;i<105;i++)row('archived'+i,{verdict:['accepted','changes','insufficient'][i%3]})
  db.close()
  assert.ok(!(await w.send('state')).tasks.some(i=>i.id==='old'))
  const first=await list(w)
  assert.equal(first.total,12)
  assert.equal(first.items.length,6)
  assert.equal(first.items[0].id,'child')
  const second=await list(w,{offset:6})
  assert.deepEqual(second.items.map(i=>i.id),['next2','next1','next0','edition','continued','old'])
  assert.equal(second.items[3].edition,2)
  for(const bad of [{kind:'any'},{offset:-1},{offset:0.1},{path:w.b}])await assert.rejects(list(w,bad))
  await w.open(w.b)
  assert.deepEqual((await list(w,{path:w.b})).items.map(i=>i.id),['other-project'])
  await assert.rejects(list(w),/项目/)
})

test('an approved plan leaves the queue while workers are still running',async t=>{
  const rows=[{role:'art',task:'核对材质',criterion:'无缺失',dependsOn:[]}]
  const halt=Promise.withResolvers()
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'核对材质',tasks:rows})}
    if(r.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'验收',reviews:[]})}
    await halt.promise
    return {result:'已交付'}
  }})
  await w.open(w.a)
  const root=await w.run({role:'lead',plan:true,prompt:'流程'})
  const s=await w.send('state')
  assert.equal(s.desk.counts.plan,1)
  try{
    await w.send('dispatch.approve',{id:root.id,path:w.a,approved:true,version:root.dispatch.version,
      parallel:false,contextToken:s.context.token,revisions:Object.fromEntries(Object.entries(s.agents).map(([k,v])=>[k,v.revision])),
      tasks:rows.map(r=>({...r,access:'read'}))})
    assert.equal((await list(w)).total,0)
  }finally{halt.resolve();await w.done(root)}
  assert.deepEqual((await summary(w)).counts,{reply:0,plan:0,review:1})
})

test('role pins are project-local, persistent, validated and independent of agent permissions',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const s=await w.send('state')
  assert.deepEqual(s.desk.pins,['code','art','audio'])
  assert.deepEqual((await pin(w,'audio',false)).pins,['code','art'])
  await pin(w,'test',true)
  await pin(w,'test',true)
  for(const bad of [['art',0],['__proto__',true],['gone',true],['audio',true,w.b]])await assert.rejects(pin(w,...bad))
  assert.deepEqual((await w.send('state')).agents,s.agents)
  await w.open(w.b)
  assert.deepEqual((await summary(w)).pins,s.desk.pins)
  await w.open(w.a)
  w.restart()
  assert.deepEqual((await summary(w)).pins,['code','art','test'])
  for(const k of ['code','art','test'])await pin(w,k,false)
  assert.deepEqual((await summary(w)).pins,[])
  assert.equal(w.calls.length,0)
})
