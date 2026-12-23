import test from 'node:test'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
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
    if(isSummary(req)){
      await options.onSummary?.(req)
      return response(options.last??summary(tasks))
    }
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

// Exercise the inputs seen by real consumers of a batch, including across a restart.
async function readAll(req,id){
  let offset=0
  const chunks=[]
  do{
    const r=await req.readDelivery({id,offset})
    assert.equal(r.id,id)
    assert.equal(r.offset,offset)
    const b=r.encoding==='base64'?Buffer.from(r.data,'base64'):Buffer.from(r.data)
    chunks.push(b)
    assert.ok(r.nextOffset===null||r.nextOffset>offset)
    offset=r.nextOffset
  }while(offset!==null)
  return Buffer.concat(chunks)
}

test('full sources and reports reach the lead and explicit dependents, without leaking sibling deliveries',async t=>{
  const html='<html>'+('水晶'.repeat(4750))+'</html>'
  const source='public class Pickup {\n'+'// 全文📷\n'.repeat(2900)+'void Release() {}\n}\n'
  const report='验证'.repeat(4500)+'第 100 次触发回收正常'
  const rows=[assignment('art'),assignment('code',['art']),assignment('test',['code'])]
  const seen={}
  const w=await flow(t,rows,{run:async(req,task)=>{
    if(task==='工作 art')return response('```html\n'+html+'\n```')
    if(task==='工作 code'){
      seen.code=req.prompt.includes('</html>')
      return response('```csharp\n'+source+'```')
    }
    seen.test=req.prompt.includes('void Release()')&&!req.prompt.includes('</html>')
    return response(report)
  }})
  const root=await w.create()
  await w.approve(root)
  const job=await w.done(root)
  assert.equal(job.status,'done')
  assert.deepEqual(seen,{code:true,test:true})
  const lead=w.calls.at(-1)
  for(const marker of ['</html>','void Release()','第 100 次触发回收正常'])assert.ok(lead.prompt.includes(marker))
  assert.equal(w.calls[1].readDelivery,undefined)
  assert.ok(!lead.instructions.includes('void Release()'))
})

test('large replies page losslessly at Unicode boundaries, only within the current role and active turn',async t=>{
  const huge='x'.repeat(4095)+'💎水晶\n'.repeat(36000)+'END📷'
  const seen={}
  const w=await flow(t,[assignment('art'),assignment('design'),assignment('test',['art'])],{
    run:async(req,task)=>{
      if(task==='工作 art')return response(huge)
      if(task==='工作 design')return response('private sibling')
      if(!req.readDelivery)return response('no reader')
      seen.manifest=req.prompt.includes('art.result')&&!req.prompt.includes('private sibling')&&req.prompt.length<30000
      seen.data=(await readAll(req,'art.result')).toString()===huge
      for(const [id,offset] of [['design.result',0],['../other',0],['art.result',-1],['art.result',huge.length+1],['art.result',0.5]]){
        await assert.rejects(async()=>req.readDelivery({id,offset}))
      }
      return response('test')
    },onSummary:async req=>{
      if(req.readDelivery)seen.lead=(await readAll(req,'art.result')).toString()===huge
    }})
  const root=await w.create()
  await w.approve(root)
  const job=await w.done(root)
  assert.equal(job.status,'done',job.error)
  assert.deepEqual(seen,{manifest:true,data:true,lead:true})
  await assert.rejects(async()=>w.calls.at(-1).readDelivery({id:'art.result',offset:0}))
  assert.ok(!JSON.stringify(await w.send('state')).includes('END📷'))
})

