import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const modify=(role,path)=>({goal:{kind:'implementation',criteria:['核对资源改动与配套文件'],
  targets:[{role,action:'modify',path}],tests:[{mode:'editmode',filter:''}]}})

// Keep the real scheduler, task history and permissions. Only replace the model
// so the test controls which tasks are still running when a new one arrives.
async function fixture(t,overrides={}){
  const end=Promise.withResolvers()
  t.after(async()=>{end.resolve();await tick()})
  const w=workspace(t,{...overrides,run:req=>new Promise((resolve,reject)=>{
    req.signal.addEventListener('abort',()=>reject(req.signal.reason),{once:true})
    end.promise.then(()=>resolve({result:'已完成'}))
  })})
  const path=w.a,scope='project'
  await w.open(path)
  for(const role of ['lead','art','audio','design']){
    const profile=(await w.send('agents',{path,scope})).profiles[role]
    await w.send('agent.save',{role,scope,path,revision:profile.revision,config:{...profile,access:'full'}})
  }
  const revisions=Object.fromEntries(Object.entries((await w.send('state')).agents).map(([k,v])=>[k,v.revision]))
  const start=(role,prompt='检查项目',options={})=>w.send('start',{path,role,prompt,branch:'feat/example',
    fullAccess:true,writable:true,renderAudio:false,revisions,...options})
  const read=(role,options={})=>start(role,'只读检查',{writable:false,fullAccess:false,...options})
  const set=enabled=>w.send('parallel.set',{path,enabled})
  const detail=job=>w.send('detail',{path,...job})
  const stop=async job=>{await w.send('stop',job);await tick()}
  return {...w,start,read,set,detail,stop,finish:end.resolve}
}

test('parallel preference is opt-in, scoped, persistent and never grants a role write permission',async t=>{
  const w=await fixture(t)
  const before=await w.send('state')
  assert.equal(before.parallelFullAccess,false)
  await assert.rejects(w.send('parallel.set',{path:w.b,enabled:true}),/项目/)
  for(const value of [undefined,1,'true',{},null])await assert.rejects(w.set(value),/开关/)
  const first=await w.start('lead')
  await assert.rejects(w.start('art','检查头像',{parallelFullAccess:true}),/并行/)
  await assert.rejects(w.read('test'),/并行/)
  assert.equal((await w.send('state')).tasks.length,1)
  await w.set(true)
  const second=await w.start('art')
  await assert.rejects(w.start('review'),/写入权限/)
  await w.stop(first)
  await w.stop(second)
  w.restart()
  const saved=await w.send('state')
  assert.equal(saved.parallelFullAccess,true)
  assert.deepEqual(saved.agents,before.agents)
  await w.open(w.b)
  assert.equal((await w.send('state')).parallelFullAccess,false)
  await w.open('')
  assert.equal((await w.send('state')).parallelFullAccess,false)
  await w.send('parallel.set',{path:'',enabled:true})
  await w.open(w.a)
  await w.set(false)
  await w.open('')
  assert.equal((await w.send('state')).parallelFullAccess,true)
  await w.open(w.a)
  assert.equal((await w.send('state')).parallelFullAccess,false)
})

test('read and full tasks share three slots in either order, cancellation and disabling only affect intended work',async t=>{
  const w=await fixture(t)
  const lead=await w.read('lead')
  await assert.rejects(w.start('art'),/并行/)
  await w.set(true)
  const [art,audio]=await Promise.all([w.start('art'),w.start('audio')])
  await tick()
  assert.equal(w.calls.length,3)
  assert.equal(w.calls.filter(c=>c.fullAccess&&c.writable).length,2)
  await assert.rejects(w.start('design'),/3/)
  await w.stop(lead)
  await assert.rejects(w.start('art'),/角色/)
  await assert.rejects(w.read('lead',{team:true}),/团队/)
  await assert.rejects(w.start('code','工作区写入',{fullAccess:false}),/普通写入/)
  const review=await w.read('review')
  await w.set(false)
  await w.stop(review)
  await assert.rejects(w.read('test'),/并行/)
  await assert.rejects(w.start('design'),/并行/)
  assert.equal((await w.detail(audio)).status,'running')
  await w.stop(art)
  assert.equal((await w.detail(art)).status,'stopped')
  assert.equal((await w.detail(audio)).status,'running')
  w.finish()
  assert.equal((await w.done(audio)).status,'done')
  assert.equal((await w.send('state')).tasks.length,4)
})

