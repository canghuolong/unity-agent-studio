import test from 'node:test'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const assignment=(role,dependsOn=[])=>({role,task:'工作 '+role,criterion:'核对 '+role,dependsOn})
const plan=(tasks)=>JSON.stringify({summary:'先制作资源，后验收',tasks})
const summary=tasks=>JSON.stringify({summary:'按实际结果验收',reviews:tasks.map(({role})=>({role,decision:'pass',evidence:'复核 '+role}))})
const response=result=>({result})
const roles=['design','art','audio','code','test','review']
const isPlan=request=>request.outputSchema?.properties?.tasks
const isSummary=request=>request.outputSchema?.properties?.reviews
const waitUntil=async fn=>{
  for(let i=0;i<100;i++){if(await fn())return;await tick()}
  throw Error('未等到预期状态')
}
async function flow(t,tasks=roles.map(r=>assignment(r)),options={}){
  const order=[]
  const w=workspace(t,{...options.services,run:async req=>{
    if(isPlan(req)){
      await options.onPlan?.(req)
      return response(options.first??plan(tasks))
    }
    if(isSummary(req))return response(options.last??summary(tasks))
    const task=req.prompt.split('\n用户任务\n').at(-1)
    order.push(task)
    if(options.run)return options.run(req,task)
    if(req.renderSound)await req.renderSound({preset:'coin',seed:42,pitch:0,level:68,durationMs:510})
    return response('交付 '+task)
  }})
  const path=w.a,scope='project',send=(action,p)=>w.send(action,{path,...p})
  await w.open(path)
  async function setRole(role,access){
    const config=(await send('agents',{scope})).profiles[role]
    await send('agent.save',{scope,role,revision:config.revision,config:{...config,access}})
  }
  for(const [role,access] of Object.entries(options.access||{}))await setRole(role,access)
  const detail=job=>send('detail',{id:job.id})
  const create=async (extras={})=>{
    const job=await send('start',{role:'lead',plan:true,prompt:'设计一套拾取反馈',...extras})
    return w.done(job)
  }
  const approval=async (root,extra={})=>{
    const state=await w.send('state')
    const revisions=Object.fromEntries(Object.entries(state.agents).map(([id,a])=>[id,a.revision]))
    return {id:root.id,version:root.dispatch.version,approved:true,parallel:state.parallelFullAccess,
      branch:state.project?.git.branch,contextToken:state.context.token,revisions,
      tasks:root.dispatch.tasks.map(item=>{
        const access=state.agents[item.role].access
        return {access:access==='write'?'read':access,...item,...(item.role==='audio'?{renderAudio:true}:{})}
      }),...extra}
  }
  const approve=async (root,extra)=>send('dispatch.approve',await approval(root,extra))
  return {...w,path,send,create,approval,approve,detail,setRole,order}
}

test('lead creates a persistent read-only review without starting workers, even with saved full access',async t=>{
  const w=await flow(t,[assignment('art'),assignment('code',['art'])],{access:{lead:'full'}})
  const root=await w.create({criteria:['资源名称符合规范']})
  assert.equal(root.status,'review')
  assert.equal(root.dispatch.phase,'review')
  assert.equal(root.dispatch.tasks.length,2)
  assert.equal(root.dispatch.tasks[1].dependsOn[0],'art')
  assert.equal(w.calls.length,1)
  assert.equal(w.calls[0].writable,false)
  assert.ok(!w.calls[0].fullAccess)
  assert.ok(isPlan(w.calls[0]))
  assert.equal((await w.send('state')).fullAccessUsed,false)
  assert.equal((await w.send('state')).tasks[0].dispatchPhase,'review')
  await assert.rejects(w.send('acceptance.get',{id:root.id}),/完成/)
  const request=await w.approval(root)
  request.tasks[0].task='改过的任务'
  await w.send('dispatch.save',request)
  w.restart()
  const edited=await w.detail(root)
  assert.equal(edited.dispatch.tasks[0].task,'改过的任务')
  assert.ok(edited.dispatch.version>root.dispatch.version)
  assert.equal(w.calls.length,1)
  await assert.rejects(w.send('dispatch.approve',request),/版本|更新/)
  await w.send('dispatch.cancel',{id:root.id,version:edited.dispatch.version})
  assert.equal((await w.detail(root)).status,'stopped')
  await assert.rejects(w.approve(edited),/审核|失效|取消/)
  assert.equal(w.calls.length,1)
})

