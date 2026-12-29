import test from 'node:test'
import assert from 'node:assert/strict'
import {repairFixture} from './quality-fixture.mjs'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {writeFileSync} from 'node:fs'
import {fixture,art,code,row,tasks} from './delivery-fixture.mjs'
import {digest} from '../lib/evidence.mjs'

const keys=items=>items.map(x=>x.key)
const xml=name=>({kind:'nunit',base64:Buffer.from('<test-run total="1" passed="1" failed="0" skipped="0" inconclusive="0" result="Passed"><test-case name="'+name+'"/></test-run>').toString('base64')})

test('a draft checks only approved artifacts in this series, identifies obsolete code and test references and never dispatches',async t=>{
  const w=await fixture(t)
  const original=await w.read(w.first)
  const r=await w.read()
  assert.ok(r.delivery)
  const {options,suggested}=r.delivery
  assert.equal(options.length,5)
  assert.equal(options.find(x=>x.role==='art').sha256,digest(art))
  assert.equal(options.find(x=>x.role==='code').name,'CrystalPickupFx.cs')
  assert.equal(suggested.length,3)
  assert.equal(suggested.find(x=>x.role==='audio').sha256,w.clips[2].sha256)
  assert.equal(suggested.find(x=>x.role==='art').edition,1)
  assert.equal(suggested.find(x=>x.role==='audio').edition,2)
  const check=await w.send('acceptance.check',{id:w.next.id,version:0,keys:keys(suggested)})
  assert.deepEqual(check.suggestions.map(x=>[x.role,x.action]),[['code','revise'],['test','retest']])
  for(const [i,role] of ['code','test'].entries()){
    const item=check.checks.find(x=>x.role===role)
    assert.equal(item.status,'old')
    assert.ok(item.findings.some(x=>x.name===w.clips[i].name&&x.line>0))
    assert.ok(check.suggestions[i].feedback.includes(w.clips[2].name))
  }
  assert.equal(check.unity.status,'required')
  assert.equal((await w.read()).version,0)
  assert.deepEqual(w.calls,[])
  const saved=await w.select({keys:keys(suggested)})
  assert.equal(saved.verdict,'pending')
  assert.equal(saved.version,1)
  assert.equal(saved.selection.picks.length,3)
  assert.equal(saved.selection.picks.find(p=>p.role==='audio').taskId,row(w.next,'audio').id)
  assert.ok(!JSON.stringify(saved).includes('<body>'))
  w.restart()
  assert.deepEqual((await w.read()).selection,saved.selection)
  assert.deepEqual(await w.read(w.first),original)
  const {markdown}=await w.send('acceptance.report',{id:w.next.id})
  for(const s of ['最终版本','交付关联检查','沿用旧证据','仍需 Unity 实测',w.clips[0].name,w.clips[1].name,w.clips[2].sha256,row(w.next,'audio').id])
    assert.ok(markdown.includes(s),s)
  assert.deepEqual(w.calls,[])
})

test('server validates role, project, series, sha, revision, confirmation and latest batch, and keeps prior reviews on reselection',async t=>{
  const w=await fixture(t)
  const {delivery:d}=await w.read()
  assert.ok(d)
  const earlier=d.options.filter(x=>x.role==='audio'&&x.edition===1)
  const choice=keys(d.suggested)
  for(const p of [{confirmed:false},{keys:[]},{keys:['other']},{keys:[...choice,earlier[0].key]},
    {sha256:'spoof'},{keys:[choice[0],choice[0]]},{id:w.first.id},{version:1},{path:w.b}]){
    await assert.rejects(w.select({keys:choice,...p}))
  }
  const foreign=await w.run({role:'art',prompt:'其他任务'})
  await assert.rejects(w.select({keys:[foreign.id]}))
  await assert.rejects(w.select({id:foreign.id,keys:choice}))
  assert.equal((await w.read()).version,0)
  const a=await w.select({keys:choice})
  await assert.rejects(w.select({keys:[earlier[1].key]}),/变更/)
  const b=await w.send('acceptance.review',{id:w.next.id,version:1,decision:'accept',items:a.criteria.map(()=>({status:'pass',evidence:'已人工核对'}))})
  assert.equal(b.verdict,'accepted')
  const c=await w.select({version:b.version,keys:[earlier[1].key]})
  assert.equal(c.verdict,'pending')
  assert.deepEqual(c.items,[])
  assert.equal(c.history.at(-1).selection.hash,a.selection.hash)
  assert.equal(c.selection.picks[0].clipIndex,1)
  assert.equal(c.selection.picks[0].taskId,row(w.first,'audio').id)
  assert.notEqual(c.selection.hash,a.selection.hash)
  assert.equal((await w.read(w.first)).selection,undefined)
})

