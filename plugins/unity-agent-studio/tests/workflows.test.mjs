import {test} from 'node:test'
import assert from 'node:assert/strict'
import {workspace} from './workspace.mjs'
import {dependencyLevels} from '../lib/dispatch.mjs'

const step=(role,dependsOn=[])=>({role,dependsOn,task:'为{{目标}}制作交付 '+role,criterion:'能验证交付结果'})
const plan=[step('art'),step('audio'),step('test',['audio','art'])]
const sendTo=w=>(action,p)=>w.send('workflow.'+action,{path:w.a,...p})

test('all built-in game recipes accept a 300-character goal and produce independent review-only plans',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const send=sendTo(w)
  const {examples}=await send('list')
  assert.deepEqual(examples.map(s=>s.id),['pickup','regression','combat','skill','motion','balance','tutorial',
    'experience','performance','resources','prototype','tuning'])
  const prompt='水晶 $&'.padEnd(300,'测')
  for(const {id,revision,tasks} of examples){
    assert.ok(tasks.length>=2)
    assert.ok(dependencyLevels(tasks).length>=2)
    await assert.rejects(send('apply',{id,revision:revision+1,prompt}),/模板已更新/)
    const task=await w.done(await send('apply',{id,revision,prompt}))
    assert.equal(task.status,'review')
    assert.equal(task.dispatch.workflow.builtin,true)
    assert.equal(task.dispatch.workflow.id,id)
    assert.deepEqual(task.dispatch.tasks,tasks.map(row=>({...row,task:row.task.replace('{{目标}}',()=>prompt)})))
    for(const row of task.dispatch.tasks){
      assert.ok(row.task.includes(prompt))
      assert.ok(row.criterion.length<=160&&!row.criterion.includes('{{目标}}'))
      assert.deepEqual(Object.keys(row).sort(),['criterion','dependsOn','role','task'])
    }
  }
  const {id,revision,tasks,name}=examples.find(x=>x.id==='combat')
  await assert.rejects(send('save',{id,revision,tasks,name}),/模板已更新/)
  await assert.rejects(send('delete',{id,revision}),/模板已更新/)
  const copy=await send('save',{name,tasks})
  const task=await w.done(await send('apply',{...copy,prompt:'普通命中'}))
  assert.equal(task.dispatch.workflow.builtin,false)
  assert.equal(w.calls.length,0)
})

test('templates never transfer grants or approval; reuse creates a new review with no model call or copied artifacts',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const send=sendTo(w)
  const tasks=plan.map(item=>({...item,id:'old',access:'full',renderAudio:true,status:'done',evidence:'private'}))
  const {id,revision}=await send('save',{name:'拾取反馈',tasks})
  assert.ok(id)
  w.restart()
  const template=(await send('list')).items.find(x=>x.id===id)
  assert.deepEqual(template.tasks,plan)
  const input={id,revision,prompt:'新水晶'}
  await assert.rejects(send('apply',{...input,approved:true}))
  const task=await w.done(await send('apply',input))
  assert.equal(task.role,'lead')
  assert.equal(task.status,'review')
  assert.equal(task.dispatch.phase,'review')
  assert.equal(task.dispatch.tasks[2].task,'为新水晶制作交付 test')
  assert.deepEqual(Object.keys(task.dispatch.tasks[0]).sort(),['criterion','dependsOn','role','task'])
  assert.ok(!task.dispatch.approvedAt&&!task.writable)
  assert.equal(task.dispatch.workflow.id,id)
  const next=await send('apply',{...input,prompt:'新宝石'})
  assert.notEqual(next.id,task.id)
  assert.equal(w.calls.length,0)
  assert.equal((await w.send('state')).pendingPlans.length,2)
  const updated=await send('save',{id,revision,name:'新版',tasks:[step('review')]})
  await assert.rejects(send('delete',{id,revision}))
  await assert.rejects(send('apply',input))
  await send('delete',{id,revision:updated.revision})
  assert.equal((await send('list')).items.length,0)
  assert.equal((await w.send('detail',{id:task.id})).dispatch.tasks.length,3)
})

test('dependency levels ignore input order, catch cycles, unknown and archived roles, stale projects and malformed steps',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const send=sendTo(w)
  const sorted=dependencyLevels([plan[2],plan[0],plan[1],step('review',['art','test'])])
  assert.deepEqual(sorted.map(level=>level.map(r=>r.role)),[['art','audio'],['test'],['review']])
  assert.deepEqual(dependencyLevels([]),[])
  for(const tasks of [[],[step('lead')],[step('test',['code'])],[step('code',['test']),step('test',['code'])],
    [step('audio'),step('audio')],[step('custom_45abcf345689abcd_未知')],[{...step('art'),task:''}]]){
    await assert.rejects(send('save',{name:'错误清单',tasks}))
  }
  const {role}=await w.send('agent.create',{path:w.a,base:'test',name:'回归'})
  const {id,revision}=await send('save',{name:'烟雾测试',tasks:[step(role)]})
  const input={id,revision,prompt:'重连'}
  await w.open(w.b)
  await assert.rejects(send('apply',input))
  await assert.rejects(send('apply',{...input,path:w.b}))
  await assert.rejects(send('delete',{id,revision,path:w.b}))
  assert.equal((await send('list',{path:w.b})).items.length,0)
  await w.open(w.a)
  await w.send('agent.archive',{path:w.a,role,archived:true,revision:0})
  await assert.rejects(send('apply',input),/角色|归档/)
  assert.equal(w.calls.length,0)
})

test('built-in recipes can be previewed in an empty project, then reviewed, explicitly approved and dispatched',async t=>{
  const w=workspace(t,{run:async req=>{
    if(req.renderSound)for(const seed of [2,3])await req.renderSound({preset:'coin',durationMs:320,pitch:seed,level:55,seed})
    return {result:req.outputSchema?JSON.stringify({summary:'完成',reviews:[]}):'已核对'}
  }})
  await w.open(w.a)
  const send=sendTo(w)
  const example=(await send('list')).examples.find(e=>e.tasks.some(x=>x.role==='audio'))
  assert.ok(example)
  const task=await w.done(await send('apply',{id:example.id,revision:example.revision,prompt:'水晶'}))
  assert.ok(task.dispatch.tasks.every(x=>x.task.includes('水晶')))
  assert.equal(w.calls.length,0)
  const state=await w.send('state')
  const result=await w.done(await w.send('dispatch.approve',{path:w.a,id:task.id,version:1,approved:true,parallel:false,
    contextToken:state.context.token,revisions:Object.fromEntries(Object.entries(state.agents).map(([id,p])=>[id,p.revision])),
    tasks:task.dispatch.tasks.map(row=>({...row,access:'read',...(row.role==='audio'&&{renderAudio:true})}))}))
  assert.equal(result.status,'done')
  assert.deepEqual(result.dispatch.tasks.filter(r=>r.status!=='done').map(r=>[r.role,r.error]),[])
  assert.equal(w.calls.length,task.dispatch.tasks.length+1)
})
