import test from 'node:test'
import assert from 'node:assert/strict'
import {repairFixture} from './quality-fixture.mjs'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const file='Assets/Tea.cs',prompt='修复茶肆入口重复触发',criterion='茶肆入口只响应一次'
const goalFor=role=>({kind:'implementation',original:prompt,criteria:[criterion],
  targets:[{role,action:'modify',path:file}],tests:[{mode:'playmode',filter:'Tea.Entry'}]})
const row={role:'code',task:prompt,criterion,dependsOn:[]}

// Keep grants, scheduler, SQLite, disk inspections and review RPCs real.
async function studio(t,run,roles=['code']){
  const w=workspace(t,{run}),path=w.a,scope='project'
  const send=(action,p)=>w.send(action,{path,...p})
  writeFileSync(join(path,file),'class Tea {}')
  writeFileSync(join(path,file+'.meta'),'guid: tea')
  await w.open(path)
  for(const role of roles){
    const profile=(await send('agents',{scope})).profiles[role]
    await send('agent.save',{scope,role,revision:profile.revision,config:{...profile,access:'full'}})
  }
  const state=await send('state')
  const revisions=Object.fromEntries(Object.entries(state.agents).map(([role,a])=>[role,a.revision]))
  const options={branch:state.project.git.branch,revisions,contextToken:state.context.token}
  const start=(role='code',extra={})=>send('start',{...options,role,prompt,goal:goalFor(role),writable:true,fullAccess:true,...extra})
  const review=async id=>{
    const {criteria,version}=await send('acceptance.get',{id})
    return send('acceptance.review',{id,version,decision:'accept',items:criteria.map(()=>({status:'pass',evidence:'已逐项核对'}))})
  }
  const batch=(action,task,tasks,extra={})=>send(action,{...options,id:task.id,version:task.dispatch.version,parallel:false,
    approved:true,tasks,...extra}).then(w.done)
  return {...w,send,start,review,batch}
}

test('single implementation cannot run read-only, without a test method, or with an unsupported workspace write',async t=>{
  const w=await studio(t,undefined,[])
  const goal=goalFor('code')
  const check=patch=>w.start('code',{fullAccess:false,...patch}).then(w.done)
  await assert.rejects(check({writable:false}),/写入|只读|实施/)
  await assert.rejects(check({goal:{...goal,tests:[]}}),/必测|验证/)
  await assert.rejects(check({goal:{...goal,targets:[{role:'code',action:'modify',path:'Assets/Tea.prefab'}]}}),/普通写入|权限/)
  assert.equal(w.calls.length,0)
  assert.equal((await w.send('state')).tasks.length,0)
})

test('explicit advisory scope permits a read-only report and manual review',async t=>{
  const w=await studio(t,async()=>({result:'方案包括入口和共享依赖，不执行改动。'}))
  const request='只出删除方案，不修改文件'
  const task=await w.done(await w.send('start',{role:'code',prompt:request}))
  assert.equal(task.profile.access,'read')
  assert.equal(task.goal.kind,'report')
  assert.equal((await w.review(task.id)).verdict,'accepted')
})

test('failed worker still exposes its actual partial write across a service restart',async t=>{
  const w=await studio(t,async req=>{
    writeFileSync(join(req.cwd,file),'class Tea { bool pending; }')
    throw Error('连接断开')
  })
  const task=await w.done(await w.start())
  assert.equal(task.status,'failed')
  assert.match(task.error,/连接断开/)
  assert.deepEqual(task.assessment.changes.map(c=>[c.path,c.type]),[[file,'modify']])
  assert.equal(task.assessment.eligible,false)
  w.restart()
  const restored=await w.send('detail',{id:task.id})
  assert.deepEqual(restored.assessment.changes,task.assessment.changes)
  assert.equal((await w.send('state')).tasks[0].outcome,restored.outcome)
  assert.ok((await w.send('acceptance.report',{id:task.id})).markdown.includes(file))
  await assert.rejects(w.review(task.id),/已完成|中断|失败/)
})

test('a confirmed follow-up after analysis cannot turn an unfinished implementation into a report',async t=>{
  const w=await studio(t,async()=>({result:'仅完成分析，尚未写入'}))
  const first=await w.done(await w.start())
  w.restart()
  const next=await w.done(await w.start('code',{continueFrom:first.id,prompt:'范围确认，继续',goal:undefined}))
  assert.equal(next.round,2)
  assert.equal(next.goal.original,prompt)
  assert.equal(next.goal.kind,'implementation')
  assert.deepEqual(next.goal.targets,first.goal.targets)
  assert.deepEqual(next.goal.tests,first.goal.tests)
  assert.match(next.outcome,/未实施/)
  await assert.rejects(w.review(next.id),/未实施|目标文件/)
})

