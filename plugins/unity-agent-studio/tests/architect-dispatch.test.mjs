import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {
  architectureDependenciesIssue,architectureWriters,canAddWorker,checkedTasks,
  nameOf,planSchema,proposedPlan,reviewSchema,schemaFor,withArchitect
} from '../lib/dispatch.mjs'
import {assignment,draftGoal,inferKind,validateGoal} from '../lib/goals.mjs'
import {createWorkflows} from '../lib/workflows.mjs'

const custom='custom_0123456789abcdef_架构师'
const step=(role,dependsOn=[])=>({role,task:'完成 '+role,criterion:'核对 '+role,dependsOn})
const ordinary=['design','code','art','audio','test','review'].map(role=>step(role))
const architect={...step('architect'),kind:'report'}
const goal={kind:'implementation',original:'修改共享发奖接口',criteria:[],
  targets:[{role:'code',action:'modify',path:'Assets/Rewards.cs'}],tests:[{mode:'editmode',filter:'Rewards'}]}

test('the seventh seat is reserved for the built-in architect in either insertion order',()=>{
  const available=[...ordinary.map(row=>row.role),'architect',custom]
  for(const items of [[...ordinary,architect],[architect,...ordinary]]){
    const rows=[]
    for(const row of items){
      assert.ok(canAddWorker(rows,row.role))
      rows.push(row)
      assert.equal(canAddWorker(rows,row.role),false)
    }
    assert.deepEqual(checkedTasks(rows,undefined,available),rows)
    assert.equal(canAddWorker(rows,custom),false)
  }
  assert.equal(canAddWorker(ordinary,custom),false)
  assert.equal(canAddWorker([],'lead'),false)
  assert.equal(canAddWorker([],'unknown'),false)
  assert.ok(canAddWorker([architect],custom))
  assert.equal(nameOf(custom),'架构师（项目自定义）')
  assert.equal(nameOf('architect'),'架构师')
  assert.throws(()=>checkedTasks([...ordinary,step(custom)],undefined,available),/6 名普通成员/)
  assert.throws(()=>checkedTasks([...ordinary,architect,architect],undefined,available))
  assert.throws(()=>checkedTasks([architect,architect]),/一项/)
})

test('planner and summary know the architect, but ownership and permissions exclude it',()=>{
  const schema=schemaFor(planSchema,[custom])
  const task=schema.properties.tasks.items.properties
  assert.ok(task.role.enum.includes('architect')&&task.dependsOn.items.enum.includes('architect'))
  assert.ok(task.role.enum.includes(custom))
  assert.ok(schemaFor(reviewSchema,[custom]).properties.reviews.items.properties.role.enum.includes('architect'))
  for(const key of ['targets','outputs']){
    const owners=schema.properties.goal.properties[key].items.properties.role.enum
    assert.ok(owners.includes(custom))
    assert.ok(!owners.includes('architect'))
    assert.ok(!planSchema.properties.goal.properties[key].items.properties.role.enum.includes(custom))
  }
  const proposed=row=>proposedPlan(JSON.stringify({summary:'只读咨询',tasks:[row]})).tasks
  assert.deepEqual(proposed(architect),[architect])
  assert.deepEqual(proposed({...architect,access:'read'}),[])
  const agents={architect:{access:'full'}}
  for(const kind of ['implementation','verification']){
    assert.deepEqual(proposed({...architect,kind}),[])
    assert.throws(()=>checkedTasks([{...architect,kind,access:'read'}],agents),/只读/)
  }
  for(const access of ['isolated','write','full']){
    assert.throws(()=>checkedTasks([{...architect,access}],agents),/只读/)
  }
  const report={...architect,access:'read'}
  assert.deepEqual(assignment({...architect,access:'full',kind:'implementation'},agents,goal),report)
  assert.doesNotThrow(()=>validateGoal(draftGoal({prompt:'请分析模块边界'}),[report]))
  assert.throws(()=>validateGoal(goal,[{...report,access:'full'}]),/架构师/)
  assert.throws(()=>validateGoal({...goal,targets:[{...goal.targets[0],role:'architect'}]},[report]),/架构师/)
  assert.throws(()=>validateGoal({...goal,outputs:[{role:'architect',type:'candidate',scope:'架构',minimum:1}]},[report]),/架构师/)
})

