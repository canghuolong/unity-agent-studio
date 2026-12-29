import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {workspace} from './workspace.mjs'
import {roleIds} from '../lib/knowledge.mjs'

const branch='feat/example'
const configurable=roleIds.filter(role=>role!=='architect')
async function setAccess(w,role,access,path=w.a) {
  const scope=path?'project':'global'
  const profile=(await w.send('agents',{path,scope})).profiles[role]
  return w.send('agent.save',{role,path,scope,revision:profile.revision,config:{...profile,access}})
}
const authorized=(role,revision=1)=>({role,branch,writable:true,fullAccess:true,
  revisions:{[role]:revision},renderAudio:false})
const spec={preset:'coin',durationMs:300,pitch:1,level:60,seed:75}

test('the seven configurable roles can send full-access tasks directly and share one reminder per project',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const initial=await w.send('state')
  assert.equal(roleIds.length,8)
  assert.equal(configurable.length,7)
  assert.equal(initial.fullAccessUsed,false)
  for(const role of configurable){
    assert.equal(initial.agents[role].access,role==='code'?'write':'read')
    const result=await setAccess(w,role,'full')
    assert.equal(result.agents[role].access,'full')
    const readonly=await w.run({role,renderAudio:false})
    assert.equal(readonly.profile.access,'read')
    assert.equal(w.calls.at(-1).writable,false)
    assert.notEqual(w.calls.at(-1).fullAccess,true)
    assert.equal((await w.send('state')).fullAccessUsed,role!==configurable[0])
    const task=await w.run(authorized(role))
    assert.equal((await w.send('state')).fullAccessUsed,true)
    assert.equal(task.status,'done')
    assert.equal(task.fullAccess,true)
    assert.equal(task.profile.access,'full')
    assert.equal(task.writable,true)
    const req=w.calls.at(-1)
    assert.equal(req.fullAccess,true)
    assert.equal(req.writable,true)
    assert.equal(req.cwd,w.a)
    assert.match(req.instructions,/完全权限/)
    assert.doesNotMatch(req.instructions,/已确认完全权限|发现未确认的改动/)
    assert.match(req.instructions,/AGENTS\.md.*Git 操作.*等待明确同意/)
    assert.doesNotMatch(req.instructions,/禁止提交/)
    assert.doesNotMatch(req.instructions,/只读模式|仅限当前 Unity 项目/)
    assert.match((await w.send('acceptance.report',{path:w.a,id:task.id})).markdown,/完全权限/)
  }
  w.restart()
  const state=await w.send('state')
  assert.equal(state.tasks.filter(t=>t.fullAccess).length,7)
  assert.equal(state.fullAccessUsed,true)
  assert.equal((await w.send('history',{path:w.a})).items.filter(t=>t.fullAccess).length,7)
  for(const role of configurable)assert.equal(state.agents[role].access,'full')
  assert.equal(state.agents.architect.access,'read')
  const {profile}=await w.send('agent.reset',{path:w.a,scope:'project',role:'audio',revision:1})
  assert.equal(profile.access,'read')
  assert.equal((await w.send('state')).agents.test.access,'full')
  await w.open(w.b)
  const fresh=await w.send('state')
  assert.deepEqual(fresh.agents,initial.agents)
  assert.equal(fresh.fullAccessUsed,false)
  await w.open(w.a)
  assert.equal((await w.send('state')).fullAccessUsed,true)
})

test('the built-in architect rejects escalated profiles and forged write grants',async t=>{
  const w=workspace(t)
  const role='architect'
  for(const path of ['',w.a]){
    if(path)await w.open(path)
    for(const access of ['isolated','write','full']){
      await assert.rejects(setAccess(w,role,access,path),/只读/)
    }
  }
  await assert.rejects(w.run(authorized(role,0)))
  await assert.rejects(w.run({role,branch,writable:true}))
  assert.equal(w.calls.length,0)
  assert.equal((await w.send('state')).fullAccessUsed,false)
})

test('standalone full access starts in scratch, preserves current projects and seeds new projects from global choices',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  await w.open('')
  await setAccess(w,'audio','full','')
  const task=await w.run({...authorized('audio'),path:'',branch:undefined})
  assert.equal(task.status,'done')
  assert.equal(task.profile.access,'full')
  assert.equal(w.calls[0].cwd,join(w.profile,'scratch'))
  assert.equal(w.calls[0].fullAccess,true)
  assert.equal((await w.send('state')).fullAccessUsed,true)
  assert.equal(task.context,undefined)
  assert.doesNotMatch(w.calls[0].instructions,/不搜索或读取项目目录/)
  await w.open(w.a)
  assert.equal((await w.send('state')).agents.audio.access,'read')
  await w.open(w.b)
  assert.equal((await w.send('state')).agents.audio.access,'full')
  assert.equal((await w.send('state')).fullAccessUsed,false)
  assert.equal((await w.send('state')).agents.art.access,'read')
})