test('reviewed linked rework reuses selected assets, authenticates inputs, reruns code before tests and carries only unchanged picks',async t=>{
  const w=await fixture(t)
  const {delivery:d}=await w.read()
  assert.ok(d)
  const saved=await w.select({keys:keys(d.suggested)})
  const rows=tasks.map(({role})=>{
    const proposal=saved.delivery.suggestions.find(x=>x.role===role)
    return proposal?{...proposal,access:'read'}:{role,action:'keep'}
  })
  const auth=await w.grant(w.next,rows)
  for(const extra of [{},{deliveryVersion:0},{deliveryVersion:1,approved:false}])
    await assert.rejects(w.send('dispatch.rework',{...auth,...extra}))
  assert.deepEqual(w.calls,[])
  const fresh=await w.done(await w.send('dispatch.rework',{...auth,deliveryVersion:1}))
  assert.equal(fresh.status,'done',fresh.error)
  assert.deepEqual(w.calls.map(x=>x.role),['code','test','lead'])
  for(const {prompt} of w.calls){
    assert.match(prompt,/最终选定/)
    assert.ok(prompt.includes(w.clips[2].sha256))
  }
  for(const role of ['art','audio'])assert.equal(row(fresh,role).id,row(w.next,role).id)
  for(const role of ['test','code'])assert.notEqual(row(fresh,role).id,row(w.next,role).id)
  const record=await w.read(fresh)
  assert.equal(record.verdict,'pending')
  assert.deepEqual(record.selection.picks.map(x=>x.role),['art','audio'])
  assert.equal(record.delivery.checks.find(x=>x.role==='test').status,'current')
  assert.equal(record.delivery.unity.status,'required')
  assert.deepEqual(record.delivery.suggestions,[])
  assert.deepEqual((await w.read()).selection,saved.selection)
  await assert.rejects(w.send('dispatch.rework',{...auth,deliveryVersion:1}),/最新|已有/)
})

test('matching words, a manually uploaded report or a changed WAV never prove Unity ran against the selection',async t=>{
  const w=await fixture(t,{test:clips=>'历史对比 '+clips[0].name+'，另一个 unrelated.wav，已通过 Unity'})
  const {delivery:d}=await w.read()
  assert.ok(d)
  const a=await w.select({keys:keys(d.suggested)})
  const b=await w.send('acceptance.attach',{id:w.next.id,version:a.version,...xml(w.clips[0].name)})
  assert.equal(b.delivery.unity.status,'required')
  assert.ok(b.delivery.checks.some(x=>x.findings.some(f=>f.where.includes('NUnit')&&f.name===w.clips[0].name)))
  assert.ok(!JSON.stringify(b.delivery).includes('unrelated.wav'))
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  db.prepare('UPDATE sounds SET wav=? WHERE task=?').run(Buffer.from('bad'),row(w.next,'audio').id)
  db.close()
  const c=await w.read()
  assert.ok(c.delivery.warnings.length)
  assert.ok(c.dispatchIssues.length)
  assert.notEqual(c.delivery.checks.find(x=>x.role==='test')?.status,'current')
  await assert.rejects(w.select({keys:keys(d.suggested),version:b.version}))
})

