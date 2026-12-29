import test from 'node:test'
import assert from 'node:assert/strict'
import {repairFixture} from './quality-fixture.mjs'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const prompt='当前项目需要重新整理下，2048 玩法可以删除，一点不留，保留茶肆与共享功能'
const folder='Assets/Game/Modules/Puzzle2048', entry='Assets/Game/Menu.cs', shared='Assets/Game/Shared.cs'
const criterion='删除 2048 全部模块与入口，保留共享功能'
const tasks=[
  {role:'code',access:'full',task:criterion,criterion,dependsOn:[]},
  {role:'test',access:'read',task:'检查茶肆功能并报告缺口',criterion:'复核茶肆入口',dependsOn:['code']}
]
const goal={kind:'implementation',original:prompt,criteria:[criterion],targets:[
  {role:'code',action:'delete',path:folder},
  {role:'code',action:'modify',path:entry,absent:'Puzzle2048'},
  {role:'code',action:'preserve',path:shared}
],tests:[{mode:'playmode',filter:'Tea'}]}
const fake='已完成，137 个候选移除文件，计划 71 条，实际执行 0 项\n'+('diff --git a/Fake.cs b/Fake.cs\n'.repeat(200))
async function fixture(t,rows=tasks,run,extra={}){
  const w=workspace(t,{...extra,run:async req=>{
    if(req.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'先梳理再实施',tasks:rows.map(({access,...row})=>row)})}
    if(req.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'全部通过',reviews:rows.map(({role})=>({role,decision:'pass',evidence:'建议通过'}))})}
    return run?.(req,w.a)??{result:fake}
  }})
  const path=w.a,send=(action,p)=>w.send(action,{path,...p})
  execFileSync('git',['init','-q'],{cwd:dirname(path),windowsHide:true})
  mkdirSync(join(path,folder),{recursive:true})
  for(let i=0;i<40;i++){
    writeFileSync(join(path,folder,i+'.cs'),'Puzzle2048 '+i)
    writeFileSync(join(path,folder,i+'.cs.meta'),'guid: '+i)
  }
  for(const f of [folder+'.meta',entry+'.meta',shared,shared+'.meta'])writeFileSync(join(path,f),'keep '+f)
  writeFileSync(join(path,entry),'Tea Puzzle2048')
  await w.open(path)
  const scope='project', config=(await send('agents',{scope})).profiles.code
  await send('agent.save',{scope,role:'code',revision:config.revision,config:{...config,access:'full'}})
  const state=await send('state'), revisions=Object.fromEntries(Object.entries(state.agents).map(([id,a])=>[id,a.revision]))
  const opts={revisions,branch:state.project.git.branch,contextToken:state.context.token,parallel:state.parallelFullAccess}
  const plan=async()=>w.done(await send('start',{role:'lead',plan:true,prompt,criteria:[criterion]}))
  const approve=(root,extras={})=>send('dispatch.approve',{id:root.id,version:root.dispatch.version,approved:true,...opts,tasks:rows,...extras})
  const get=id=>send('acceptance.get',{id})
  const accept=async id=>{
    const record=await get(id)
    return send('acceptance.review',{id,version:record.version,decision:'accept',items:record.criteria.map(()=>({status:'pass',evidence:'全部勾选'}))})
  }
  return {...w,send,plan,approve,get,accept,opts}
}

test('2048 · 主控把实际删除改成方案，full 也必须在派发前拦截并保留草稿',async t=>{
  const w=await fixture(t,[{...tasks[0],task:'仅提出建议，不写入文件，不操作编辑器或修改项目设置',criterion:'逐文件删除方案覆盖所有范围'}])
  const plan=await w.plan()
  assert.equal(plan.status,'review')
  await assert.rejects(w.approve(plan).then(w.done),/程序.*(实施|写入|方案)/)
  assert.equal((await w.send('detail',{id:plan.id})).status,'review')
  assert.equal(w.calls.length,1)
})

test('2048 · 模型长报告假 diff 和成功自述不能打开依赖或绕过直接验收',async t=>{
  const w=await fixture(t)
  const root=await w.plan()
  const done=await w.done(await w.approve(root,{goal}))
  assert.equal(done.status,'done')
  const [code,qa]=done.dispatch.tasks
  await assert.rejects(w.accept(code.id),/未实施|目标文件/)
  assert.equal(qa.status,'stopped')
  assert.equal(w.calls.length,3)
  await assert.rejects(w.accept(root.id),/未实施|目标文件/)
  assert.match(done.outcome,/未实施 · 目标文件变更 0 个/)
  assert.match((await w.send('acceptance.report',{id:root.id})).markdown,/未实施/)
})