test('original WAV bytes and command results travel with scoped delivery data, not logs or inline base64',async t=>{
  const seen=[]
  async function observe(req){
    if(!req.readDelivery)return
    seen.push({raw:await readAll(req,'audio.wav.1'),prompt:req.prompt})
  }
  const w=await flow(t,[assignment('audio'),assignment('test',['audio'])],{
    run:async(req,task)=>{
      if(req.renderSound){
        req.onEvent({type:'command',exitCode:2})
        req.onEvent({type:'log',text:'PRIVATE LOG LINE'})
        await req.renderSound({preset:'coin',seed:295,pitch:0,level:58,durationMs:350})
      }else await observe(req)
      return response(task)
    },onSummary:observe})
  const root=await w.create()
  await w.approve(root)
  await w.done(root)
  const actual=await w.send('audio.read',{id:root.id,index:0})
  assert.equal(seen.length,2)
  for(const {raw,prompt} of seen){
    assert.equal(raw.toString('base64'),actual.base64)
    assert.ok(prompt.includes(actual.sha256)&&prompt.includes(actual.name))
    assert.match(prompt,/"failed":1/)
    assert.match(prompt,/"channels":1/)
    assert.match(prompt,/"bits":16/)
    assert.ok(!prompt.includes('PRIVATE LOG LINE')&&!prompt.includes(actual.base64.slice(0,100)))
  }
})

async function rerunOptions(w,root,extra={}){
  const s=await w.send('state')
  return {id:root.id,version:root.dispatch.version,revision:s.agents.lead.revision,contextToken:s.context.token,confirmed:true,...extra}
}

test('a new read-only lead review reuses immutable child IDs, WAV and evidence, never replays grants or alters human history',async t=>{
  const w=await flow(t,[assignment('audio'),assignment('test',['audio'])],{access:{lead:'full'}})
  const root=await w.create({criteria:['质量可验']})
  await w.approve(root)
  const before=await w.done(root)
  const original=await w.send('acceptance.get',{id:root.id})
  await w.send('acceptance.review',{id:root.id,version:original.version,decision:'return',
    items:original.criteria.map(()=>({status:'insufficient',evidence:'人工希望再看一次'}))})
  const saved=await w.detail(root)
  const history=await w.send('acceptance.get',{id:root.id})
  w.restart()
  const count=w.calls.length
  const task=await w.send('dispatch.resummarize',await rerunOptions(w,before,{reports:[{name:'checks.json',text:'{"frames":501}'}]}))
  const after=await w.done(task)
  assert.equal(after.status,'done',after.error)
  assert.notEqual(after.id,root.id)
  assert.equal(after.dispatch.recheckOf,root.id)
  assert.equal(after.dispatch.phase,'complete')
  assert.deepEqual(after.dispatch.tasks.map(r=>r.id),before.dispatch.tasks.map(r=>r.id))
  assert.equal(w.calls.length,count+1)
  const req=w.calls.at(-1)
  assert.ok(isSummary(req)&&!req.writable&&!req.fullAccess&&!req.renderSound)
  assert.ok(req.prompt.includes('checks.json')&&req.prompt.includes('501')&&req.prompt.includes('交付 工作 test'))
  assert.equal((await w.send('audio.read',{id:task.id,index:0})).sha256,before.audio[0].sha256)
  assert.deepEqual(await w.detail(root),saved)
  assert.deepEqual(await w.send('acceptance.get',{id:root.id}),history)
  const current=await w.send('acceptance.get',{id:task.id})
  assert.deepEqual(current.criteria,history.criteria)
  assert.deepEqual(current.history,[])
  assert.equal(current.verdict,'pending')
  assert.match((await w.send('acceptance.report',{id:task.id})).markdown,/checks\.json/)
  const again=await w.done(await w.send('dispatch.resummarize',await rerunOptions(w,after)))
  assert.equal(again.status,'done')
  assert.ok(!w.calls.at(-1).prompt.includes('checks.json'))
  assert.equal(w.calls.length,count+2)
})