test('an actual editor job is bound to the selected combination; imported XML, re-selection and detachment never inherit the run',async t=>{
  const w=await fixture(t,{verifyEditor:async()=>({attachment:xml('PickupTests'),
    proof:{mode:'playmode',runId:42,at:Date.now(),version:'6000.3.24f1'}})})
  const {delivery:d}=await w.read(),id=w.next.id
  const first=await w.select({keys:keys(d.suggested)})
  const {jobId}=await w.send('editor.verify',{id,version:first.version,mode:'playmode',confirmed:true})
  assert.equal((await w.send('editor.result',{id,jobId})).status,'done')
  const verified=await w.read()
  assert.equal(verified.delivery.unity.status,'recorded')
  const earlier=d.options.find(x=>x.role==='audio'&&x.clipIndex===1)
  const older=await w.select({keys:[earlier.key],version:verified.version})
  assert.equal(older.delivery.unity.status,'required')
  const again=await w.select({keys:keys(d.suggested),version:older.version})
  assert.equal(again.delivery.unity.status,'required')
  const noFiles=await w.send('acceptance.detach',{id,version:again.version,fileId:again.files[0].id})
  assert.equal(noFiles.delivery.unity.status,'required')
  const imported=await w.send('acceptance.attach',{id,version:noFiles.version,...xml('PickupTests'),selectionHash:again.selection.hash,
    editor:{mode:'playmode',runId:123,at:Date.now()}})
  assert.equal(imported.delivery.unity.status,'required')
})

test('a specific obsolete Tooltip survives a new filename elsewhere; a plain comparison stays advisory',async t=>{
  const w=await fixture(t,{code:clips=>code(clips[0].name)+'\nB 版备选 '+clips[1].name,
    test:clips=>'A/B 对照 '+clips[0].name+'、'+clips[1].name})
  const d=(await w.read()).delivery
  const b=d.options.find(x=>x.clipIndex===1)
  const choice=await w.select({keys:[b.key]})
  const codeCheck=choice.delivery.checks.find(c=>c.role==='code')
  assert.equal(codeCheck.status,'old')
  assert.ok(codeCheck.findings.some(f=>f.where.includes('Tooltip')&&f.match==='other'))
  assert.equal(choice.delivery.checks.find(c=>c.role==='test').status,'mixed')
  assert.equal(choice.delivery.suggestions[0].role,'code')
  assert.equal(choice.delivery.suggestions[1].action,'retest')
})

test('rechecking does not swap the selected historical take; explicit recombination supplies it to the lead',async t=>{
  const w=await fixture(t)
  const {options,suggested}= (await w.read()).delivery
  const b=options.find(p=>p.clipIndex===1)
  const chosen=suggested.map(p=>p.role==='audio'?b:p)
  const selected=await w.select({keys:keys(chosen)})
  const g=await w.grant(w.next,[])
  const recheck=await w.done(await w.send('dispatch.resummarize',{id:g.id,version:g.version,revision:g.revisions.lead,
    confirmed:true,contextToken:g.contextToken}))
  assert.equal(recheck.status,'done')
  assert.equal(recheck.audioSource,w.next.audioSource)
  assert.deepEqual((await w.read(recheck)).selection.picks,selected.selection.picks)
  assert.match(w.calls[0].prompt,/另选.*历史版本/)
  const rows=tasks.map(({role})=>({role,action:'keep',sourceId:role==='audio'?b.taskId:row(w.next,role).id}))
  const result=await w.done(await w.send('dispatch.rework',{...await w.grant(recheck,rows),deliveryVersion:0}))
  assert.equal(result.status,'done',result.error)
  assert.deepEqual(w.calls.map(c=>c.role),['lead','lead'])
  assert.equal(result.audioSource,b.taskId)
  assert.ok(w.calls[1].prompt.includes(b.sha256))
  assert.equal((await w.read(result)).selection.hash,selected.selection.hash)
})

test('a rejected historical member cannot be passed via final picks, even if the latest member is healthy',async t=>{
  const w=await fixture(t)
  const b=(await w.read()).delivery.options.find(p=>p.clipIndex===1)
  const saved=await w.select({keys:[b.key]})
  const child=await w.send('acceptance.get',{id:b.taskId})
  await w.send('acceptance.review',{id:b.taskId,version:child.version,decision:'return',items:child.criteria.map(()=>({status:'fail',evidence:'旧件缺陷'}))})
  const result=await w.read()
  assert.ok(result.dispatchIssues.some(s=>s.includes('音效')))
  await assert.rejects(w.send('acceptance.review',{id:w.next.id,version:saved.version,decision:'accept',
    items:saved.criteria.map(()=>({status:'pass',evidence:'确认'}))}),/验收条件/)
})

