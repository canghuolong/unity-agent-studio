import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const pass={status:'pass',evidence:'已对照运行截图核查，反馈符合要求'}
const review=(w,task,options={})=>w.send('acceptance.get',{path:w.a,id:task.id,...options})
const commit=(w,task,version,items,options={})=>w.send('acceptance.review',{
  path:w.a,id:task.id,version,items,decision:'accept',...options
})
const attach=(w,task,version,kind,data)=>w.send('acceptance.attach',{
  path:w.a,id:task.id,version,kind,base64:Buffer.from(data).toString('base64')
})
const xml=(failed=0)=>'<test-run id="2" total="2" passed="'+(2-failed)+'" failed="'+failed+
  '" skipped="0" inconclusive="0" result="'+(failed?'Failed':'Passed')+'"></test-run>'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')

test('only passed criteria can omit evidence, including in mixed reviews',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const task=await w.run({criteria:['触发点正确','提示清晰']})
  const blank={status:'pass',evidence:''}
  const {version}=await review(w,task)
  for(const status of ['fail','insufficient']){
    for(const evidence of [undefined,'','  \n']){
      await assert.rejects(commit(w,task,version,[pass,{status,evidence}],{decision:'return'}),/依据|证据|原因/)
    }
  }
  for(const evidence of [null,1,'a'.repeat(801),'\x00']){
    await assert.rejects(commit(w,task,version,[pass,{status:'pass',evidence}]))
  }
  const returned=await commit(w,task,version,[blank,{status:'fail',evidence:'文字被截断'}],{decision:'return'})
  assert.equal(returned.verdict,'changes')
  const accepted=await commit(w,task,returned.version,[{status:'pass'},{status:'pass',evidence:'  '}])
  assert.equal(accepted.verdict,'accepted')
  assert.deepEqual(accepted.items,[blank,blank])
  const {markdown}=await w.send('acceptance.report',{path:w.a,id:task.id})
  assert.match(markdown,/^- 触发点正确 · 通过$/m)
  assert.match(markdown,/^  - 2 · 通过$/m)
  assert.match(markdown,/文字被截断/)
})

test('a result is not human acceptance and stale reviews cannot overwrite another window',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const task=await w.run({criteria:['触发点正确','提示清晰']})
  assert.equal(task.status,'done')
  assert.match(w.calls[0].prompt,/触发点正确/)
  const first=await review(w,task)
  assert.equal(first.verdict,'pending')
  assert.deepEqual(first.criteria.map(c=>c.label),['触发点正确','提示清晰'])
  for(const invalid of [[],[pass],[pass,{...pass,status:'insufficient'}],
    [pass,{...pass,status:'fail'}],[pass,{...pass,status:'unknown'}]]){
    await assert.rejects(commit(w,task,first.version,invalid))
  }
  const missing=await commit(w,task,first.version,[pass,{status:'insufficient',evidence:'还缺实机录屏'}],{decision:'return'})
  assert.equal(missing.verdict,'insufficient')
  await assert.rejects(commit(w,task,first.version,[pass,pass]),/变更/)
  const changes=await commit(w,task,missing.version,[pass,{status:'fail',evidence:'遮挡按钮'}],{decision:'return'})
  assert.equal(changes.verdict,'changes')
  const accepted=await commit(w,task,changes.version,[pass,pass])
  assert.equal(accepted.verdict,'accepted')
  w.restart()
  assert.equal((await review(w,task)).history.length,3)
  assert.equal((await w.send('history',{path:w.a})).items[0].verdict,'accepted')
  const {markdown}=await w.send('acceptance.report',{path:w.a,id:task.id})
  for(const expected of [task.id,'验收通过','触发点正确','已对照运行截图','还缺实机录屏','遮挡按钮'])assert.ok(markdown.includes(expected))
  await w.open(w.b)
  await assert.rejects(review(w,task,{path:w.b}))
  await assert.rejects(commit(w,task,accepted.version,[pass,pass],{path:w.b}))
  await assert.rejects(w.send('acceptance.report',{path:w.b,id:task.id}))
})