test('workspace writes, teams, duplicate roles and visual review capacity remain protected when enabled',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const write=await w.start('code','工作区写入',{fullAccess:false})
  await assert.rejects(w.start('art'),/普通写入/)
  await w.stop(write)
  const team=await w.read('lead',{team:true})
  await assert.rejects(w.start('art'),/团队/)
  await w.stop(team)
  const audio=await w.start('audio')
  await assert.rejects(w.read('audio'),/角色/)
  const design=await w.start('design')
  const image={independent:true,confirmImage:true,
    visual:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}
  await assert.rejects(w.read('art',image),/3/)
  await w.stop(design)
  const visual=await w.read('art',image)
  const peer=(await w.detail(visual)).peer
  assert.equal((await w.detail(visual)).profile.access,'read')
  assert.equal((await w.detail({id:peer.id})).profile.access,'read')
  assert.equal((await w.detail(audio)).status,'running')
})

test('same target in prompts and paired .meta warn both running writers without blocking or changing permissions',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const first=await w.start('art','调整 `Assets/UI/拾取 Icon.png`',modify('art','Assets/UI/拾取 Icon.png'))
  const second=await w.start('audio','检查 "assets\\UI\\拾取 Icon.png.meta"')
  const third=await w.start('design','修改 Assets/Other/Icon.png',modify('design','Assets/Other/Icon.png'))
  await tick()
  assert.equal(w.calls.length,3)
  for(const [job,other] of [[first,'audio'],[second,'art']]){
    const task=await w.detail(job)
    assert.equal(task.status,'running')
    assert.equal(task.profile.access,'full')
    assert.equal(task.conflicts.length,1)
    assert.equal(task.conflicts[0].role,other)
    assert.match(task.conflicts[0].path,/拾取 Icon\.png/)
    assert.ok(task.logs.some(e=>e.text.includes('拾取 Icon.png')))
  }
  assert.equal((await w.detail(third)).conflicts?.length||0,0)
  const reported=(await w.send('history',{path:w.a})).items.filter(t=>t.hasConflicts)
  assert.deepEqual(reported.map(t=>t.role).sort(),['art','audio'])
  assert.ok((await w.detail(third)).logs.some(e=>e.text.includes('并行')))
  w.finish()
  assert.equal((await w.done(first)).status,'done')
  w.restart()
  assert.equal((await w.detail(second)).conflicts[0].role,'art')
})

test('live file reports update both tasks even after disabling and handle late, repeated and unrelated paths',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const first=await w.start('art')
  await tick()
  const artist=w.calls[0]
  artist.onEvent({type:'files',paths:[join(w.a,'Assets','UI','shared.asset'),'../../outside.asset',null]})
  const second=await w.start('audio')
  await tick()
  const sound=w.calls[1]
  assert.equal((await w.detail(first)).conflicts?.length||0,0)
  await w.set(false)
  sound.onEvent({type:'fileIntent',paths:['Assets/UI/shared.asset.meta']})
  sound.onEvent({type:'files',paths:['Assets/UI/shared.asset.meta','Assets/UI/shared.asset']})
  artist.onEvent({type:'files',paths:['Assets/UI/shared.asset']})
  assert.equal((await w.detail(first)).conflicts.length,1)
  assert.equal((await w.detail(second)).conflicts.length,1)
  assert.ok(!(JSON.stringify((await w.send('state')).parallelRuns)).includes('outside.asset'))
  await w.stop(first)
  artist.onEvent({type:'files',paths:['Assets/late.asset']})
  sound.onEvent({type:'files',paths:['Assets/late.asset']})
  assert.equal((await w.detail(second)).conflicts.length,1)
  assert.equal((await w.detail(second)).status,'running')
  w.finish()
  await w.done(second)
  assert.deepEqual((await w.send('state')).parallelRuns,[])
})

