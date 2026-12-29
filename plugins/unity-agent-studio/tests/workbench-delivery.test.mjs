import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const lesson={title:'保存关卡',body:'关卡切换时自动保存',evidence:'设计手册第 2 章'}
const prompt='将文档写入项目知识库，不修改项目文件'
const output={role:'code',type:'knowledge',scope:'存档机制',minimum:1}
const goal={kind:'implementation',targets:[],outputs:[output],criteria:['核对新增条目 ID、原文和来源'],tests:[]}
const nomination={...goal,outputs:[{...output,type:'candidate'}]}
const submit=async(r,item=lesson)=>{
  if(r.proposeKnowledge)await r.proposeKnowledge(item)
  return {result:'声称已入库'}
}
async function setup(t,run=r=>submit(r)){
  const w=workspace(t,{run})
  await w.open(w.a)
  const send=(action,p)=>w.send(action,{path:w.a,...p})
  const single=options=>w.run({role:'code',prompt,goal,...options})
  const check=id=>send('acceptance.get',{id})
  const accept=async id=>{
    const {criteria,version}=await check(id)
    return send('acceptance.review',{id,version,decision:'accept',items:criteria.map(()=>({status:'pass',evidence:'逐条核对'}))})
  }
  const review=async(id,changes={})=>{
    const {revision,token}=await send('context.get')
    return send('context.review',{id,revision,token,decision:'approve',roles:[],...changes})
  }
  const list=async()=> (await send('context.candidates')).items
  return {...w,send,single,check,accept,review,list}
}

test('a knowledge goal requires a real tool receipt and approval, reads back the published entry and invalidates stale content',async t=>{
  const w=await setup(t,r=>submit(r,{...lesson,sources:['docs/save.md#存档']}))
  const source=join(w.a,'docs/save.md')
  writeFileSync(source,'# 存档\n切换时保存\n')
  const task=await w.single()
  assert.equal(task.status,'done',task.error)
  assert.equal(w.calls[0].writable,false)
  assert.equal(w.calls[0].fullAccess,false)
  assert.equal(task.profile.access,'read')
  assert.equal(task.assessment.eligible,false)
  assert.match(task.outcome,/待审核/)
  assert.equal(existsSync((await w.send('context.get')).file),false)
  const [item]=await w.list()
  assert.deepEqual(item.sources,['docs/save.md#存档'])
  assert.equal(item.taskId,task.id)
  await assert.rejects(w.accept(task.id),/待审核/)
  w.restart()
  const saved=await w.review(item.id,{title:'关卡进度'})
  const [added]=saved.entries
  assert.equal(added.origin.taskId,task.id)
  assert.deepEqual(added.sources,item.sources)
  const approved=await w.check(task.id)
  const result=approved.assessment
  assert.equal(result.eligible,true,JSON.stringify(result.gaps))
  assert.equal(result.tests.status,'not-required')
  assert.deepEqual(result.changes,[])
  const [receipt]=result.outputs[0].items
  assert.equal(receipt.id,added.id)
  assert.equal(receipt.status,'approved')
  assert.equal(receipt.title,'关卡进度')
  assert.equal((await w.accept(task.id)).verdict,'accepted')
  w.restart()
  assert.equal((await w.check(task.id)).assessment.accepted,true)
  const {markdown}=await w.send('acceptance.report',{id:task.id})
  for(const value of ['关卡进度',item.id,'已入库','docs/save.md#存档'])assert.ok(markdown.includes(value),value)
  assert.doesNotMatch(markdown,/实测通过|目标文件变更 0/)
  writeFileSync(source,'# 存档\n引用原文被改写\n')
  assert.equal((await w.check(task.id)).verdict,'stale')
  await assert.rejects(w.accept(task.id),/变化|复验/)
  writeFileSync(source,'# 存档\n切换时保存\n')
  await w.send('context.save',{...saved,entries:[{...added,body:'修改后'}]})
  assert.equal((await w.check(task.id)).assessment.eligible,false)
  await assert.rejects(w.accept(task.id),/变化|复验/)
})