test('missing, forged, stale and mixed permissions cannot dispatch an unrestricted run',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const full=authorized('art')
  await assert.rejects(w.run(authorized('art',0)))
  await assert.rejects(w.run(authorized('code',0)))
  await setAccess(w,'art','full')
  for(const patch of [{confirmFullAccess:false},{confirmFullAccess:'yes'},{writable:false},{fullAccess:'true'},
    {revisions:undefined},{revisions:{art:0}},{branch:'fix/different'},{access:'full',fullAccess:undefined},
    {visual:'x',confirmImage:true},{independent:true}]){
    await assert.rejects(w.run({...full,...patch}))
  }
  await setAccess(w,'art','read')
  await assert.rejects(w.run(authorized('art',2)))
  assert.equal(w.calls.length,0)
  assert.equal((await w.send('state')).tasks.length,0)
  assert.equal((await w.send('state')).fullAccessUsed,false)
})

test('Git and Force Text warnings allow full access, but ordinary workspace writes stay gated',async t=>{
  const dirty='工作区有未提交改动（3 项）'
  const cases=[
    ['master',dirty+'。当前位于受保护分支 master',true],
    ['main','当前位于受保护分支 main',true],
    ['develop','当前位于受保护分支 develop',true],
    [branch,dirty,true],
    [branch,'未确认 Unity 资源序列化为 Force Text',false],
    ['custom','非任务分支',true],
    ['','当前处于分离 HEAD 状态',true],
    ['','项目未纳入 Git 管理',true],
    ['','无法确认 Git 状态',true]
  ]
  let current
  const w=workspace(t,{inspect:async path=>({path,version:'6000.3.24f1',forceText:current[2],
    git:{writable:false,branch:current[0],reason:current[1]}})})
  current=cases[0]
  await w.open(w.a)
  await setAccess(w,'audio','full')
  for(current of cases){
    const [branch,reason]=current
    await w.send('refresh')
    await assert.rejects(w.run({role:'code',writable:true,branch}),/写入权限/)
    const task=await w.run({...authorized('audio'),branch})
    assert.equal(task.status,'done',task.error)
    assert.ok(task.logs.some(e=>e.text.includes(reason)))
    assert.equal(w.calls.at(-1).fullAccess,true)
    assert.match(w.calls.at(-1).instructions,/保留已有改动/)
    assert.ok(!task.logs.some(e=>e.text.includes('本次已确认')))
  }
  assert.equal(w.calls.length,cases.length)
})

test('last-minute changes are advisory for full access, but a different target is rejected',async t=>{
  let change={}
  const w=workspace(t,{inspect:async path=>({path,version:'6000.3.24f1',forceText:true,git:{writable:true,branch},...change})})
  await w.open(w.a)
  await setAccess(w,'audio','full')
  for(change of [{git:{writable:true,branch:'feat/other'}},{path:w.b}]){
    const task=await w.run(authorized('audio'))
    assert.equal(task.status,'failed')
    change={}
    await w.send('refresh')
  }
  assert.equal(w.calls.length,0)
  change={forceText:false,git:{writable:false,branch,reason:'工作区有未提交改动。未确认 Force Text'}}
  const task=await w.run(authorized('audio'))
  assert.equal(task.status,'done')
  assert.ok(task.logs.some(e=>e.text.includes('未提交改动。未确认 Force Text')))
  assert.equal(w.calls.length,1)
  change={}
  await w.send('refresh')
  change={forceText:false}
  assert.equal((await w.run({role:'code',writable:true,branch})).status,'failed')
  assert.equal(w.calls.length,1)
})

test('team collaboration and visual review stay read only even with full profiles',async t=>{
  const w=workspace(t,{run:async req=>{if(req.renderSound)await req.renderSound(spec);return {result:'只读结果'}}})
  await w.open(w.a)
  for(const role of configurable)await setAccess(w,role,'full')
  await assert.rejects(w.run({...authorized('lead'),team:true}))
  const task=await w.run({role:'lead',team:true,includeAudio:true})
  assert.equal(task.status,'done')
  const visual='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  await w.run({role:'art',visual,confirmImage:true,independent:true})
  assert.equal(w.calls.length,10)
  assert.ok(w.calls.every(req=>!req.fullAccess&&!req.writable))
  assert.ok((await w.send('state')).tasks.every(t=>!t.fullAccess))
})