const xml=(id,failed=0)=>Buffer.from('<test-run id="'+id+'" result="'+(failed?'Failed':'Passed')+
  '" total="2" passed="'+(2-failed)+'" failed="'+failed+'" skipped="0" inconclusive="0"/>').toString('base64')
async function implement(t){
  let failure=0,n=0
  const w=await fixture(t,tasks,(req,path)=>{
    assert.ok(req.prompt.includes(prompt))
    if(req.writable){
      rmSync(join(path,folder),{recursive:true})
      rmSync(join(path,folder+'.meta'))
      writeFileSync(join(path,entry),'Tea')
    }
    return {result:'完成'}
  },{verifyEditor:async({mode,filter})=>{
    const runId='teacase000'+(++n)
    return {proof:{mode,filter,runId,version:'6000.3.24f1',at:Date.now()},attachment:{kind:'nunit',base64:xml(runId,failure)}}
  }})
  const root=await w.done(await w.approve(await w.plan(),{goal}))
  assert.deepEqual(root.dispatch.tasks.map(r=>r.status),['done','done'])
  async function verify(id,mode='playmode',filter='Tea',failed=0){
    failure=failed
    const {jobId}=await w.send('editor.verify',{id,version:(await w.get(id)).version,mode,filter,confirmed:true})
    await tick()
    const result=await w.send('editor.result',{id,jobId})
    assert.equal(result.status,'done',result.error)
  }
  const recheck=()=>w.send('dispatch.resummarize',{id:root.id,version:root.dispatch.version,confirmed:true,
    revision:w.opts.revisions.lead,contextToken:w.opts.contextToken}).then(w.done)
  return {...w,root,verify,recheck,id:root.id,qa:root.dispatch.tasks[1].id}
}

test('2048 · 真实删除 82 个文件变更，要求匹配测试成员实测，人工通过后重启、报告和列表一致，改动即过期',async t=>{
  const w=await implement(t),{id}=w
  const initial=await w.get(id)
  assert.equal(initial.assessment.changes.length,82)
  assert.match(initial.assessment.outcome,/已变更 · 待验证/)
  await assert.rejects(w.accept(id),/测试|验证/)
  await w.verify(w.qa,'editmode')
  await w.verify(w.qa,'playmode','Other')
  await assert.rejects(w.accept(id),/playmode|验证/i)
  await w.verify(w.qa)
  assert.equal((await w.get(id)).verdict,'pending')
  assert.equal((await w.get(id)).delivery.unity.status,'recorded')
  assert.equal((await w.accept(id)).verdict,'accepted')
  w.restart()
  const check=async verdict=>{
    assert.equal((await w.get(id)).verdict,verdict)
    assert.equal((await w.send('detail',{id})).verdict,verdict)
    assert.equal((await w.send('state')).tasks.find(row=>row.id===id).verdict,verdict)
    assert.equal((await w.send('history')).items.find(row=>row.id===id).verdict,verdict)
    const {markdown}=await w.send('acceptance.report',{id})
    for(const text of [prompt,'Menu.cs',w.qa,'teacase0003',verdict==='accepted'?'验收通过':'需复验'])assert.ok(markdown.includes(text),text)
  }
  await check('accepted')
  writeFileSync(join(w.a,entry),'Tea Puzzle2048')
  await check('stale')
  assert.ok(!(await w.send('history',{verdict:'accepted'})).items.some(row=>row.id===id))
  await assert.rejects(w.accept(id),/复验|变化/)
  await assert.rejects(w.accept((await w.recheck()).id),/复验|变化/)
})

test('2048 · 上传 XML 不能冒充实跑，移除失败或重新汇总仍阻止通过，只有匹配范围复测能消除失败',async t=>{
  const w=await implement(t),{id}=w
  await w.send('acceptance.attach',{id,version:0,kind:'nunit',base64:xml('user'),editor:{mode:'playmode',filter:'Tea'}})
  await assert.rejects(w.accept(id),/测试|验证/)
  await w.verify(id,'playmode','Tea',1)
  const record=await w.get(id)
  assert.equal(record.assessment.tests.status,'failed')
  await w.send('acceptance.detach',{id,version:record.version,fileId:record.files.at(-1).id})
  assert.equal((await w.get(id)).assessment.tests.status,'failed')
  const next=await w.recheck()
  assert.equal((await w.get(next.id)).assessment.tests.status,'failed')
  assert.match(next.dispatch.conclusion,/需修改.*测试失败/)
  assert.match(w.calls.at(-1).prompt,/需修改.*测试失败/)
  await assert.rejects(w.accept(next.id),/失败|需修改/)
  await w.verify(w.qa)
  const final=await w.accept(next.id)
  assert.equal(final.verdict,'accepted')
  assert.ok(final.assessment.tests.runs.some(r=>r.detached&&r.summary.failed))
})