test('knowledge evidence is linked by ID and section, checks only material used, and requires retesting after a relevant edit',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const file=join(w.a,'docs','art.md')
  const write=(a,b)=>writeFileSync(file,'# 颜色\n'+a+'\n# 布局\n'+b)
  write('guide-original','old')
  const initial=await w.send('context.get',{path:w.a})
  const entries=['颜色','布局'].map((title,i)=>({id:'rule'+i,title,body:'',enabled:true,sources:['docs/art.md#'+title]}))
  await w.send('context.save',{...initial,path:w.a,entries})
  const task=await w.run({criteria:['看图'],knowledgeIds:['rule0'],verifyEntries:true})
  const first=await review(w,task)
  assert.equal(first.criteria.length,2)
  assert.equal(first.criteria[1].entryId,'rule0')
  assert.deepEqual(first.knowledge[0].sources,['docs/art.md#颜色'])
  assert.doesNotMatch(JSON.stringify(first),/guide-original|rule1/)
  const done=await commit(w,task,first.version,[pass,pass])
  write('guide-original','unrelated')
  assert.equal((await review(w,task)).verdict,'accepted')
  writeFileSync(file,'# 颜色\nguide-original')
  assert.equal((await review(w,task)).verdict,'accepted','an unrelated missing section cannot invalidate accepted work')
  write('guide-updated','unrelated')
  const later=await review(w,task)
  assert.equal(later.verdict,'stale')
  assert.match(later.stale.join(' '),/rule0/)
  await assert.rejects(commit(w,task,done.version,[pass,pass]),/复验/)
  const {markdown}=await w.send('acceptance.report',{path:w.a,id:task.id})
  assert.match(markdown,/复验/)
  assert.match(markdown,/docs\/art.md#颜色/)
  assert.doesNotMatch(markdown,/guide-original|guide-updated/)
})

test('screenshot and test result evidence are scoped, versioned, validated, and failed tests block acceptance',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const task=await w.run()
  const initial=await review(w,task)
  for(const [kind,data] of [['nunit','<bad/>'],['nunit',xml().replace('passed="2"','passed="0"')],
    ['nunit',xml().replace('total="2"','total="0"')],['image','not an image'],['image',Buffer.alloc(180000)],['text','script']])
    await assert.rejects(attach(w,task,initial.version,kind,data))
  const shot=await attach(w,task,initial.version,'image',png)
  const attachment=shot.files[0]
  await assert.rejects(attach(w,task,initial.version,'nunit',xml()))
  assert.equal(attachment.mime,'image/png')
  const got=await w.send('acceptance.file',{path:w.a,id:task.id,fileId:attachment.id})
  assert.equal(got.base64,png.toString('base64'))
  const failures=await attach(w,task,shot.version,'nunit',xml(1))
  assert.equal(failures.files[1].summary.failed,1)
  await assert.rejects(commit(w,task,failures.version,[pass]),/测试/)
  const removed=await w.send('acceptance.detach',{path:w.a,id:task.id,fileId:failures.files[1].id,version:failures.version})
  const success=await attach(w,task,removed.version,'nunit',xml())
  const done=await commit(w,task,success.version,[pass])
  assert.equal(done.verdict,'accepted')
  const revise=await w.send('acceptance.detach',{path:w.a,id:task.id,fileId:attachment.id,version:done.version})
  assert.equal(revise.verdict,'pending')
  const other=await w.run()
  await assert.rejects(w.send('acceptance.file',{path:w.a,id:other.id,fileId:attachment.id}))
  await w.open(w.b)
  await assert.rejects(w.send('acceptance.file',{path:w.b,id:task.id,fileId:attachment.id}))
})