test('a read-only consultation does not authorize a write or erase the original goal when work resumes',async t=>{
  const w=await studio(t,async()=>({result:'已列出检查点'}))
  const first=await w.done(await w.start())
  const consultation={continueFrom:first.id,prompt:'只出方案，不修改文件',goal:undefined}
  await assert.rejects(w.start('code',consultation).then(w.done),/写入|只读|方案/)
  const report=await w.done(await w.start('code',{...consultation,writable:false,fullAccess:false}))
  assert.deepEqual(report.resumeGoal,first.goal)
  assert.equal(report.profile.access,'read')
  assert.equal(report.goal.kind,'report')
  assert.equal((await w.review(report.id)).verdict,'accepted')
  await assert.rejects(w.review(first.id),/未实施|目标文件/)
  w.restart()
  const resumed=await w.done(await w.start('code',{continueFrom:report.id,prompt:'范围确认，继续原任务',goal:undefined}))
  assert.equal(resumed.round,3)
  assert.equal(resumed.goal.original,prompt)
  assert.deepEqual(resumed.goal.targets,first.goal.targets)
  assert.deepEqual(resumed.goal.tests,first.goal.tests)
  await assert.rejects(w.review(resumed.id),/未实施|目标文件/)
})

test('concurrent writers with the same approved target cannot claim one shared write as independent evidence',async t=>{
  const release=Promise.withResolvers()
  t.after(async()=>{release.resolve();await tick()})
  const w=await studio(t,async()=>{await release.promise;return {result:'完成'}},['code','art'])
  await w.send('parallel.set',{enabled:true})
  const first=await w.start(),second=await w.start('art')
  await tick()
  assert.equal(w.calls.length,2)
  writeFileSync(join(w.a,file),'class Tea { bool entered; }')
  release.resolve()
  for(const job of [first,second]){
    const task=await w.done(job)
    assert.equal(task.status,'done')
    assert.match(task.outcome,/证据不足/)
    assert.match(task.assessment.gaps.join(' '),/并行|归属|冲突/)
    await assert.rejects(w.review(task.id),/证据不足|并行|归属|冲突/)
  }
})

test('template and edited checklist retain implementation intent even when a caller submits a report-only override',async t=>{
  const w=await studio(t)
  const template=await w.send('workflow.save',{name:'入口清理',tasks:[row]})
  const draft=await w.done(await w.send('workflow.apply',{...template,prompt}))
  const tasks=[{...row,task:'仅提出建议，不写入文件',criterion:'方案覆盖所有入口',access:'full'}]
  const saved=await w.send('dispatch.save',{id:draft.id,version:draft.dispatch.version,tasks})
  w.restart()
  const restored=await w.send('detail',{id:saved.id})
  assert.equal(restored.dispatch.version,saved.version)
  assert.equal(restored.dispatch.tasks[0].task,tasks[0].task)
  await assert.rejects(w.batch('dispatch.approve',restored,tasks,{goal:{kind:'report'}}),/实施|程序|方案/)
  assert.equal((await w.send('detail',{id:saved.id})).goal.original,prompt)
  assert.equal(w.calls.length,0)
})

test('rework must retain the original scope, refuse downgraded grants and measure only this round',async t=>{
  let writes=0
  const w=await studio(t,async req=>{
    if(req.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'建议通过',reviews:[]})}
    if(!writes++)writeFileSync(join(req.cwd,file),'class Tea { bool entered; }')
    return {result:'已完成'}
  })
  const template=await w.send('workflow.save',{name:'修复入口',tasks:[row]})
  const draft=await w.done(await w.send('workflow.apply',{...template,prompt}))
  const first=await w.batch('dispatch.approve',draft,[{...row,access:'full'}],{goal:goalFor('code')})
  const redo=access=>w.batch('dispatch.rework',first,[{role:'code',action:'revise',access,feedback:'继续实施，处理二次点击'}])
  await assert.rejects(redo('read'),/程序|实施|写入/)
  const next=await redo('full')
  assert.equal(next.status,'done',next.error)
  assert.equal(next.dispatch.edition,2)
  assert.deepEqual(next.goal,first.goal)
  assert.deepEqual(next.goal.tests,[{mode:'playmode',filter:'Tea.Entry'}])
  assert.equal(first.assessment.changes.length,1)
  assert.equal(next.assessment.changes.length,0)
  assert.match(next.outcome,/未实施/)
  await assert.rejects(w.review(next.id),/未实施|目标文件/)
  w.restart()
  const old=await w.send('acceptance.get',{id:first.id})
  assert.equal(old.assessment.changes.length,1)
  assert.deepEqual((await w.send('detail',{id:next.id})).goal,next.goal)
})

