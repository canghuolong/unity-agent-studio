import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const lesson={title:'拾取提示',body:'提示时长约 300 毫秒',evidence:'试听记录 A 与 B 均不遮挡按钮反馈'}
const entry=(id,roles)=>({id,title:id,enabled:true,body:'rule-'+id,...(roles&&{roles})})
const options=(w,task)=>({path:w.a,id:task.id,...lesson})
const list=w=>w.send('context.candidates',{path:w.a})
const doc=w=>w.send('context.get',{path:w.a})
const approve=async(w,id,options={})=>{
  const {revision,token}=await doc(w)
  return w.send('context.review',{path:w.a,id,revision,token,decision:'approve',roles:['audio'],...options})
}

test('agent lessons wait for human approval, remain local across restarts, preserve source and can be retired',async t=>{
  const w=workspace(t,{run:async r=>{
    if(r.proposeKnowledge) await r.proposeKnowledge(lesson)
    return {result:'试听结束'}
  }})
  await w.open(w.a)
  const task=await w.run({learn:true})
  const initial=await doc(w)
  assert.equal(initial.entries.length,0)
  assert.equal(existsSync(initial.file),false)
  w.restart()
  const candidates=await list(w)
  assert.equal(candidates.items.length,1)
  const [first]=candidates.items
  assert.equal(first.taskId,task.id)
  assert.equal(first.role,'art')
  assert.equal(first.status,'pending')
  await w.run()
  assert.doesNotMatch(w.calls.at(-1).prompt,/提示时长/)
  assert.equal(w.calls.at(-1).proposeKnowledge,undefined)
  await assert.rejects(approve(w,first.id,{token:'stale'}),/变更/)
  await assert.rejects(approve(w,first.id,{roles:['toString']}))
  assert.equal((await list(w)).items[0].status,'pending')
  const saved=await approve(w,first.id)
  const accepted=saved.entries[0]
  assert.equal(accepted.id,first.id)
  assert.equal(accepted.origin.taskId,task.id)
  assert.equal(accepted.origin.evidence,lesson.evidence)
  assert.equal(accepted.enabled,true)
  assert.deepEqual(accepted.roles,['audio'])
  assert.equal((await list(w)).items[0].status,'approved')
  await assert.rejects(approve(w,first.id))
  await w.run()
  assert.doesNotMatch(w.calls.at(-1).prompt,/提示时长/)
  await w.run({role:'audio',renderAudio:false})
  assert.match(w.calls.at(-1).prompt,/提示时长/)
  assert.doesNotMatch(w.calls.at(-1).prompt,/试听记录 A/)
  const off=await w.send('context.save',{...saved,path:w.a,entries:[{...accepted,enabled:false}]})
  assert.equal(off.entries[0].origin.taskId,task.id)
  await w.run({role:'audio',renderAudio:false})
  assert.doesNotMatch(w.calls.at(-1).prompt,/提示时长/)
  assert.equal(JSON.parse(readFileSync(saved.file)).entries[0].enabled,false)
})

test('manual proposals require a finished source and evidence, reject across projects and cannot be revived silently', async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const task=await w.run()
  const p=options(w,task)
  await assert.rejects(w.send('context.propose',{...p,evidence:' '}))
  await assert.rejects(w.send('context.propose',{...p,id:'missing'}))
  const item=await w.send('context.propose',p)
  await assert.rejects(w.send('context.propose',p),/重复/)
  await w.open(w.b)
  assert.equal((await w.send('context.candidates',{path:w.b})).items.length,0)
  await assert.rejects(w.send('context.review',{id:item.id,path:w.b,decision:'reject'}))
  await assert.rejects(w.send('context.propose',{...p,path:w.b}))
  await w.open(w.a)
  await w.send('context.review',{id:item.id,path:w.a,decision:'reject',note:'仅用于当前关卡'})
  const row=(await list(w)).items[0]
  assert.equal(row.status,'rejected')
  assert.equal(row.note,'仅用于当前关卡')
  await assert.rejects(approve(w,item.id))
  assert.equal(existsSync((await doc(w)).file),false)
})