test('recorded delivery files, command outcomes, Unity console data and audio evidence have independent provenance',async t=>{
  const w=workspace(t,{run:async r=>{
    r.onEvent({type:'command',exitCode:0})
    r.onEvent({type:'command',exitCode:1})
    r.onEvent({type:'files',paths:['Assets/example.cs','../../outside']})
    return {result:'已处理'}
  },readPipeline:async()=>({state:'ready',version:'6000.3.24f1',errors:0,warnings:3})})
  await w.open(w.a)
  const file=join(w.a,'Assets','example.cs')
  writeFileSync(file,'internal class Sample {}')
  const {profiles}=await w.send('agents',{path:w.a,scope:'project'})
  await w.send('agent.save',{path:w.a,role:'code',scope:'project',revision:0,config:{...profiles.code,pipeline:true}})
  const task=await w.run({role:'code',writable:true,branch:'feat/example'})
  const initial=await review(w,task)
  assert.equal(initial.automated.commands.failed,1)
  assert.equal(initial.automated.commands.total,2)
  assert.equal(initial.automated.unity.warnings,3)
  assert.deepEqual(initial.tracked.map(f=>f.path),['Assets/example.cs'])
  assert.doesNotMatch(JSON.stringify(initial),/internal class|outside/)
  writeFileSync(file,'internal class Changed {}')
  assert.equal((await review(w,task)).verdict,'stale')
  const sound=await w.send('audio.render',{path:w.a,spec:{preset:'hit',durationMs:200,pitch:0,seed:1,level:75}})
  const audio=await review(w,sound)
  assert.match(audio.automated.sounds[0].name,/hit-.*\.wav/)
  assert.equal(audio.automated.sounds[0].bytes,19244)
  assert.equal(audio.verdict,'pending')
})

test('failed tasks cannot be accepted and unchecked arbitrary paths or malformed criteria cannot be submitted',async t=>{
  const w=workspace(t,{run:async()=>{throw Error('任务中断')}})
  await w.open(w.a)
  for(const bad of ['not-array',[' '],['a','a'],Array(14).fill('abc'),['x'.repeat(500)]])
    await assert.rejects(w.run({criteria:bad}),/验收/)
  assert.equal(w.calls.length,0)
  const task=await w.run()
  await assert.rejects(review(w,task),/完成/)
  await assert.rejects(commit(w,task,0,[pass]))
})

test('history filters the last recorded human decision without including failed tasks in the pending queue',async t=>{
  const w=workspace(t,{run:async r=>{if(r.prompt.endsWith('故障'))throw Error('故障'); return {result:'检查结果'}}})
  await w.open(w.a)
  const pending=await w.run({prompt:'任务A'})
  const accepted=await w.run({prompt:'任务B'})
  const changed=await w.run({prompt:'任务C'})
  await w.run({prompt:'故障'})
  await commit(w,accepted,0,[pass])
  await commit(w,changed,0,[{status:'fail',evidence:'需修订'}],{decision:'return'})
  const filtered=async verdict=>(await w.send('history',{path:w.a,verdict})).items.map(r=>r.id)
  assert.deepEqual(await filtered('pending'),[pending.id])
  assert.deepEqual(await filtered('accepted'),[accepted.id])
  assert.deepEqual(await filtered('changes'),[changed.id])
  await assert.rejects(filtered('other'))
})

test('file-change verification checks the Unity meta pair and detects changes made after acceptance',async t=>{
  const w=workspace(t,{run:async r=>{
    r.onEvent({type:'files',paths:[join(w.a,'Assets','SoundCue.cs')]})
    return {result:'完成脚本'}
  }})
  await w.open(w.a)
  const file=join(w.a,'Assets','SoundCue.cs')
  writeFileSync(file,'class Cue{}')
  const input={role:'code',writable:true,branch:'feat/example'}
  const first=await w.run(input)
  const observed=await review(w,first)
  assert.deepEqual(observed.automated.unpaired,['Assets/SoundCue.cs'])
  await assert.rejects(commit(w,first,0,[pass]),/meta/)
  writeFileSync(file+'.meta','fileFormatVersion: 2\nguid: 1')
  assert.equal((await review(w,first)).verdict,'stale')
  const second=await w.run(input)
  const ok=await review(w,second)
  assert.deepEqual(ok.automated.unpaired,[])
  assert.equal((await commit(w,second,ok.version,[pass])).verdict,'accepted')
  writeFileSync(file+'.meta','fileFormatVersion: 2\nguid: 2')
  assert.equal((await review(w,second)).verdict,'stale')
})

test('NUnit evidence must be structurally consistent and cannot imply an automatic pass',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const task=await w.run()
  for(const broken of [xml().replace('result="Passed"','result="Passed" broken'),xml().replace('total="2"','bogus="total=\'2\'"'),
    xml().replace('total="2"','total="2" total="9"'),xml().replace('passed="2"','passed="1"')])
    await assert.rejects(attach(w,task,0,'nunit',broken),/XML/)
  const success=await attach(w,task,0,'nunit',xml())
  assert.equal(success.verdict,'pending')
})