test('recovering an interrupted summary keeps the original writer and its evidence without granting another write',async t=>{
  let interrupt=true
  const w=await studio(t,async req=>{
    if(req.outputSchema?.properties.reviews){
      if(interrupt)throw Error('主控连接中断')
      return {result:JSON.stringify({summary:'建议通过',reviews:[]})}
    }
    writeFileSync(join(req.cwd,file),'class Tea { bool entered; }')
    return {result:'完成'}
  })
  const template=await w.send('workflow.save',{name:'修复入口',tasks:[row]})
  const draft=await w.done(await w.send('workflow.apply',{...template,prompt}))
  const first=await w.batch('dispatch.approve',draft,[{...row,access:'full'}],{goal:goalFor('code')})
  assert.equal(first.status,'failed')
  const writer=first.dispatch.tasks[0]
  assert.equal(writer.status,'done')
  w.restart()
  interrupt=false
  const next=await w.batch('dispatch.rework',first,[{role:'code',sourceId:writer.id,action:'keep'}])
  assert.equal(next.status,'done',next.error)
  assert.equal(next.dispatch.tasks[0].id,writer.id)
  assert.equal(w.calls.filter(r=>r.writable).length,1)
  assert.equal(next.goal.original,prompt)
  assert.deepEqual(next.assessment.changes.map(c=>c.path),[file])
  await assert.rejects(w.review(next.id),/测试|验证/)
})

test('a historical accepted plan retains the human record but no review or re-summary can invent implementation evidence',async t=>{
  const summary='137 个候选移除文件，实际改动 0 个，计划 71 条，测试执行 0 项'
  const w=await studio(t,async req=>({result:req.outputSchema?.properties.reviews?
    JSON.stringify({summary,reviews:[{role:'code',decision:'pass',evidence:'建议通过'}]}):'已交付方案'}))
  const advice={...row,task:'仅提出建议，不写入文件',criterion:'方案覆盖所有候选文件'}
  const template=await w.send('workflow.save',{name:'整理清单',tasks:[advice]})
  const draft=await w.done(await w.send('workflow.apply',{...template,prompt:'只出删除方案，不修改文件'}))
  const first=await w.batch('dispatch.approve',draft,[{...advice,access:'read'}])
  const original=await w.review(first.id)
  assert.equal(original.verdict,'accepted')

  // Emulate the pre-migration shape inside this disposable database only.
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const lookup=db.prepare('SELECT body FROM acceptance WHERE task=?')
  const oldReview=lookup.get(first.id).body
  for(const {id,body} of db.prepare('SELECT id,body FROM tasks').all()){
    const task=JSON.parse(body)
    delete task.goal
    delete task.outcome
    if(id===first.id)task.prompt='当前项目需要重新整理下，2048 玩法可以删除，一点不留'
    db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(task),id)
  }
  w.restart()
  const state=await w.send('acceptance.get',{id:first.id})
  assert.deepEqual(state.history,original.history)
  assert.notEqual(state.verdict,'accepted')
  assert.equal(state.assessment.eligible,false)
  const outcome='仅交付方案 · 目标文件变更 0 个 · 计划 71 条 · 实跑 0 项 · 不满足开发验收'
  assert.equal(state.assessment.outcome,outcome)
  assert.equal((await w.send('state')).tasks.find(task=>task.id===first.id).outcome,outcome)
  assert.ok((await w.send('acceptance.report',{id:first.id})).markdown.includes(outcome))
  await assert.rejects(w.review(first.id),/基线|不满足开发验收/)
  const live=await w.send('state')
  const next=await w.done(await w.send('dispatch.resummarize',{id:first.id,version:first.dispatch.version,
    revision:live.agents.lead.revision,contextToken:live.context.token,confirmed:true}))
  await assert.rejects(w.review(next.id),/基线|证据不足|不满足开发验收/)
  assert.equal(lookup.get(first.id).body,oldReview)
})

test('repair records one ordinary worker baseline and final scan even when the proposal is refused',async t=>{
  for(const denied of [false,true]){
    const w=await repairFixture(t,denied?{propose:async()=>({result:'{"original":"clicks","replacement":"Exit()"}'})}:{})
    const run=await w.until((await w.approve()).runId)
    assert.equal(run.phase,denied?'blocked':'awaiting_review')
    const db=new DatabaseSync(join(w.profile,'studio.sqlite'),{readOnly:true})
    try{
      const entries=db.prepare('SELECT task,baseline,result FROM implementation_runs').all()
      assert.equal(entries.length,2)
      const item=entries.find(e=>e.task===run.writerId)
      const before=JSON.parse(item.baseline),after=JSON.parse(item.result)
      assert.equal(before.batchId,run.newTaskId)
      assert.equal(before.role,'code')
      assert.equal(after.beforeFingerprint,before.fingerprint)
      assert.equal(after.changes.length,denied?0:1)
      assert.equal(after.gaps.length===0,!denied)
      assert.equal(denied,w.read()===w.original)
      const child=await w.send('detail',{id:run.writerId})
      assert.equal(child.profile.access,'write')
      assert.ok(!child.fullAccess)
      assert.equal(child.status,denied?'failed':'done')
      const events=db.prepare('SELECT state FROM correction_events WHERE runId=? ORDER BY seq').all(run.runId).map(e=>e.state)
      assert.ok(events.indexOf('reproduced')>=0&&events.indexOf('linked')>events.indexOf('reproduced'))
      assert.equal(events.filter(s=>s==='written').length,denied?0:1)
      if(!denied)assert.ok(events.indexOf('summarized')>events.indexOf('written')&&events.indexOf('attached')>events.indexOf('summarized'))
    }finally{db.close()}
  }
})