test('authorized audio can use a temporary WAV while only the task attachment persists by default',async t=>{
  const files=[],played=[]
  const w=workspace(t,{run:async req=>{
    const clip=await req.renderSound(spec)
    if(req.writable){
      files.push(clip.temporaryPath)
      played.push(readFileSync(clip.temporaryPath))
    }else assert.equal(clip.temporaryPath,undefined)
    return {result:'已合成'}
  }})
  await w.open(w.a)
  await w.run({role:'audio'})
  for(const [access,options] of [['write',{role:'audio',writable:true,branch}],['full',authorized('audio',2)]]){
    await setAccess(w,'audio',access)
    const task=await w.run({...options,renderAudio:true})
    assert.equal(task.status,'done',task.error)
    assert.equal(task.profile.access,access)
    const audio=await w.send('audio.read',{path:w.a,id:task.id,index:0})
    assert.equal(played.at(-1).toString('base64'),audio.base64)
    assert.ok(!existsSync(files.at(-1)))
    assert.ok(!existsSync(dirname(files.at(-1))))
    assert.ok(!JSON.stringify(task).includes('temporaryPath'))
  }
  assert.equal(played.length,2)
  assert.deepEqual(readdirSync(w.a).sort(),['Assets','ProjectSettings','docs'])
})

test('the previous built-in audio prompt adapts to writable jobs without changing custom instructions',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const save=async (prompt,revision)=>{
    const profile=(await w.send('agents',{path:w.a,scope:'project'})).profiles.audio
    await w.send('agent.save',{role:'audio',path:w.a,scope:'project',revision,config:{...profile,prompt,access:'full'}})
  }
  const old='音效。根据游戏事件的材质、动作、反馈时长和听感设计原创音效。使用工作台合成器制作可试听的 WAV，说明变体差异、触发时机、Unity 导入与混音建议。不得虚构音频、调用外部音频服务或修改工程。'
  const defaults=(await w.send('agents',{path:w.a,scope:'project'})).profiles.audio
  assert.doesNotMatch(defaults.prompt,/或修改工程。/)
  await save(old,0)
  w.restart()
  await w.run(authorized('audio'))
  assert.doesNotMatch(w.calls.at(-1).instructions,/或修改工程。/)
  const custom='仅给出混音建议。不得调用外部音频服务或修改工程。'
  await save(custom,1)
  const next=await w.run(authorized('audio',2))
  assert.equal(next.status,'done')
  assert.ok(w.calls.at(-1).instructions.includes(custom))
})

test('revoking full access while the final project check is pending stops the task before Codex',async t=>{
  const start=Promise.withResolvers(),resume=Promise.withResolvers()
  let pause=false
  const w=workspace(t,{inspect:async path=>{
    if(pause){start.resolve();await resume.promise}
    return {path,forceText:true,git:{writable:true,branch}}
  }})
  await w.open(w.a)
  await setAccess(w,'design','full')
  pause=true
  const job=await w.send('start',{path:w.a,prompt:'检查任务',...authorized('design')})
  await start.promise
  await setAccess(w,'design','read')
  resume.resolve()
  const failed=await w.done(job)
  assert.equal(failed.status,'failed')
  assert.match(failed.error,/权限已更新/)
  assert.equal(w.calls.length,0)
})

test('failed and stopped full audio jobs clean their temporary clips and leave unrelated files alone',async t=>{
  const produced=Promise.withResolvers(),clips=[]
  const w=workspace(t,{run:async req=>{
    const file=(await req.renderSound(spec)).temporaryPath
    clips.push(file)
    assert.ok(existsSync(file))
    if(clips.length===1)throw Error('模拟失败')
    produced.resolve()
    return new Promise((_,reject)=>req.signal.addEventListener('abort',()=>reject(req.signal.reason),{once:true}))
  }})
  await w.open(w.a)
  await setAccess(w,'audio','full')
  const options={...authorized('audio'),renderAudio:true}
  const first=await w.run(options)
  assert.equal(first.status,'failed')
  assert.match(first.error,/模拟失败/)
  assert.ok(!existsSync(dirname(clips[0])))
  const job=await w.send('start',{...options,path:w.a,prompt:'生成音效'})
  await produced.promise
  await w.send('stop',job)
  const second=await w.done(job)
  assert.equal(second.status,'stopped')
  assert.ok(!existsSync(dirname(clips[1])))
  assert.notEqual(dirname(clips[1]),dirname(clips[0]))
  assert.deepEqual(readdirSync(w.a).sort(),['Assets','ProjectSettings','docs'])
})