test('repeat review rejects unapproved, stale, cross-project, forged or concurrent requests',async t=>{
  const gate=Promise.withResolvers()
  let wait=false
  const w=await flow(t,[assignment('art')],{onSummary:()=>wait&&gate.promise})
  const root=await w.create()
  const send=p=>w.send('dispatch.resummarize',p)
  await assert.rejects(send(await rerunOptions(w,root)),/汇总|完成/)
  await w.approve(root)
  const old=await w.done(root)
  const args=await rerunOptions(w,old)
  const count=w.calls.length
  for(const extra of [{confirmed:false},{revision:-1},{version:0},{contextToken:'wrong'},{path:w.b},{id:old.dispatch.tasks[0].id},
    {reports:[{name:'../file.json',text:'{}'}]},{reports:[{name:'raw.txt',text:'a'.repeat(250000)}]},{tasks:[]},{fullAccess:true}]){
    await assert.rejects(send({...args,...extra}))
  }
  assert.equal(w.calls.length,count)
  wait=true
  const a=await send(args)
  await assert.rejects(send(args),/忙|执行/)
  gate.resolve()
  assert.equal((await w.done(a)).status,'done')
  assert.equal(w.calls.length,count+1)
})

test('rechecks read only shared evidence by default and keep uploaded pictures out of prompt text',async t=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const xml='<test-run total="2" passed="1" failed="1" skipped="0" inconclusive="0" result="Failed"><test-case name="ReleaseAfterLastClip"/></test-run>'
  const seen=[]
  const w=await flow(t,[assignment('test')],{onSummary:async req=>{
    const ev={prompt:req.prompt}
    if(req.prompt.includes('test.evidence.1'))ev.xml=(await readAll(req,'test.evidence.1')).toString()
    if(req.prompt.includes('test.evidence.2'))ev.png=(await readAll(req,'test.evidence.2')).toString('base64')
    seen.push(ev)
  }})
  const root=await w.create()
  await w.approve(root)
  const before=await w.done(root),id=before.dispatch.tasks[0].id
  await w.send('acceptance.attach',{id,version:0,kind:'nunit',base64:Buffer.from(xml).toString('base64'),share:true})
  await w.send('acceptance.attach',{id,version:1,kind:'image',base64:png})
  const rerun=async extra=>w.done(await w.send('dispatch.resummarize',await rerunOptions(w,before,extra)))
  const retry=await rerun({reports:[{name:'flash.png',base64:png}]})
  assert.equal(retry.status,'done',retry.error)
  assert.equal(seen[1].xml,xml)
  assert.equal(seen[1].png,undefined)
  assert.match(seen[1].prompt,/ReleaseAfterLastClip/)
  assert.ok(!seen[1].prompt.includes('iVBOR'))
  assert.ok(!JSON.stringify(retry).includes('iVBOR'))
  assert.deepEqual(w.calls.at(-1).deliveryImages,['data:image/png;base64,'+png])
  const record=await w.send('acceptance.get',{id:retry.id})
  assert.ok(record.dispatchIssues.some(i=>i.includes('测试未全部通过')))
  await rerun({includeEvidence:true})
  assert.equal(seen[2].png,png)
  assert.deepEqual(w.calls.at(-1).deliveryImages,['data:image/png;base64,'+png])
})

test('review previews follow approved worker IDs through repeated summaries and never rerun or accept tasks',async t=>{
  const html='<!doctype html>\r\n<html><title>闪光</title><canvas></canvas><script>/*'+ '水晶'.repeat(5100) +'*/</script></html>\r\n'
  const rows=[assignment('art'),assignment('audio'),assignment('test',['art'])]
  const w=await flow(t,rows,{run:async(req,task)=>{
    if(req.renderSound)for(const durationMs of [480,360])await req.renderSound({preset:'coin',seed:42,pitch:0,level:65,durationMs})
    return response(task==='工作 art'?'交付\r\n```html\r\n'+html+'```\r\n私有附注':task)
  }})
  const original=await w.create()
  const previews=id=>w.send('acceptance.previews',{id})
  await assert.rejects(previews(original.id),/完成/)
  await w.approve(original)
  const first=await w.done(original)
  const recheck=async prev=>w.done(await w.send('dispatch.resummarize',await rerunOptions(w,prev)))
  const second=await recheck(first),third=await recheck(second)
  const art=first.dispatch.tasks[0].id
  const n=w.calls.length
  w.restart()
  for(const id of [art,first.id,second.id,third.id]){
    const before=await w.send('acceptance.get',{id})
    const result=await previews(id)
    assert.equal(result.effects.length,1)
    const fx=result.effects[0]
    assert.equal(fx.role,'art')
    assert.equal(fx.html,html)
    assert.equal(fx.sha256,createHash('sha256').update(html).digest('hex'))
    assert.equal(fx.title,'闪光')
    assert.ok(!JSON.stringify(result).includes('私有附注'))
    assert.deepEqual(result.warnings,[])
    assert.deepEqual(await w.send('acceptance.get',{id}),before)
    if(id!==art)for(const [index,ms] of [480,360].entries())
      assert.equal((await w.send('audio.read',{id,index})).spec.durationMs,ms)
  }
  assert.equal(w.calls.length,n)
  assert.deepEqual((await previews(first.dispatch.tasks[2].id)).effects,[])
  await assert.rejects(w.send('acceptance.previews',{id:first.id,child:art}),/参数/)
  await w.open(w.b)
  await assert.rejects(previews(first.id),/项目/)
})