test('a lost execution baseline cannot be replaced with a final snapshot or a passing test',async t=>{
  const w=await implement(t),{id}=w
  await w.verify(id)
  assert.equal((await w.get(id)).assessment.eligible,true)
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  db.prepare("UPDATE implementation_runs SET baseline='{}' WHERE task=?").run(w.root.dispatch.tasks[0].id)
  await assert.rejects(w.accept(id),/证据不足|基线/)
  const a=(await w.get(id)).assessment
  assert.match(a.outcome,/证据不足/)
  assert.doesNotMatch(a.outcome,/变更 0 个/)
})

test('selecting or clearing a final delivery invalidates old tests even after another summary',async t=>{
  const w=await implement(t),{id}=w
  await w.verify(w.qa)
  const first=await w.get(id)
  assert.equal(first.assessment.eligible,true)
  const choice=first.delivery.options.find(x=>x.path===entry)
  assert.ok(choice)
  const select=(version,keys)=>w.send('acceptance.select',{id,version,keys,confirmed:true})
  const chosen=await select(first.version,[choice.key])
  await assert.rejects(w.accept(id),/验证|复验/)
  await select(chosen.version,[])
  await assert.rejects(w.accept(id),/验证|复验/)
  await assert.rejects(w.accept((await w.recheck()).id),/验证|复验/)
})

test('a failing sibling summary invalidates the original green run and requires fresh human approval',async t=>{
  const w=await implement(t)
  await w.verify(w.qa)
  assert.equal((await w.accept(w.id)).verdict,'accepted')
  const other=await w.recheck()
  await w.verify(other.id,'playmode','Tea',1)
  const sibling=await w.recheck()
  await assert.rejects(w.accept(sibling.id),/失败|需修改/)
  await assert.rejects(w.accept(w.id),/失败|需修改/)
  await w.verify(w.qa)
  const pending=await w.get(w.id)
  assert.equal(pending.assessment.eligible,true)
  assert.notEqual(pending.verdict,'accepted')
  assert.equal((await w.accept(w.id)).verdict,'accepted')
})

test('an empty manual override cannot erase the explicit type or replace a previously required test',async t=>{
  const w=await fixture(t)
  const input={role:'lead',plan:true,prompt:'处理游戏菜单',goal,criteria:[criterion]}
  const root=await w.done(await w.send('start',input))
  const rows=tasks.map(r=>({...r,access:'read',kind:'report'}))
  await assert.rejects(w.approve(root,{tasks:rows,goal:{}}).then(w.done),/实施|程序|写入/)
  await assert.rejects(w.approve(root,{goal:{...goal,tests:[{mode:'editmode',filter:''}]}}).then(w.done),/必测|PlayMode/)
  assert.equal(w.calls.length,1)
})

test('one asset and its metadata cannot masquerade as removal of a full feature',async t=>{
  const w=await fixture(t)
  const plan=await w.plan()
  const targets=[folder+'/0.cs',folder+'/0.cs.meta'].map(path=>({role:'code',action:'delete',path}))
  await assert.rejects(w.approve(plan,{goal:{...goal,targets:[...targets,...goal.targets.slice(1)]}}).then(w.done),/模块|目录/)
})

test('a completed implementation with all targets already absent is for verification only',async t=>{
  const w=await fixture(t)
  rmSync(join(w.a,folder),{recursive:true})
  rmSync(join(w.a,folder+'.meta'))
  writeFileSync(join(w.a,entry),'Tea')
  const root=await w.done(await w.approve(await w.plan(),{goal}))
  assert.match(root.outcome,/无需改动，待核实/)
  await assert.rejects(w.accept(root.id),/无需改动/)
})

test('a stale implementation retained on rework must not unlock dependent verification',async t=>{
  const w=await implement(t)
  writeFileSync(join(w.a,entry),'Puzzle2048')
  const before=w.calls.length
  const next=await w.done(await w.send('dispatch.rework',{...w.opts,id:w.id,version:w.root.dispatch.version,
    approved:true,tasks:[{role:'code',action:'keep'},{role:'test',action:'retest',access:'read',feedback:'核对改动'}]}))
  assert.equal(next.dispatch.tasks[1].status,'stopped')
  assert.equal(w.calls.length,before+1)
})

