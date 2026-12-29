import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createVersions} from '../lib/rework.mjs'
import {createDrafts} from '../lib/drafts.mjs'
import {reworkInputs} from '../lib/dispatch.mjs'

function setup(t,{paused=true,architect=false}={}){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('CREATE TABLE tasks(id TEXT,project TEXT,created INTEGER,body TEXT)')
  const records=new Map()
  const profiles={lead:{revision:0,access:'read'},architect:{revision:0,access:'read'}}
  const lookup=id=>structuredClone(records.get(id))
  const root={id:'first',path:'project',role:'lead',prompt:'调整背包排序',status:paused?'stopped':'done',
    goal:{kind:'implementation',original:'调整背包排序',targets:[{role:'code',action:'modify',path:'Assets/Bag.cs'}]},
    dispatch:{phase:paused?'stopped':'complete',approvedAt:1,version:2,tasks:[]}}
  if(paused){
    root.architectureRisk={role:'code',reason:'物品编号必须共用',evidence:'读取旧存档',affected:['Assets/Bag.cs']}
    root.architectureReview={summary:'需要检查旧存档迁移'}
  }
  function add(role,kind,dependsOn){
    const id=role+'-1',access=role==='code'?'write':'read'
    const affected=paused&&role!=='art',status=affected?'stopped':'done'
    profiles[role]={access,revision:0}
    const row={id,role,kind,access,dependsOn,task:'任务 '+role,criterion:'验收 '+role,status}
    if(affected)row.architecturePaused=true
    root.dispatch.tasks.push(row)
    const child={id,parent:'first',dispatched:true,role,status,prompt:row.task,result:'第一个版本'}
    if(role==='architect'){
      child.architecture={decision:paused?'blocked':'pass',taskId:id,scope:'approved-scope'}
      row.architecture={...child.architecture}
    }
    records.set(id,child)
  }
  if(architect)add('architect','report',[])
  add('code','implementation',architect?['architect']:[])
  add('test','verification',['code'])
  add('review','verification',['test','code'])
  add('art','report',[])
  records.set(root.id,root)
  db.prepare('INSERT INTO tasks VALUES(?,?,?,?)').run(root.id,root.path,1,JSON.stringify(root))
  const editions=createVersions(db,lookup)
  const rows=root.dispatch.tasks.map(({role,id,access})=>({
    role,sourceId:id,access,action:role==='art'?'keep':role==='test'?'retest':'revise',feedback:'核查物品归属 '+role
  }))
  const request={id:root.id,path:root.path,version:2,approved:true,tasks:reworkInputs(rows),architectureReview:true}
  const prepare=(fields={},options)=>editions.prepare({...request,...fields},profiles,options)
  const drafts=createDrafts(db,{detail:lookup,editions,acceptance:{checklist:()=>({version:0})},
    settings:()=>({agents:profiles}),changedDesk:()=>{}})
  return {root,records,profiles,rows,request,prepare,drafts}
}

test('architecture recovery preserves independent IDs and introduces only a fresh read-only assessment',t=>{
  const {root,prepare}=setup(t),before=structuredClone(root)
  const change=prepare()
  const entry=role=>change.rows.find(r=>r.role===role)
  assert.equal(change.edition,2)
  assert.deepEqual([...change.retained.keys()],['art'])
  assert.equal(entry('art').id,'art-1')
  assert.equal(entry('art').sourceParent,'first')
  assert.deepEqual(entry('art').dependsOn,[])
  assert.equal(entry('architect').access,'read')
  assert.equal(entry('architect').kind,'report')
  assert.equal(entry('architect').id,undefined)
  assert.equal(change.workers.has('architect'),false)
  assert.deepEqual(entry('code').dependsOn,['architect'])
  assert.deepEqual(entry('test').dependsOn,['code'])
  assert.deepEqual(entry('review').dependsOn,['test','code','architect'])
  assert.match(change.architectureContext,/旧存档迁移/)
  assert.match(change.architectureContext,/Assets\/Bag.cs/)
  assert.match(change.architectureContext,/核查物品归属 code/)
  assert.deepEqual(root,before)
})