test('only standalone filenames and hashes count, including a Windows path, case variation and adjacent CJK text',async t=>{
  const w=await fixture(t,{code:clips=>'请使用'+clips[0].name+'进行测试。另有 other-'+clips[1].name+' 和 '+clips[1].name+'.bak',
    test:clips=>'音效 C:\\tmp\\'+clips[1].name.toUpperCase()})
  const {checks}= (await w.read()).delivery
  assert.deepEqual(checks.find(c=>c.role==='code').findings.map(f=>f.name),[w.clips[0].name])
  assert.deepEqual(checks.find(c=>c.role==='test').findings.map(f=>f.name),[w.clips[1].name])
})

test('a failure in member evidence cannot retain the current-version badge or be mistaken for a passing Unity run',async t=>{
  const w=await fixture(t)
  const d=(await w.read()).delivery
  const b=d.options.find(p=>p.clipIndex===1)
  const saved=await w.select({keys:[b.key]})
  assert.equal(saved.delivery.checks.find(c=>c.role==='test').status,'current')
  const bad=Buffer.from('<test-run total="1" passed="0" failed="1" skipped="0" inconclusive="0" result="Failed"/>').toString('base64')
  await w.send('acceptance.attach',{id:row(w.next,'test').id,version:0,kind:'nunit',base64:bad})
  const r=await w.read()
  assert.ok(r.dispatchIssues.some(x=>x.includes('测试')))
  assert.equal(r.delivery.checks.find(c=>c.role==='test').status,'unknown')
  assert.equal(r.delivery.unity.status,'required')
})

test('a changed implementation in a retained member invalidates the final file even if its first lead had no manifest',async t=>{
  const w=await fixture(t)
  const d=(await w.read()).delivery
  const saved=await w.select({keys:keys(d.suggested)})
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  db.prepare("UPDATE tasks SET body=json_remove(body,'$.handoff') WHERE id=?").run(w.first.id)
  const id=row(w.next,'code').id
  const old=JSON.parse(db.prepare('SELECT body FROM tasks WHERE id=?').get(id).body)
  old.result+='changed documentation'
  db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(old),id)
  db.close()
  const r=await w.read()
  assert.equal(r.delivery.confirmed,false)
  assert.ok(r.delivery.failed.length)
  assert.equal(r.selection.hash,saved.selection.hash)
  assert.equal(r.delivery.options.filter(p=>p.role==='code').length,0)
})

test('tracked C# uses a real path and hash, reports on-disk lines and fails closed on a matching asset with a changed meta',async t=>{
  let source
  const w=await fixture(t,{writeSource(req,clips){
    source='class Pickup {\n [Tooltip("'+clips[0].name+'")]\n AudioClip clip;\n}\n'
    writeFileSync(join(req.cwd,'Assets/Pickup.cs'),source)
    writeFileSync(join(req.cwd,'Assets/Pickup.cs.meta'),'guid: 123')
    req.onEvent({type:'files',paths:['Assets/Pickup.cs','../excluded.cs']})
    return {result:'源文件已保存'}
  }})
  const r=await w.read()
  const script=r.delivery.options.find(p=>p.role==='code')
  assert.equal(script.path,'Assets/Pickup.cs')
  assert.equal(script.sha256,digest(source))
  assert.ok(!JSON.stringify(r.delivery).includes('excluded.cs'))
  const saved=await w.select({keys:keys(r.delivery.suggested)})
  assert.ok(saved.delivery.checks.find(c=>c.role==='code').findings.some(f=>f.where.startsWith(script.path)&&f.line===2))
  writeFileSync(join(w.a,'Assets/Pickup.cs.meta'),'guid: 456')
  const stale=await w.read()
  assert.ok(stale.delivery.failed.length)
  assert.equal(stale.delivery.confirmed,false)
  assert.equal(stale.delivery.options.some(p=>p.name===script.name),false)
  await assert.rejects(w.select({version:saved.version,keys:[script.key]}))
})

