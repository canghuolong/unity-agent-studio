import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {workspace} from './workspace.mjs'
import {nameOf} from '../lib/dispatch.mjs'
import {customAgents} from '../lib/custom-agents.mjs'
import {createProfiles} from '../lib/profiles.mjs'

const spec={name:'性能优化',base:'code'}
const active=(w,opts={})=>w.send('agent.create',{path:w.a,...spec,...opts})
test('upgrading an existing project keeps its same-name custom architect and seeds the built-in once',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const before={code:'程序。实现功能。'},path='/project'
  createProfiles(db,before)
  const legacy=customAgents(db,before)
  legacy.profiles(path)
  const {role,scope}=legacy.change('agent.create',{path,name:'架构师',base:'code'},()=>false)
  const preferences=scope.save(role,{...scope.all()[role],prompt:'项目里的既有偏好',access:'write'},0)
  const after={...before,architect:'架构师。分析设计。'}
  const global=createProfiles(db,after)
  const template=global.save('architect',{...global.all().architect,prompt:'我的架构评估要求'},0)
  const upgraded=customAgents(db,after)
  const profiles=upgraded.profiles(path).all()
  assert.deepEqual(profiles[role],preferences)
  assert.deepEqual(profiles.architect,template)
  assert.equal(nameOf(role),'架构师（项目自定义）')
  assert.equal(nameOf('architect'),'架构师')
  assert.equal(upgraded.list(path)[0].name,'架构师')
  global.reset('architect',1)
  assert.deepEqual(upgraded.profiles(path).all(),profiles)
  const archived=upgraded.change('agent.archive',{path,role,archived:true,revision:1},()=>false)
  assert.deepEqual(archived.scope.all().architect,template)
  assert.equal(archived.scope.has(role),false)
  const restored=upgraded.change('agent.archive',{path,role,archived:false,revision:2},()=>false)
  assert.deepEqual(restored.scope.all()[role],{...preferences,revision:3})
})
test('custom roles are per-project, independent, reusable and read-only by default',async t=>{
  const w=workspace(t)
  await assert.rejects(w.send('agent.create',{path:'',...spec}),/项目/)
  const state=await w.open(w.a)
  const {role}=await active(w)
  assert.equal(nameOf(role),spec.name)
  const target={path:w.a,scope:'project'}
  const all=async()=>w.send('agents',target)
  const first=await all()
  assert.equal(first.profiles[role].access,'read')
  assert.equal(first.templates[role],undefined)
  assert.deepEqual(first.profiles.code.access,state.agents.code.access)
  const config={...first.profiles[role],prompt:'检查每帧托管堆分配和性能瓶颈。',access:'full'}
  const {profile}=await w.send('agent.save',{...target,role,revision:0,config})
  assert.equal(profile.access,'full')
  assert.equal((await all()).profiles.code.access,'write')
  await assert.rejects(w.send('agent.save',{...target,role,revision:0,config}),/更新|变更/)
  w.restart()
  await w.open(w.a)
  const result=await w.run({role,prompt:'分析 GC Alloc',writable:true,fullAccess:true,revisions:{[role]:profile.revision},branch:'feat/example'})
  assert.equal(result.status,'done')
  assert.ok(w.calls[0].fullAccess)
  assert.match(w.calls[0].instructions,/性能优化 Agent/)
  assert.match(w.calls[0].instructions,/每帧托管堆/)
  assert.equal((await w.run({role,prompt:'补上验证依据',continueFrom:result.id})).previousId,result.id)
  const other=await w.open(w.b)
  assert.equal(other.agents[role],undefined)
  assert.deepEqual(other.customAgents,[])
  await assert.rejects(w.send('start',{path:w.b,role,prompt:'读取项目'}))
  await assert.rejects(w.send('agent.archive',{path:w.b,role,revision:1,archived:true}))
  await assert.rejects(w.send('agent.save',{path:w.b,scope:'project',role,config,revision:0}))
})
test('archiving hides execution and preserves history, credentials cannot be replayed after restoring',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const {role}=await active(w),task=await w.run({role})
  const change=(archived,revision)=>w.send('agent.archive',{path:w.a,role,archived,revision})
  await change(true,0)
  w.restart()
  const state=await w.open(w.a)
  assert.equal(state.agents[role],undefined)
  assert.equal(state.customAgents[0].archived,true)
  assert.equal((await w.send('detail',{path:w.a,id:task.id})).id,task.id)
  assert.equal((await w.send('history',{path:w.a,role})).items[0].role,role)
  await assert.rejects(w.run({role}))
  await assert.rejects(change(false,0))
  await change(false,1)
  await assert.rejects(w.run({role,revisions:{[role]:0}}))
  assert.equal((await w.run({role})).status,'done')
})
test('rejects forged, duplicate and reserved identities or implicit grants',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  for(const bad of [{name:'主控'},{name:'架构师'},{name:' '},{name:'a\nx'},{name:'../path'},{name:'a'.repeat(27)},{base:'lead'},{base:'toString'},{access:'full'},{role:'art'}])
    await assert.rejects(active(w,bad))
  await active(w)
  await assert.rejects(active(w),/重名|重复|已存在/)
  await assert.rejects(w.send('agent.archive',{path:w.a,role:'code',revision:0,archived:true}))
})

test('project-specific assignments bind to both planner and summary schemas without leaking grants',async t=>{
  let role
  const w=workspace(t,{run:async r=>{
    const schema=r.outputSchema?.properties
    if(!schema)return {result:'检查完成 · 未发现热路径分配'}
    if(schema.tasks)return {result:JSON.stringify({summary:'先检查分配',tasks:[{role,task:'分析性能',criterion:'核对热路径',dependsOn:[]}]})}
    return {result:JSON.stringify({summary:'已复核',reviews:[{role,decision:'pass',evidence:'无分配'}]})}
  }})
  await w.open(w.a)
  role=(await active(w)).role
  const plan=await w.run({role:'lead',plan:true,prompt:'定位掉帧原因'})
  assert.equal(plan.dispatch.tasks[0]?.role,role)
  assert.ok(w.calls[0].outputSchema.properties.tasks.items.properties.role.enum.includes(role))
  await assert.rejects(w.send('agent.archive',{path:w.a,role,archived:true,revision:0}),/等待派发/)
  const state=await w.send('state')
  const p={path:w.a,id:plan.id,version:1,approved:true,parallel:false,contextToken:state.context.token,
    revisions:{lead:0,[role]:0},tasks:plan.dispatch.tasks.map(row=>({...row,access:'read'}))}
  await assert.rejects(w.send('dispatch.approve',{...p,tasks:[{...p.tasks[0],role:'custom_1234567890abcdef_假角色'}]}))
  const result=await w.done(await w.send('dispatch.approve',p))
  assert.equal(result.status,'done')
  assert.ok(w.calls[2].outputSchema.properties.reviews.items.properties.role.enum.includes(role))
  assert.match(result.result,/性能优化 Agent/)
  assert.equal(w.calls[1].writable,false)
  await w.open(w.b)
  const other=await w.run({path:w.b,role:'lead',plan:true,prompt:'检查性能'})
  assert.equal(other.dispatch.tasks.length,0)
  assert.ok(!w.calls.at(-1).outputSchema.properties.tasks.items.properties.role.enum.includes(role))
})