test('an unrelated or altered member cannot supply an effect to the review pane',async t=>{
  const w=await flow(t,[assignment('art')],{run:async()=>response('<html>原始动画</html>')})
  const root=await w.create()
  await w.approve(root)
  const done=await w.done(root)
  const child=await w.detail(done.dispatch.tasks[0])
  const read=()=>w.send('acceptance.previews',{id:root.id})
  assert.equal((await read()).effects.length,1)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{
    const change=db.prepare('UPDATE tasks SET body=? WHERE id=?')
    for(const patch of [{parent:'different'},{role:'code'},{status:'failed'},{result:'<html>已替换</html>'}]){
      change.run(JSON.stringify({...child,...patch}),child.id)
      const result=await read()
      assert.equal(result.effects.length,0)
      assert.equal(result.warnings.length,1)
    }
  }finally{db.close()}
})

test('review previews expose only unmodified tracked HTML under Assets, never arbitrary paths',async t=>{
  const html='<html><body><canvas></canvas></body></html>'
  const w=await flow(t,[assignment('art')],{access:{art:'write'},run:async(req,task)=>{
    writeFileSync(join(req.cwd,'Assets/Glow.html'),html)
    writeFileSync(join(req.cwd,'Assets/Glow.html.meta'),'guid: 456')
    writeFileSync(join(req.cwd,'hidden.html'),'<html>hidden</html>')
    req.onEvent({type:'files',paths:['Assets/Glow.html','hidden.html']})
    return response('交付文件 Assets/Glow.html')
  }})
  const root=await w.create()
  const args=await w.approval(root)
  args.tasks[0].access='write'
  await w.send('dispatch.approve',args)
  const done=await w.done(root)
  assert.equal(done.status,'done',done.error)
  const read=()=>w.send('acceptance.previews',{id:root.id})
  const delivered=await read()
  assert.deepEqual(delivered.effects.map(f=>f.html),[html])
  assert.equal(delivered.effects[0].title,'Glow.html')
  await assert.rejects(w.send('acceptance.previews',{id:root.id,file:'hidden.html'}),/参数/)
  writeFileSync(join(w.a,'Assets/Glow.html'),'<html>NEW DOCUMENT</html>')
  const changed=await read()
  assert.deepEqual(changed.effects,[])
  assert.match(changed.warnings.join(' '),/变化|改变|校验/)
})