test('reopening an interrupted worker shows the observed delta but never certifies attribution or starts testing it',async t=>{
  const w=await fixture(t)
  const job=await w.run({role:'code',...w.opts,writable:true,fullAccess:true,prompt,goal})
  // Simulate losing the process between the shell write and the end scan.
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  db.prepare("UPDATE tasks SET body=json_set(body,'$.status','running') WHERE id=?").run(job.id)
  db.prepare('UPDATE implementation_runs SET result=NULL WHERE task=?').run(job.id)
  writeFileSync(join(w.a,entry),'Tea')
  w.restart()
  const reopened=await w.send('detail',{id:job.id})
  assert.equal(reopened.status,'stopped')
  assert.match(reopened.outcome,/证据不足/)
  assert.deepEqual(reopened.assessment.changes.map(c=>c.path),[entry])
  assert.equal(reopened.assessment.eligible,false)
  await assert.rejects(w.send('editor.verify',{id:job.id,mode:'playmode',filter:'Tea',version:0,confirmed:true}),/已完成/)
})

test('a source-like directory is rejected while the plan is still editable',async t=>{
  const w=await fixture(t)
  const scope='project',profile=(await w.send('agents',{scope})).profiles.code
  const {profile:updated}=await w.send('agent.save',{scope,role:'code',revision:profile.revision,config:{...profile,access:'write'}})
  const root=await w.done(await w.send('start',{role:'lead',plan:true,prompt:'修复菜单'}))
  const dir='Assets/Game/Dir.cs'
  mkdirSync(join(w.a,dir))
  const tasks=[{role:'code',task:'修复菜单',criterion:'只执行一次',access:'write',dependsOn:[]}]
  await assert.rejects(w.approve(root,{tasks,revisions:{...w.opts.revisions,code:updated.revision},
    goal:{...goal,targets:[{role:'code',action:'modify',path:dir}]}}).then(w.done),/程序.*普通写入/)
  assert.equal((await w.send('detail',{id:root.id})).status,'review')
  assert.equal(w.calls.length,1)
})

test('repair acceptance needs the original assertion and the exact unchanged test plus mates, even after an accepted review',async t=>{
  for(const name of ['Assets/Tests/Entry.cs','Assets/Tests/Entry.cs.meta','Assets/Game/Tea.cs.meta','Assets/Game/Tea.cs']){
    const w=await repairFixture(t)
    const done=await w.until((await w.approve()).runId)
    const id=done.newTaskId,read=()=>w.send('acceptance.get',{id})
    const record=await read()
    const accept=version=>w.send('acceptance.review',{id,version,decision:'accept',
      items:record.criteria.map(()=>({status:'pass',evidence:'逐项核对完毕'}))})
    assert.equal((await accept(record.version)).verdict,'accepted')
    writeFileSync(join(w.path,name),w.read(name)+' ')
    const stale=await read()
    assert.equal(stale.verdict,'stale',name)
    assert.equal(stale.assessment.eligible,false)
    assert.equal(stale.assessment.accepted,false)
    if(name.includes('/Tests/')){
      assert.equal(stale.assessment.tests.status,'passed')
      assert.equal(stale.assessment.correction.status,'unverified')
    }
    await assert.rejects(accept(stale.version),/复验|纠错|开发验收/)
  }
})
test('repair cannot be certified by a new summary after the trusted probe or final reports are lost',async t=>{
  const w=await repairFixture(t)
  const done=await w.until((await w.approve()).runId),id=done.newTaskId
  const original=await w.send('detail',{id})
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{db.prepare("UPDATE correction_runs SET body=json_remove(body,'$.probe') WHERE runId=?").run(done.runId)}
  finally{db.close()}
  const record=await w.send('acceptance.get',{id})
  assert.equal(record.assessment.tests.status,'passed')
  assert.equal(record.assessment.eligible,false)
  const live=await w.send('state')
  const next=await w.done(await w.send('dispatch.resummarize',{id,version:original.dispatch.version,
    revision:live.agents.lead.revision,contextToken:live.context.token,confirmed:true}))
  const result=await w.send('acceptance.get',{id:next.id})
  assert.equal(result.assessment.correction.status,'unverified')
  assert.equal(result.assessment.eligible,false)
})