test('model claims, later manual nominations and unrelated approvals cannot prove delivery',async t=>{
  const w=await setup(t,async()=>({result:'入库成功，已有三个条目，实测通过'}))
  const task=await w.single()
  assert.equal(task.status,'done')
  assert.equal(task.assessment.eligible,false)
  const manual=await w.send('context.propose',{id:task.id,...lesson})
  await w.review(manual.id)
  await assert.rejects(w.accept(task.id),/未提交|缺少|不足/)
  assert.equal((await w.check(task.id)).assessment.outputs[0].items.length,0)
})

test('a source changed while awaiting review cannot be published as the source seen by the worker',async t=>{
  const w=await setup(t,r=>submit(r,{...lesson,sources:['docs/save.md']}))
  const path=join(w.a,'docs/save.md')
  writeFileSync(path,'保存时机 A')
  const task=await w.single()
  const [item]=await w.list()
  writeFileSync(path,'保存时机 B')
  await assert.rejects(w.review(item.id),/引用.*变/)
  assert.equal((await w.list())[0].status,'pending')
  assert.equal((await w.send('context.get')).entries.length,0)
  await assert.rejects(w.accept(task.id),/待审核/)
})

test('a knowledge-only review is not a Unity correction or editor preflight request',async t=>{
  const w=await setup(t)
  const task=await w.single()
  const {version}=await w.check(task.id)
  await assert.rejects(w.send('correction.preview',{id:task.id,version}),/知识|非文件/)
})

test('a rejected or partially fulfilled goal never passes, even with unrelated new entries',async t=>{
  const w=await setup(t,async r=>{
    await submit(r)
    return submit(r,{...lesson,title:'读取关卡'})
  })
  const task=await w.single({goal:{...goal,outputs:[{...output,minimum:2}]}})
  const [first,second]=await w.list()
  await w.review(first.id)
  await assert.rejects(w.accept(task.id),/待审核/)
  await w.review(second.id,{decision:'reject'})
  const a=(await w.check(task.id)).assessment
  assert.equal(a.eligible,false)
  assert.match(a.gaps.join(' '),/驳回/)
  const short=await setup(t)
  const only=await short.single({goal:{...goal,outputs:[{...output,minimum:2}]}})
  await short.review((await short.list())[0].id)
  await assert.rejects(short.accept(only.id),/不足|至少/)
})

test('candidate-only delivery counts a real submission without publishing content, and protects preserved documents',async t=>{
  const w=await setup(t)
  const path='docs/guide.md'
  writeFileSync(join(w.a,path),'不要改动')
  const task=await w.single({prompt:'提交知识候选',goal:{...nomination,targets:[{role:'code',path,action:'preserve'}]}})
  assert.equal(task.assessment.eligible,true)
  assert.equal((await w.send('context.get')).entries.length,0)
  assert.equal((await w.accept(task.id)).verdict,'accepted')
  writeFileSync(join(w.a,path),'被改动')
  assert.equal((await w.check(task.id)).verdict,'stale')
  await assert.rejects(w.accept(task.id),/变化|保留/)
})

test('new workbench entries do not excuse edits to existing entries outside the worker role',async t=>{
  const w=await setup(t)
  const initial={id:'old',title:'旧条目',body:'保留',roles:['design'],enabled:true}
  await w.send('context.save',{...await w.send('context.get'),entries:[initial]})
  const task=await w.single()
  const doc=await w.review((await w.list())[0].id)
  assert.equal((await w.check(task.id)).assessment.eligible,true)
  await w.send('context.save',{...doc,entries:doc.entries.filter(e=>e.id!=='old')})
  await assert.rejects(w.accept(task.id),/原有|变化|复验/)
})

test('workbench delivery never inherits full access, isolated execution, or an unapproved project',async t=>{
  const w=await setup(t)
  const set=async access=>{
    const config={scope:'project',role:'code'}
    const profile=(await w.send('agents',config)).profiles.code
    return w.send('agent.save',{...config,revision:profile.revision,config:{...profile,access}})
  }
  await set('full')
  const {agents}=await w.send('state')
  await assert.rejects(w.single({writable:true,fullAccess:true,branch:'feat/example',revisions:{code:agents.code.revision}}),/只读/)
  await set('isolated')
  await assert.rejects(w.single(),/只读|独立/)
  await w.open('')
  await assert.rejects(w.send('start',{path:'',role:'code',prompt,goal}),/项目/)
  assert.equal(w.calls.length,0)
})