test('a second window changing a pick while dispatch inspects the project invalidates the entire approval before workers start',async t=>{
  let pause
  const w=await fixture(t,{inspect:async path=>{
    if(pause)await pause()
    return {path,version:'6000.3.24f1',forceText:true,git:{branch:'feat/example',writable:true,files:[]}}
  }})
  const d=(await w.read()).delivery
  const saved=await w.select({keys:keys(d.suggested)})
  const rows=tasks.map(({role})=>role==='test'?{role,action:'retest',access:'read',feedback:'核对引用'}:{role,action:'keep'})
  const auth=await w.grant(w.next,rows)
  const gate=Promise.withResolvers(),ready=Promise.withResolvers()
  pause=async()=>{ready.resolve();await gate.promise}
  const dispatch=w.send('dispatch.rework',{...auth,deliveryVersion:saved.version})
  await ready.promise
  try{await w.select({version:saved.version,keys:[d.options.find(x=>x.clipIndex===1).key]})}
  finally{gate.resolve()}
  await assert.rejects(dispatch,/已变更/)
  assert.deepEqual(w.calls,[])
  assert.equal((await w.send('dispatch.versions',{id:w.next.id})).latestId,w.next.id)
})

test('review export separates provenance from the selected delivery without rewriting the approved record',async t=>{
  const w=await fixture(t,{
    code:([a,b])=>code(b.name)+'\n旧版 '+a.name+' 仅保留为历史对照',
    test:([a,b])=>'| 最终文件 | '+b.name+' |\n| 来源原件 | '+a.name+' |'
  })
  const [a,b]=w.clips
  const {options}=(await w.read()).delivery
  const saved=await w.select({keys:[options.find(p=>p.name===b.name).key]})
  const id=w.next.id
  const approved=await w.send('acceptance.review',{id,version:saved.version,decision:'accept',
    items:saved.criteria.map(()=>({status:'pass',evidence:'已人工核对'}))})
  const {markdown}=await w.send('acceptance.report',{id})
  assert.match(markdown,/程序 · 已核对当前版本/)
  assert.match(markdown,/测试 · 已核对当前版本/)
  assert.match(markdown,/历史对照（不计入实际引用）/)
  assert.ok(markdown.includes('测试交付 第 2 行 · '+a.name+' · 来源原件'))
  assert.ok(markdown.includes(b.name+' · 选定版本'))
  assert.doesNotMatch(markdown,/多版本引用|关联返工建议|undefined/)
  assert.deepEqual((await w.read()).selection,approved.selection)
  assert.equal((await w.read()).verdict,'accepted')
  assert.equal((await w.read()).version,approved.version)
  assert.deepEqual(w.calls,[])
})

test('repair carries the selected art unchanged and a selection edit invalidates the new evidence even after restoring the same picks',async t=>{
  const w=await repairFixture(t,{art:true})
  const original=await w.get()
  assert.deepEqual(original.selection.picks.map(p=>p.role),['art','code'])
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.phase,'awaiting_review',JSON.stringify(done.reason))
  const id=done.newTaskId
  const review=await w.send('acceptance.get',{id})
  assert.equal(review.selection.from,w.id)
  assert.deepEqual(review.selection.picks,[original.selection.picks[0]])
  assert.ok(review.delivery.confirmed&&review.assessment.eligible)
  assert.doesNotMatch(w.requests[0].prompt,/私有图标预览/)
  const edit=(version,items)=>w.send('acceptance.select',{id,version,keys:keys(items),confirmed:true})
  const edited=await edit(review.version,review.delivery.suggested)
  assert.equal(edited.assessment.eligible,false)
  const restored=await edit(edited.version,review.selection.picks)
  assert.equal(restored.selection.hash,review.selection.hash)
  assert.notEqual(restored.assessment.fingerprint,review.assessment.fingerprint)
  assert.equal(restored.assessment.correction.status,'unverified')
  assert.equal(restored.assessment.eligible,false)
})