test('paused work cannot skip approval, keep an affected result or rerun independent deliveries',t=>{
  const {request,prepare,profiles,root,records}=setup(t)
  const swap=(role,value)=>request.tasks.map(r=>r.role===role?{role,...value}:r)
  for(const architectureReview of [false,undefined,'true'])assert.throws(()=>prepare({architectureReview}))
  assert.throws(()=>prepare({version:1}),/版本/)
  assert.throws(()=>prepare({approved:false}),/审核/)
  assert.throws(()=>prepare({tasks:swap('art',{access:'read',action:'revise',feedback:'重做美术'})}),/独立交付/)
  assert.throws(()=>prepare({tasks:[...request.tasks,{role:'architect',access:'full',action:'revise'}]}),/逐项/)
  root.dispatch.tasks.find(r=>r.role==='test').status='done'
  records.get('test-1').status='done'
  assert.throws(()=>prepare({tasks:swap('test',{action:'keep'})}),/受影响/)
  profiles.architect.access='full'
  assert.throws(()=>prepare(),/只读/)
})

test('a blocked architect reruns before the writer without duplicating the role or replaying access',t=>{
  const {request,prepare}=setup(t,{architect:true})
  const replace=fields=>request.tasks.map(r=>r.role==='architect'?{role:r.role,...fields}:r)
  assert.throws(()=>prepare({tasks:replace({action:'keep'})}),/重新执行/)
  assert.throws(()=>prepare({tasks:replace({action:'revise',access:'write',feedback:'实施'})}),/只读/)
  assert.throws(()=>prepare({tasks:replace({action:'retest',access:'read',feedback:'完成后复验'})}),/只读/)
  const change=prepare()
  assert.equal(change.rows.filter(r=>r.role==='architect').length,1)
  assert.equal(change.workers.get('architect').previous.child.id,'architect-1')
  assert.deepEqual(change.rows.find(r=>r.role==='code').dependsOn,['architect'])
})

test('ordinary rework can add an architect, but only a bounded repair may reuse an approved plan for a writer',t=>{
  const basic=setup(t,{paused:false})
  const request=basic.request.tasks.map(r=>r.role==='code'?r:{role:r.role,action:'keep'})
  assert.equal(basic.prepare({tasks:request,architectureReview:false}).rows.some(r=>r.role==='architect'),false)
  assert.equal(basic.prepare({tasks:request}).rows.at(-1).role,'architect')
  const w=setup(t,{paused:false,architect:true})
  const fields={tasks:w.request.tasks.map(r=>r.role==='code'?r:{role:r.role,action:'keep'}),architectureReview:false}
  assert.throws(()=>w.prepare(fields),/重新评估/)
  assert.equal(w.prepare(fields,{repair:true}).retained.get('architect').id,'architect-1')
  w.records.get('architect-1').architecture.scope='other-scope'
  assert.throws(()=>w.prepare(fields,{repair:true}),/重新评估/)
  w.records.get('architect-1').architecture.scope='approved-scope'
  w.records.get('architect-1').architecture.decision='insufficient'
  assert.throws(()=>w.prepare(fields,{repair:true}),/重新评估/)
})

test('the reviewed draft binds the added architect and notices changed role settings',t=>{
  const {root,drafts,request,rows,profiles}=setup(t)
  const query={kind:'rework',id:root.id,path:root.path}
  const first=drafts.dispatch('draft.get',query)
  const value={mode:'advanced',rows,useMemory:false,architectureReview:true}
  const save=v=>drafts.dispatch('draft.save',{...query,revision:first.revision,basis:first.basis,value:v})
  assert.throws(()=>save({...value,architectureReview:'yes'}),/格式/)
  const saved=save(value)
  const approval={...request,useMemory:false,draftRevision:saved.revision}
  assert.equal(drafts.dispatch('draft.get',query).value.architectureReview,true)
  assert.throws(()=>drafts.check(root,'rework',{...approval,architectureReview:false}),/不一致/)
  assert.doesNotThrow(()=>drafts.check(root,'rework',approval))
  profiles.architect.revision++
  assert.equal(drafts.dispatch('draft.get',query).stale,true)
  assert.throws(()=>drafts.check(root,'rework',approval),/重新核对/)
  const cleared=drafts.dispatch('draft.discard',{...query,revision:saved.revision})
  assert.equal(drafts.dispatch('draft.get',query).basis,cleared.basis)
})