test('an architecture draft preserves previous grants, independent work and direct handoffs',()=>{
  const source=[
    {...step('design'),kind:'report',access:'read'},
    {...step('code',['design']),kind:'implementation',access:'write',feedback:'检查存档'},
    {...step('audio'),kind:'implementation',access:'write',renderAudio:true},
    {...step('art'),kind:'implementation',access:'full'},
    {...step('review',['code']),kind:'verification',access:'read'},
    {...step('test',['code']),access:'read',id:'original',action:'keep'}
  ]
  const original=structuredClone(source)
  const rows=withArchitect(source,'修改公共接口',goal)
  assert.deepEqual(source,original)
  assert.equal(rows.length,7)
  assert.equal(rows[6].role,'architect')
  assert.equal(rows[6].access,'read')
  assert.equal(rows[6].kind,'report')
  assert.match(rows[6].task,/修改公共接口/)
  for(const i of [0,2,3,5])assert.deepEqual(rows[i],original[i])
  assert.deepEqual(rows[1],{...original[1],dependsOn:['design','architect']})
  assert.deepEqual(rows[4],{...original[4],dependsOn:['code','architect']})
  assert.deepEqual(withArchitect(rows,'新说明',goal),rows)
  assert.equal(architectureDependenciesIssue(rows,goal),'')
  assert.match(architectureDependenciesIssue(source,goal),/架构师/)
  assert.match(architectureDependenciesIssue([...source,rows[6]],goal),/程序.*架构师/)
  assert.match(architectureDependenciesIssue(rows.map(r=>r.role==='review'?source[4]:r),goal),/审查.*架构师/)
})

test('shared data owners require a direct handoff regardless of role while independent artwork can proceed',()=>{
  for(const role of ['art','audio','design',custom]){
    const owner={...step(role),kind:'implementation',access:'full',task:'升级存档格式并修改共享物品数据结构'}
    const asset={role,action:'modify',path:'Assets/SharedItem.asset'}
    assert.deepEqual(architectureWriters([owner],{...goal,targets:[asset]}),[role])
    const rows=[{...step('code'),kind:'implementation'},owner]
    assert.deepEqual(architectureWriters(rows,{...goal,targets:[...goal.targets,asset]}),['code',role])
    assert.deepEqual(architectureWriters(rows,{...goal,targets:[...goal.targets,{...asset,path:'Assets/Reward.png'}]}),['code'])
  }
})

test('custom implementers are gated, retained and knowledge-only work do not consume a gate',()=>{
  const writer={...step(custom),kind:'implementation',access:'full'}
  const kept={...step('code'),action:'keep',kind:'implementation',access:'write'}
  const rows=withArchitect([kept,writer])
  assert.deepEqual(rows[0],kept)
  assert.deepEqual(rows[1].dependsOn,['architect'])
  assert.deepEqual(architectureWriters(rows),[custom])
  assert.throws(()=>withArchitect([kept,writer],'',{outputs:[{role:custom}]}),/实施成员/)
  assert.throws(()=>withArchitect([step('design')]),/实施成员/)
  assert.throws(()=>withArchitect([writer,{...architect,dependsOn:[custom]}]),/循环/)
  assert.throws(()=>withArchitect([writer,{...architect,access:'full'}]),/只读/)
  assert.throws(()=>withArchitect([writer,{...architect,kind:'implementation'}]),/只读/)
})

test('architect templates cannot retain a grant or assessment and remain editable before targets are chosen',t=>{
  const template=withArchitect(ordinary,'修改公共接口')
  assert.ok(!template.some(r=>'access' in r))
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const workflow=createWorkflows(db)
  const path='project'
  const tasks=template.map(r=>({...r,access:'full',approved:true,assessment:'old'}))
  const record=workflow('workflow.save',{path,name:'架构与实施',tasks},{})
  const {dispatch}=workflow('workflow.apply',{...record,path,prompt:'改造共享接口'},{})
  assert.equal(dispatch.tasks.length,7)
  assert.ok(dispatch.tasks.every(r=>!('access' in r||'approved' in r||'assessment' in r)))
  assert.equal(dispatch.tasks.find(r=>r.role==='architect').kind,'report')
  assert.equal(architectureDependenciesIssue(dispatch.tasks),'')
  const draft={...goal,targets:[]}
  const code=assignment(step('code'),{code:{access:'write'}},draft,true)
  const next=withArchitect([code],'',draft)
  assert.deepEqual(next[0],{...code,dependsOn:['architect']})
  assert.throws(()=>validateGoal(draft,next),/实施/)
})

test('architecture changes are implementation requests, consultations stay read only',()=>{
  for(const prompt of ['修改共享发奖接口','调整公共 API','变更共享数据归属','替换底层框架','迁移旧存档','从零搭建新项目',
    '让背包、装备和仓库共用物品数据','统一背包和仓库的物品编号','重新划分模块边界','改变模块之间的依赖方向',
    'Change the public API','Move data ownership to inventory','Migrate legacy saves','Create a new Unity project']){
    assert.equal(inferKind(prompt),'implementation',prompt)
  }
  for(const prompt of ['只分析如何修改共享接口','禁止调整公共 API','请评估迁移旧存档','不要变更共享数据归属','检查存档兼容性',
    '不要让背包和仓库共用物品数据','How should we change the API?','Do not modify shared interfaces']){
    assert.notEqual(inferKind(prompt),'implementation',prompt)
  }
})