test('a plan is lead only and cannot bypass review using ordinary team, grant or other flags',async t=>{
  const w=await flow(t)
  for(const mode of [{role:'art'},{team:true},{writable:true},{fullAccess:true},{plan:'yes'},{learn:true}]){
    await assert.rejects(w.send('start',{role:'lead',prompt:'拒绝越权',plan:true,...mode}),/派发|主控|拆解/)
  }
  assert.equal(w.calls.length,0)
})
test('invalid JSON, fabricated roles or grants produce an editable empty review, never an implicit approval',async t=>{
  const w=await flow(t,[],{first:'我直接给程序下命令'})
  const root=await w.create()
  assert.equal(root.status,'review')
  assert.deepEqual(root.dispatch.tasks,[])
  assert.ok(root.dispatch.notice)
  await assert.rejects(w.approve(root),/任务|角色/)
  assert.equal(w.calls.length,1)
  const row={...assignment('art'),access:'read'}
  await w.approve(root,{tasks:[row]})
  assert.equal((await w.done(root)).status,'done')
  assert.deepEqual(w.order,['工作 art'])
})
test('review rejects stale project, bad versions, unauthorized permissions, cycles, unknown roles and replays atomically',async t=>{
  const w=await flow(t,[assignment('art'),assignment('test')])
  const root=await w.create()
  assert.equal(root.status,'review')
  const ok=await w.approval(root)
  const [a,b]=ok.tasks
  for(const change of [
    {path:w.b},{approved:1},{approved:false},{approved:undefined},{version:0},{parallel:true},{contextToken:'bad'},
    {revisions:{}},{tasks:[]},{tasks:[a,a]},{tasks:[{...a,role:'lead'}]},{tasks:[{...a,role:'unknown'}]},
    {tasks:[{...a,access:'full'}]},{tasks:[{...a,access:'write'}]},{tasks:[{...a,task:' '}]},
    {tasks:[{...a,dependsOn:['test']}]},{tasks:[{...a,dependsOn:['test']},{...b,dependsOn:['art']}]},
    {tasks:[{...a,criterion:''}]},{tasks:[{...a,access:'isolated',fullAccess:true}]}
  ]){
    await assert.rejects(w.send('dispatch.approve',{...ok,...change}))
    assert.equal(w.calls.length,1)
    assert.equal((await w.detail(root)).status,'review')
  }
  await w.setRole('art','full')
  await assert.rejects(w.send('dispatch.approve',ok),/配置|权限|设置/)
  const edited=await w.approval(root)
  const results=await Promise.allSettled([w.send('dispatch.approve',edited),w.send('dispatch.approve',edited)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  await w.done(root)
  assert.equal(w.calls.length,4)
})

test('approved rows honour roles, run three in parallel, only feed declared prerequisites and return for unified human acceptance',async t=>{
  const tasks=[assignment('test',['art']),assignment('art'),assignment('code'),assignment('design'),assignment('review',['test'])]
  const hold=Promise.withResolvers()
  let active=0,max=0
  const w=await flow(t,tasks,{access:{lead:'full',art:'full',code:'full',design:'isolated'},run:async(req,task)=>{
    active++;max=Math.max(max,active)
    await hold.promise
    active--
    return response('交付物 '+task)
  }})
  const root=await w.create({criteria:['整体可用']})
  await w.send('parallel.set',{enabled:true})
  const approved=await w.approval(root)
  approved.tasks[1].task='调整美术 Assets/Coin.png'
  approved.tasks[2].task='工作 code Assets/Coin.png.meta'
  await w.send('dispatch.approve',approved)
  await waitUntil(()=>w.order.length===3)
  const working=await w.detail(root)
  assert.equal(working.dispatch.phase,'executing')
  assert.equal(working.dispatch.tasks.filter(t=>t.status==='running').length,3)
  assert.ok(!w.order.includes('工作 test'))
  assert.equal((await w.send('state')).pendingPlans.length,0)
  await assert.rejects(w.send('start',{role:'review',prompt:'额外任务'}),/3 个角色/)
  await assert.rejects(w.send('start',{role:'lead',prompt:'额外任务'}),/角色忙/)
  await assert.rejects(w.open(w.b),/切换/)
  hold.resolve()
  const result=await w.done(root)
  assert.equal(max,3)
  assert.equal(result.status,'done')
  assert.equal(result.dispatch.phase,'complete')
  assert.equal(result.verdict,'pending')
  assert.ok(result.dispatch.tasks.every(t=>t.status==='done'&&t.decision==='pass'))
  const run=role=>w.calls.find(c=>c.prompt.endsWith('\n用户任务\n'+approved.tasks.find(r=>r.role===role).task))
  for(const role of ['art','code']){
    assert.equal(run(role).writable,true)
    assert.equal(run(role).fullAccess,true)
  }
  const art=await w.detail(result.dispatch.tasks[1])
  assert.equal(art.dispatched,true)
  assert.equal(art.parent,root.id)
  assert.ok(art.conflicts?.length)
  assert.ok((await w.send('state')).fullAccessUsed)
  assert.notEqual(run('design').cwd,w.path)
  assert.equal(run('design').writable,false)
  assert.match(run('test').prompt,/交付物 调整美术/)
  assert.doesNotMatch(run('test').prompt,/交付物 工作 code/)
  assert.doesNotMatch(run('art').prompt,/交付物 工作/)
  assert.match(run('review').prompt,/交付物 工作 test/)
  assert.doesNotMatch(run('review').prompt,/交付物 调整美术/)
  const last=w.calls.at(-1)
  assert.ok(isSummary(last))
  assert.equal(last.writable,false)
  assert.equal(last.fullAccess,false)
  assert.match(last.prompt,/交付物 工作 code/)
  assert.match(last.prompt,/交付物 调整美术/)
  assert.match(result.result,/复核 art/)
  const id=root.id,record=await w.send('acceptance.get',{id})
  assert.equal(record.criteria.length,6)
  assert.match(record.criteria[0].label,/核对 test/)
  const items=record.criteria.map(()=>({status:'pass',evidence:'人工确认'}))
  const final=await w.send('acceptance.review',{id,items,version:0,decision:'accept'})
  assert.equal(final.verdict,'accepted')
  const report=await w.send('acceptance.report',{id})
  assert.ok(report.markdown.includes(art.id))
  assert.match(report.markdown,/复核 art/)
  assert.match(report.markdown,/按实际结果验收/)
  assert.match(report.markdown,/完全权限/)
  assert.match(report.markdown,/文件冲突提醒/)
})

test('write is an explicit per-run selection, plain writes and disabled full access sharing serialize; audio returns actual WAV',async t=>{
  const w=await flow(t,[assignment('code'),assignment('art'),assignment('audio')],{access:{code:'write',art:'full'}})
  const root=await w.create(),request=await w.approval(root)
  request.tasks[0].access='write'
  await assert.rejects(w.send('dispatch.approve',{...request,branch:'feat/other'}),/分支/)
  await w.send('dispatch.approve',request)
  const result=await w.done(root)
  assert.equal(result.status,'done')
  assert.deepEqual(w.order,['工作 code','工作 art','工作 audio'])
  assert.equal(w.calls[1].writable,true)
  assert.equal(w.calls[1].fullAccess,false)
  assert.equal(w.calls[2].fullAccess,true)
  assert.ok(result.audio?.length)
  assert.equal(result.audioSource,result.dispatch.tasks[2].id)
  const clip=await w.send('audio.read',{id:root.id,index:0})
  assert.ok(clip.base64)
})

test('failed prerequisite stops dependent chain, independent work is delivered and lead cannot mark incomplete work accepted',async t=>{
  const tasks=[assignment('test',['code']),assignment('code',['design']),assignment('design'),assignment('art')]
  const w=await flow(t,tasks,{run:async(req,task)=>{
    if(task==='工作 design')throw Error('缺少输入')
    return response('可交付')
  }})
  const root=await w.create()
  await w.approve(root)
  const result=await w.done(root),rows=result.dispatch.tasks
  assert.equal(result.status,'done')
  assert.match(result.dispatch.conclusion,/3 项未交付/)
  assert.match(result.result,/3 项未交付/)
  assert.deepEqual(rows.map(r=>r.status),['stopped','stopped','failed','done'])
  assert.deepEqual(rows.map(r=>r.decision),['fail','fail','fail','pass'])
  assert.deepEqual(w.order,['工作 design','工作 art'])
  assert.match(w.calls.at(-1).prompt,/缺少输入/)
  for(const item of rows)assert.equal((await w.detail(item)).status,item.status)
  const id=root.id,record=await w.send('acceptance.get',{id})
  assert.ok(record.dispatchIssues.length>=3)
  const items=record.criteria.map(()=>({status:'pass',evidence:'强行通过'}))
  await assert.rejects(w.send('acceptance.review',{id,items,version:0,decision:'accept'}),/派发/)
  items[1].status='fail'
  assert.equal((await w.send('acceptance.review',{id,items,version:0,decision:'return'})).verdict,'changes')
})

test('child conversations are separate; stopping queued work and the group aborts outstanding questions without starting summary',async t=>{
  const w=await flow(t,[assignment('art'),assignment('design'),assignment('code',['design'])],{run:async req=>{
    const [answer]=await req.askUser([{question:'选哪种？'}])
    return response('收到 '+answer)
  }})
  const root=await w.create()
  await w.approve(root)
  const [a,b,c]=(await w.detail(root)).dispatch.tasks
  const question=(await w.detail(a)).question
  assert.ok(question)
  await assert.rejects(w.send('reply',{id:b.id,requestId:question.id,answers:['甲']}))
  await w.send('reply',{id:a.id,requestId:question.id,answers:['甲']})
  await waitUntil(async()=>(await w.detail(a)).status==='done')
  assert.equal((await w.detail(a)).result,'收到 甲')
  assert.ok((await w.detail(b)).question)
  await w.send('stop',{id:c.id})
  assert.equal((await w.detail(c)).status,'stopped')
  await w.send('stop',{id:root.id})
  const result=await w.done(root)
  assert.equal(result.status,'stopped')
  assert.deepEqual(result.dispatch.tasks.map(r=>r.status),['done','stopped','stopped'])
  assert.ok(!(await w.detail(b)).question)
  assert.equal(w.calls.length,3)
})
test('no stale grants after queueing, summary format errors leave explicit insufficient evidence',async t=>{
  const gate=Promise.withResolvers()
  const w=await flow(t,[assignment('art'),assignment('code')],{access:{art:'full',code:'full'},last:'unstructured',run:async()=>{
    await gate.promise
    return response('交付')
  }})
  const root=await w.create()
  await w.approve(root)
  await waitUntil(()=>w.order.length===1)
  await w.setRole('code','read')
  gate.resolve()
  const result=await w.done(root)
  assert.deepEqual(w.order,['工作 art'])
  assert.equal(result.dispatch.tasks[0].decision,'insufficient')
  assert.equal(result.dispatch.tasks[1].status,'failed')
  assert.match(result.dispatch.tasks[1].error,/权限|配置/)
})

test('unrelated active tasks release capacity and changing the switch wakes an approved queue',async t=>{
  const gate=Promise.withResolvers()
  const w=await flow(t,[assignment('art')],{access:{art:'full'},run:async(req,task)=>{
    if(task==='额外策划')await gate.promise
    return response(task+'已完成')
  }})
  const root=await w.create()
  await w.send('start',{role:'design',prompt:'额外策划'})
  await w.approve(root)
  assert.deepEqual(w.order,['额外策划'])
  await w.send('parallel.set',{enabled:true})
  await waitUntil(()=>w.order.includes('工作 art'))
  gate.resolve()
  assert.equal((await w.done(root)).status,'done')
})
test('child verdicts and file evidence remain part of the unified acceptance after delivery',async t=>{
  const w=await flow(t,[assignment('art')],{access:{art:'full'},run:async req=>{
    writeFileSync(join(req.cwd,'Assets','Coin.txt'),'原始结果')
    writeFileSync(join(req.cwd,'Assets','Coin.txt.meta'),'metadata')
    req.onEvent({type:'files',paths:['Assets/Coin.txt','Assets/Coin.txt.meta']})
    return response('美术提交成果')
  }})
  const root=await w.create()
  await w.approve(root)
  const result=await w.done(root),child=result.dispatch.tasks[0]
  const accept={id:root.id,version:0,items:[{status:'pass',evidence:'已核对'}],decision:'accept'}
  assert.deepEqual((await w.send('acceptance.get',accept)).dispatchIssues,[])
  await w.send('acceptance.review',{id:child.id,version:0,items:[{status:'fail',evidence:'美术退回'}],decision:'return'})
  await assert.rejects(w.send('acceptance.review',accept),/派发/)
  await w.send('acceptance.review',{...accept,id:child.id,version:1})
  assert.equal((await w.send('acceptance.review',accept)).verdict,'accepted')
  writeFileSync(join(w.path,'Assets','Coin.txt'),'已修改')
  const changed=await w.send('acceptance.get',{id:root.id})
  assert.equal(changed.verdict,'stale')
  assert.match(changed.dispatchIssues[0],/美术/)
  await assert.rejects(w.send('acceptance.review',{...accept,version:1}),/派发/)
})
test('dirty branch is a warning for full access, never an implicit grant for a workspace write',async t=>{
  const w=await flow(t,[assignment('art'),assignment('code')],{access:{art:'full',code:'write'},services:{
    inspect:async path=>({path,version:'2022.3',forceText:false,git:{branch:'master',writable:false,reason:'存在本地修改',files:['a']}})
  }})
  const root=await w.create(),p=await w.approval(root)
  p.tasks[1].access='write'
  await assert.rejects(w.send('dispatch.approve',p),/普通写入/)
  assert.equal(w.calls.length,1)
  p.tasks[1].access='read'
  await w.send('dispatch.approve',p)
  assert.equal((await w.done(root)).status,'done')
  assert.equal(w.calls[1].fullAccess,true)
  assert.equal(w.calls[2].writable,false)
})

test('lead summary keeps its own prior turns and planning answer without leaking them into a worker',async t=>{
  const w=await flow(t,[assignment('art')],{onPlan:async req=>await req.askUser([{question:'哪种色调？'}])})
  const previous=await w.run({role:'lead',prompt:'主控上下文线索'})
  const root=await w.send('start',{role:'lead',plan:true,continueFrom:previous.id,prompt:'拆分任务'})
  await waitUntil(async()=>!!(await w.detail(root)).question)
  const {question}=await w.detail(root)
  await w.send('reply',{id:root.id,requestId:question.id,answers:['主控补充颜色']})
  const plan=await w.done(root)
  await w.approve(plan)
  const final=await w.done(root)
  assert.equal(final.status,'done')
  assert.equal(final.previousId,previous.id)
  const worker=w.calls.at(-2).prompt,lead=w.calls.at(-1).prompt
  assert.doesNotMatch(worker,/主控上下文线索|主控补充颜色/)
  assert.match(lead,/主控上下文线索/)
  assert.match(lead,/主控补充颜色/)
})
test('unified acceptance lists child evidence and markdown includes changed paths and failed command counts',async t=>{
  const w=await flow(t,[assignment('art')],{access:{art:'full'},run:async req=>{
    writeFileSync(join(req.cwd,'Assets','Coin.txt'),'原始结果')
    writeFileSync(join(req.cwd,'Assets','Coin.txt.meta'),'metadata')
    req.onEvent({type:'files',paths:['Assets/Coin.txt','Assets/Coin.txt.meta']})
    req.onEvent({type:'command',exitCode:1})
    return response('渲染完成，检查失败')
  }})
  const root=await w.create()
  await w.approve(root)
  await w.done(root)
  const evidence=await w.send('acceptance.get',{id:root.id})
  assert.equal(evidence.deliveries[0].role,'art')
  assert.equal(evidence.deliveries[0].commands.failed,1)
  assert.ok(evidence.deliveries[0].files.includes('Assets/Coin.txt'))
  const report=await w.send('acceptance.report',{id:root.id})
  assert.match(report.markdown,/Assets\/Coin.txt/)
  assert.match(report.markdown,/失败或无成功退出码 1 次/)
})

test('all six workers use their own knowledge, lead selection stays scoped and summary accepts no hidden audio generation',async t=>{
  const w=await flow(t)
  const initial=await w.send('context.get')
  const entries=['lead',...roles].map(role=>({id:'id_'+role,roles:[role],title:role,body:'仅本角色参考-'+role,enabled:true}))
  await w.send('context.save',{...initial,entries})
  const root=await w.create({knowledgeIds:['id_lead'],verifyEntries:true})
  const request=await w.approval(root)
  request.tasks.find(row=>row.role==='audio').renderAudio=false
  await w.send('dispatch.approve',request)
  const result=await w.done(root)
  assert.equal(result.status,'done')
  assert.equal(w.calls.length,8)
  for(const r of w.calls){
    const role=isPlan(r)||isSummary(r)?'lead':r.prompt.split('工作 ').at(-1)
    for(const other of ['lead',...roles])assert.equal(r.prompt.includes('仅本角色参考-'+other),role===other)
    assert.equal(r.renderSound,undefined)
  }
  assert.equal(result.audio,undefined)
  assert.ok(result.dispatch.tasks.every(row=>row.status==='done'))
  w.restart()
  const recovered=await w.detail(root)
  assert.deepEqual(recovered.dispatch,result.dispatch)
  assert.equal((await w.send('acceptance.get',{id:root.id})).criteria.length,7)
  assert.equal(w.calls.length,8)
})
test('switching projects during approval preflight cannot write children to either project',async t=>{
  const gate=Promise.withResolvers(),checking=Promise.withResolvers()
  let block=false
  const w=await flow(t,[assignment('art')],{services:{inspect:async path=>{
    if(block){block=false;checking.resolve();await gate.promise}
    return {path,version:'6000.3',forceText:true,git:{branch:'feat/qa',writable:true,files:[]}}
  }}})
  const root=await w.create(),request=await w.approval(root)
  block=true
  const sent=w.send('dispatch.approve',request)
  await checking.promise
  await w.open(w.b)
  gate.resolve()
  await assert.rejects(sent,/项目/)
  assert.equal((await w.send('state')).tasks.length,0)
  await w.open(w.a)
  assert.equal((await w.detail(root)).status,'review')
  assert.equal(w.calls.length,1)
})