test('planner, approval and summary route the proposal tool only to the responsible worker and preserve the original target',async t=>{
  const tasks=[
    {role:'design',kind:'report',task:'盘点文档',criterion:'全部文档覆盖',dependsOn:[]},
    {role:'code',kind:'implementation',task:'实际写入知识库，不修改文件',criterion:'入库并查重',dependsOn:['design']},
    {role:'test',kind:'verification',task:'核对知识',criterion:'证据有出处',dependsOn:['code']}
  ]
  const w=await setup(t,async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'整理',tasks,goal:{...nomination,outputs:[]}})}
    if(r.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'声称通过',reviews:tasks.map(x=>({role:x.role,decision:'pass',evidence:'已核对'}))})}
    return r.proposeKnowledge?submit(r):{result:'检查完成'}
  })
  const plan=await w.single({role:'lead',plan:true})
  assert.deepEqual(plan.goal.outputs,[output])
  assert.equal((await w.list()).length,0)
  const state=await w.send('state')
  const request={id:plan.id,version:plan.dispatch.version,approved:true,parallel:false,branch:state.project.git.branch,
    contextToken:state.context.token,revisions:Object.fromEntries(Object.entries(state.agents).map(([k,v])=>[k,v.revision])),
    tasks:tasks.map(r=>({...r,access:'read'}))}
  await assert.rejects(w.send('dispatch.approve',{...request,goal:{...goal,outputs:[{...output,scope:'替换范围'}]}}),/非文件/)
  const batch=await w.done(await w.send('dispatch.approve',request))
  assert.equal(batch.status,'done',batch.error)
  assert.equal(w.calls.length,5)
  assert.equal(w.calls.filter(r=>r.proposeKnowledge).length,1)
  assert.equal(batch.dispatch.tasks[1].decision,'insufficient')
  assert.match(batch.outcome,/待审核/)
  assert.equal(batch.assessment.eligible,false)
  const [item]=await w.list()
  assert.equal(item.taskId,batch.dispatch.tasks[1].id)
  assert.ok(w.calls[3].prompt.includes(item.id),'direct tester receives the actual submitted candidate ID')
  assert.ok(w.calls[4].prompt.includes(item.id),'the lead receives the actual submitted candidate ID')
  await w.review(item.id)
  const stateAfter=await w.check(batch.id)
  assert.equal(stateAfter.assessment.eligible,true,JSON.stringify(stateAfter.assessment.gaps))
  assert.equal((await w.accept(batch.id)).verdict,'accepted')
  w.restart()
  assert.equal((await w.check(batch.id)).assessment.accepted,true)
  const refreshed=await w.send('state')
  const summary=await w.done(await w.send('dispatch.resummarize',{id:batch.id,version:batch.dispatch.version,confirmed:true,
    revision:refreshed.agents.lead.revision,contextToken:refreshed.context.token}))
  assert.equal(w.calls.length,6)
  assert.equal(summary.assessment.eligible,true)
  assert.equal(summary.dispatch.tasks[1].decision,'pass')
  assert.match(summary.dispatch.tasks[1].outcome,/已入库/)
  assert.match(summary.dispatch.conclusion,/已入库/)
  assert.doesNotMatch(summary.dispatch.conclusion,/实测通过|待审核/)
  assert.equal((await w.check(batch.id)).assessment.accepted,true)
})