test('role scoping and explicit selection only narrow active material, preserving Markdown ownership',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  writeFileSync(join(w.a,'docs','style.md'),'# 色彩\n明度约定')
  const entries=[entry('base'),{...entry('palette',['art','review']),sources:['docs/style.md#色彩']},
    entry('sound',['audio']),{...entry('unused'),enabled:false}]
  const init=await doc(w)
  await assert.rejects(w.send('context.save',{...init,path:w.a,entries:[entry('art',['admin'])]}))
  await w.send('context.save',{...init,path:w.a,entries})
  const only=await w.run({knowledgeIds:['palette']})
  assert.equal(only.context.enabled,1)
  assert.match(w.calls[0].prompt,/"entryId"\s*:\s*"palette"/)
  assert.doesNotMatch(w.calls[0].prompt,/rule-base|rule-sound|rule-unused/)
  for (const bad of [['sound'],['unused'],['missing'],['base','base'],'palette'])
    await assert.rejects(w.run({knowledgeIds:bad}),/知识/)
  const none=await w.run({knowledgeIds:[]})
  assert.equal(none.context.enabled,0)
  const normal=await w.run()
  assert.equal(normal.context.enabled,2)
  assert.doesNotMatch(w.calls.at(-1).prompt,/rule-sound/)
})

test('architecture material is scoped to the architect, never implicitly loaded by a fixed team',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const initial=await doc(w)
  const file=join(w.a,'docs','schema.md')
  writeFileSync(file,'# 兼容\n旧存档保留物品编号')
  const entries=[{...entry('schema',['architect']),sources:['docs/schema.md#兼容']}]
  await w.send('context.save',{...initial,path:w.a,entries})
  const job=await w.run({role:'architect',prompt:'分析物品编号',knowledgeIds:['schema']})
  assert.equal(job.context.enabled,1)
  assert.match(w.calls[0].prompt,/旧存档保留物品编号/)
  assert.equal(w.calls[0].writable,false)
  assert.equal(w.calls[0].proposeKnowledge,undefined)
  await assert.rejects(w.run({role:'code',knowledgeIds:['schema']}),/知识/)
  writeFileSync(file,'# 已更名\n旧存档保留物品编号')
  await assert.rejects(w.run({role:'architect',prompt:'分析物品编号'}),/schema/)
  const team=await w.run({role:'lead',team:true})
  assert.equal(team.status,'done')
  assert.equal(w.calls.length,8)
  for(const turn of w.calls.slice(1))assert.doesNotMatch(turn.prompt,/rule-schema/)
})

test('missing Markdown blocks only the tasks that would include it',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const initial=await doc(w)
  const file=join(w.a,'docs','music.md')
  writeFileSync(file,'# 频率\n中文资料')
  const entries=[entry('common'),{...entry('music',['audio']),sources:['docs/music.md#频率']}]
  await w.send('context.save',{...initial,path:w.a,entries})
  writeFileSync(file,'# 已更名\n中文资料')
  assert.equal((await doc(w)).issues.length,1)
  assert.equal((await w.run()).context.enabled,1)
  assert.equal((await w.run({role:'audio',renderAudio:false,knowledgeIds:['common']})).context.enabled,1)
  await assert.rejects(w.run({role:'audio',renderAudio:false}),/music/)
  await assert.rejects(w.run({role:'audio',renderAudio:false,knowledgeIds:['music']}),/music/)
  assert.equal(w.calls.length,2)
})

test('a failed task cannot add proposals and an isolated role never receives the proposal tool',async t=>{
  const w=workspace(t,{run:async r=>{
    if(r.proposeKnowledge)await r.proposeKnowledge(lesson)
    throw Error('中止')
  }})
  await w.open(w.a)
  const failed=await w.run({learn:true})
  assert.equal(failed.status,'failed')
  assert.equal((await list(w)).items.length,0)
  await assert.rejects(w.send('context.propose',options(w,failed)))
  const {profiles}=await w.send('agents',{path:w.a,scope:'project'})
  await w.send('agent.save',{path:w.a,scope:'project',role:'art',revision:0,config:{...profiles.art,access:'isolated'}})
  await w.run({learn:true})
  assert.equal(w.calls.at(-1).proposeKnowledge,undefined)
})