test('project source resolves from tracked hash only, changed files and isolated roles do not receive bytes',async t=>{
  const source='class RareDrop { public int Score => 521; }'
  const reads=[]
  const rows=[assignment('code'),assignment('test',['code']),assignment('art',['code'])]
  const observe=async req=>{
    let value
    if(req.prompt.includes('code.file.1'))value=(await readAll(req,'code.file.1')).toString()
    reads.push([req.cwd,value])
  }
  const w=await flow(t,rows,{access:{code:'write',art:'isolated'},onSummary:observe,run:async(req,task)=>{
    if(task==='工作 code'){
      writeFileSync(join(req.cwd,'Assets/Drop.cs'),source)
      writeFileSync(join(req.cwd,'Assets/Drop.cs.meta'),'guid: 123')
      req.onEvent({type:'files',paths:['Assets/Drop.cs','../private.cs']})
    }else await observe(req)
    return response(task)
  }})
  const root=await w.create()
  const args=await w.approval(root)
  args.tasks[0].access='write'
  await w.send('dispatch.approve',args)
  const done=await w.done(root)
  assert.equal(done.status,'done',done.error)
  assert.equal(reads.length,3)
  assert.equal(reads.filter(([cwd,value])=>cwd===w.a&&value===source).length,2)
  assert.ok(reads.some(([cwd,v])=>cwd!==w.a&&v===undefined))
  writeFileSync(join(w.a,'Assets/Drop.cs'),'THIS IS A DIFFERENT VERSION')
  const newer=await w.done(await w.send('dispatch.resummarize',await rerunOptions(w,done)))
  assert.equal(newer.status,'done')
  assert.equal(reads.at(-1)[1],undefined)
  const record=await w.send('acceptance.get',{id:newer.id})
  assert.ok(record.dispatchIssues.some(i=>i.includes('证据已变化')))
})

test('legacy staged team also makes full prior results available without cross-stage truncation',async t=>{
  const large='很长'.repeat(2400)+'完整末尾'
  const w=workspace(t,{run:async req=>({result:req.instructions.includes('团队的美术 Agent')?large:'收到'})})
  await w.open(w.a)
  const root=await w.run({role:'lead',team:true,includeAudio:false})
  assert.equal(root.status,'done',root.error)
  assert.ok(w.calls.at(-1).prompt.includes('完整末尾'))
  assert.ok(w.calls.find(c=>c.instructions.includes('团队的程序 Agent')).prompt.includes('完整末尾'))
})

test('fenced source can be read by exact block, with a byte digest including the last newline',async t=>{
  const body='public class DropFx {\r\n'+'    // 代码💎\r\n'.repeat(500)+'}\r\n'
  const sha=createHash('sha256').update(body).digest('hex')
  const seen=[]
  async function inspect(req){
    if(!req.prompt.includes('code.source.1'))return
    seen.push([req.prompt.includes(sha),(await readAll(req,'code.source.1')).toString()===body,
      (await readAll(req,'code.source.2')).toString()==='fx.TryPlay();\n'])
  }
  const w=await flow(t,[assignment('code'),assignment('test',['code'])],{run:async(req,task)=>{
    if(task==='工作 code')return response('主文件\n```csharp\r\n'+body+'```\r\n调用\n~~~cs\nfx.TryPlay();\n~~~\n')
    await inspect(req)
    return response('ok')
  },onSummary:inspect})
  const root=await w.create()
  await w.approve(root)
  const done=await w.done(root)
  assert.deepEqual(seen,[[true,true,true],[true,true,true]])
  assert.equal(done.handoff.items.find(f=>f.id==='code.source.1').sha256,sha)
  assert.equal(done.handoff.items.find(f=>f.id==='code.source.1').bytes,Buffer.byteLength(body))
})

test('an unavailable stored WAV is identified as missing evidence, never assigned another task’s bytes',async t=>{
  const w=await flow(t,[assignment('audio')])
  const root=await w.create()
  await w.approve(root)
  const initial=await w.done(root)
  const database=new DatabaseSync(join(w.profile,'studio.sqlite'))
  database.prepare('DELETE FROM sounds WHERE task=?').run(initial.dispatch.tasks[0].id)
  database.close()
  const done=await w.done(await w.send('dispatch.resummarize',await rerunOptions(w,initial)))
  assert.equal(done.status,'done')
  assert.ok(done.handoff.warnings.some(s=>s.includes('audio.wav.1')))
  assert.ok(!done.handoff.items.some(item=>item.id==='audio.wav.1'))
  assert.equal(done.dispatch.tasks[0].decision,'insufficient')
  const record=await w.send('acceptance.get',{id:done.id})
  assert.ok(record.dispatchIssues.length>0)
})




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
  assert.match(w.calls[0].instructions,/AGENTS\.md.*Git 操作/)
  assert.doesNotMatch(w.calls[0].instructions,/不得指示提交|禁止提交/)
  assert.match(w.calls[0].instructions,/不得指示角色提升权限/)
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