test('candidate sources are validated before submission and duplicate entries are refused on both submission and approval',async t=>{
  const w=await setup(t,async r=>{
    await assert.rejects(r.proposeKnowledge({...lesson,sources:['../private.md']}),/路径|目录/)
    await assert.rejects(r.proposeKnowledge({...lesson,sources:['docs/missing.md']}))
    await assert.rejects(r.proposeKnowledge({...lesson,title:'已存在'}),/同名/)
    return submit(r)
  })
  const original={id:'old',title:'已存在',body:'留存',enabled:true}
  await w.send('context.save',{...await w.send('context.get'),entries:[original]})
  const task=await w.single()
  assert.equal(task.status,'done',task.error)
  const [item]=await w.list()
  const current=await w.send('context.get')
  await w.send('context.save',{...current,entries:[original,{...original,id:'other',title:lesson.title}]})
  await assert.rejects(w.review(item.id),/同名/)
  assert.equal((await w.list())[0].status,'pending')
  assert.equal((await w.check(task.id)).assessment.eligible,false)
})

test('mixed implementation requires both the approved knowledge entry and a live test on the changed code',async t=>{
  const path='Assets/Gate.cs'
  const tasks=[
    {role:'design',kind:'implementation',task:'将存档规则写入项目知识库',criterion:'知识可读回',dependsOn:[]},
    {role:'code',kind:'implementation',task:'修复存档逻辑',criterion:'正确保存',dependsOn:['design']}
  ]
  const mode='editmode',filter='Game.Save'
  const mixed={...goal,outputs:[{...output,role:'design'}],targets:[{role:'code',action:'modify',path}],tests:[{mode,filter}]}
  const runId='workbench01'
  const w=workspace(t,{
    run:async req=>{
      if(req.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'修复并入库',tasks,goal:mixed})}
      if(req.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'完成',reviews:[]})}
      if(req.writable)writeFileSync(join(req.cwd,path),'class Gate { bool saved; }')
      return submit(req)
    },
    verifyEditor:async()=>({proof:{mode,filter,runId,version:'6000.3.24f1',at:Date.now()},attachment:{kind:'nunit',
      base64:Buffer.from('<test-run id="'+runId+'" result="Passed" total="1" passed="1" failed="0" skipped="0" inconclusive="0"/>').toString('base64')}})
  })
  writeFileSync(join(w.a,path),'class Gate {}')
  writeFileSync(join(w.a,path+'.meta'),'guid: gate')
  await w.open(w.a)
  const send=(name,options)=>w.send(name,{path:w.a,...options})
  const plan=await w.run({role:'lead',plan:true,prompt:'修复存档逻辑并写入项目知识库',goal:mixed})
  const state=await send('state')
  const batch=await w.done(await send('dispatch.approve',{id:plan.id,version:plan.dispatch.version,parallel:false,approved:true,
    branch:state.project.git.branch,contextToken:state.context.token,revisions:Object.fromEntries(Object.entries(state.agents).map(([k,v])=>[k,v.revision])),
    tasks:[{...tasks[0],access:'read'},{...tasks[1],access:'write'}]}))
  const id=batch.id
  assert.deepEqual(batch.dispatch.tasks.map(r=>r.status),['done','done'])
  assert.ok(!w.calls[1].writable&&w.calls[1].proposeKnowledge)
  assert.ok(w.calls[2].writable&&!w.calls[2].proposeKnowledge)
  assert.deepEqual(batch.assessment.changes.map(c=>c.path),[path])
  assert.equal(batch.assessment.eligible,false)
  const [item]=(await send('context.candidates')).items
  const {revision,token}=await send('context.get')
  await send('context.review',{id:item.id,decision:'approve',revision,token})
  const current=await send('acceptance.get',{id})
  assert.equal(current.assessment.eligible,false)
  assert.equal(current.assessment.onlyTestGaps,true,JSON.stringify(current.assessment.gaps))
  const {jobId}=await send('editor.verify',{id,version:current.version,mode,filter,confirmed:true})
  await tick()
  const run=await send('editor.result',{id,jobId})
  assert.equal(run.status,'done',run.error)
  const verified=await send('acceptance.get',{id})
  assert.equal(verified.assessment.eligible,true,JSON.stringify(verified.assessment.gaps))
  writeFileSync(join(w.a,path),'class Gate { int changed; }')
  assert.equal((await send('acceptance.get',{id})).assessment.eligible,false)
})