test('diff-only updates and Chinese text expose shared paths but never raw patch bodies',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const art=await w.start('art','请修改Assets/Art/按钮.prefab的颜色。',modify('art','Assets/Art/按钮.prefab'))
  await tick()
  const other=await w.start('design','处理布局')
  await tick()
  w.calls[1].onEvent({type:'diff',diff:'diff --git a/Assets/Art/按钮.prefab b/Assets/Art/按钮.prefab\n--- a/Assets/Art/按钮.prefab\n+++ b/Assets/Art/按钮.prefab\n@@ -1 +1 @@\n-old\n+private patch content'})
  const view=(await w.send('state')).parallelRuns
  assert.deepEqual(view.find(t=>t.role==='art').files,['Assets/Art/按钮.prefab'])
  assert.ok(!JSON.stringify(view).includes('private patch content'))
  assert.equal((await w.detail(art)).conflicts[0].role,'design')
  assert.equal((await w.detail(other)).conflicts[0].role,'art')
})

test('the last concurrent writer refreshes Git after a slower inspection already in progress',async t=>{
  const stale=Promise.withResolvers(),inspecting=Promise.withResolvers()
  let changed=false,hold=false
  const w=await fixture(t,{inspect:async path=>{
    const files=changed?[' M Assets/UI/Latest.prefab']:[]
    if(hold){hold=false;inspecting.resolve();await stale.promise}
    return {path,version:'6000.3.24f1',forceText:true,git:{branch:'feat/example',writable:!files.length,files}}
  }})
  await w.set(true)
  const a=await w.start('art'),b=await w.start('audio')
  await tick()
  hold=true
  await w.send('stop',a)
  await inspecting.promise
  changed=true
  await w.send('stop',b)
  await tick()
  stale.resolve()
  await w.done(b)
  assert.deepEqual((await w.send('state')).project.git.files,[' M Assets/UI/Latest.prefab'])
})

test('an overlapping task remembers both turns when the same peer role is reused',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const a=await w.start('art')
  const b=await w.start('design','修改 Assets/First.prefab',modify('design','Assets/First.prefab'))
  await tick()
  await w.stop(b)
  const next=await w.start('design','修改 Assets/Next.prefab',modify('design','Assets/Next.prefab'))
  await tick()
  w.calls[0].onEvent({type:'files',paths:['Assets/First.prefab','Assets/Next.prefab']})
  assert.deepEqual((await w.detail(a)).conflicts.map(c=>c.path).sort(),['Assets/First.prefab','Assets/Next.prefab'])
  assert.deepEqual((await w.detail(next)).conflicts,[{role:'art',path:'Assets/Next.prefab'}])
})

test('numbers and versions mentioned by two writers do not raise spurious file warnings',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const a=await w.start('art','为 v1.6.2 调整缩放为 0.8')
  const b=await w.start('audio','为 v1.6.2 调整音量为 0.8')
  await tick()
  assert.equal((await w.detail(a)).conflicts?.length||0,0)
  assert.equal((await w.detail(b)).conflicts?.length||0,0)
})

test('a finishing peer leaves its known paths for the overlapping task only',async t=>{
  const w=await fixture(t)
  await w.set(true)
  const a=await w.start('art','处理 Assets/Dialog.prefab')
  const b=await w.start('design')
  await tick()
  await w.stop(a)
  w.calls[1].onEvent({type:'files',paths:['Assets/Dialog.prefab']})
  assert.equal((await w.detail(b)).conflicts[0].role,'art')
  await w.stop(b)
  const c=await w.start('audio','处理 Assets/Dialog.prefab')
  assert.equal((await w.detail(c)).conflicts?.length||0,0)
})
