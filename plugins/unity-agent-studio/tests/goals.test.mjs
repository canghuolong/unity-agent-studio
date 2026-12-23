import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkedTasks,proposedPlan,planSchema,summarizeDispatch} from '../lib/dispatch.mjs'
import {gameWorkflows} from '../lib/game-workflows.mjs'

const prompt='先梳理再实施，删除 2048 玩法，保留茶肆和共享功能'
const code={role:'code',task:'删除 2048 模块及入口，保留共享功能',criterion:'模块、注册和配套资源均已移除',
  kind:'implementation',dependsOn:[]}
const review={role:'review',task:'只读审查移除清单',criterion:'指出未清理的入口',kind:'verification',dependsOn:['code']}
const rows=[{...code,access:'full'},{...review,access:'read'}]
const target={role:'code',action:'delete',path:'Assets/Game/Modules/Puzzle2048'}
const goal={kind:'implementation',targets:[target,
  {role:'code',action:'modify',path:'Assets/Entry.cs',absent:'Puzzle2048'},
  {role:'code',action:'preserve',path:'Assets/Common.cs'}],tests:[{mode:'playmode',filter:'TeaHouse'}]}

test('planner keeps structured scope and responsibilities but cannot grant permissions',()=>{
  const proposal={summary:'清理模块并保留共享代码',tasks:[code,review],goal}
  const plan=proposedPlan(JSON.stringify(proposal))
  assert.deepEqual(plan.tasks,[code,review])
  assert.deepEqual(plan.goal,goal)
  assert.ok(planSchema.properties.goal)
  assert.deepEqual(proposedPlan(JSON.stringify({...proposal,tasks:rows})).tasks,[])
  assert.throws(()=>checkedTasks([{...code,kind:'full'}]))
  assert.deepEqual(checkedTasks(rows,{code:{access:'full'},review:{access:'read'}}),rows)
})

test('lead cannot recommend approval when a blocked worker only submitted a report',()=>{
  const item={...rows[0],status:'done',outcome:'未实施 · 目标文件变更 0 个',blocked:true}
  const root={goal,dispatch:{tasks:[item]}}
  const text=summarizeDispatch(root,JSON.stringify({summary:'建议通过',reviews:[{role:'code',decision:'pass',evidence:'交付方案'}]}))
  assert.equal(item.decision,'insufficient')
  assert.match(text,/未实施 · 目标文件变更 0 个/)
  assert.match(root.dispatch.conclusion,/未实施/)
})

test('original development request survives advisory planning and requires a named writer, scope and test method',async()=>{
  const {draftGoal,validateGoal}=await import('../lib/goals.mjs')
  const criteria=['共享资源不变']
  const draft=draftGoal({prompt,criteria,goal:{kind:'report',original:'只需建议',criteria:['茶肆可玩']}})
  assert.equal(draft.original,prompt)
  assert.equal(draft.kind,'implementation')
  assert.deepEqual(draft.criteria,[...criteria,'茶肆可玩'])
  const scoped=draftGoal({prompt,criteria,goal,rows})
  assert.doesNotThrow(()=>validateGoal(scoped,rows))
  const withCode=change=>[{...rows[0],...change},rows[1]]
  for(const change of [{access:'read'},{kind:'report'},{task:'仅提出建议，不写入文件，不操作编辑器或修改项目设置'},
    {criterion:'仅检查逐文件方案的覆盖范围'},{task:'先分析引用，再实施。禁止写入'}]){
    assert.throws(()=>validateGoal(scoped,withCode(change)),/程序/)
  }
  assert.throws(()=>validateGoal({...scoped,kind:'report'},withCode({kind:'report'})),/实施/)
  assert.throws(()=>validateGoal({...scoped,tests:[]},rows),/必测|验证/)
  assert.throws(()=>validateGoal({...scoped,targets:[]},rows),/目标|范围/)
  assert.throws(()=>validateGoal({...scoped,targets:[{...target,action:'modify'}]},rows),/删除/)
  assert.throws(()=>validateGoal({...scoped,targets:[{...target,role:'art'}]},rows),/美术|角色/)
  assert.throws(()=>validateGoal(scoped,[rows[0],{...rows[1],access:'full'}]),/审查.*只读/)
})

test('analysis-only, phased implementation and verification remain distinct in manual and template plans',async()=>{
  const {inferKind,draftGoal,validateGoal}=await import('../lib/goals.mjs')
  for(const request of ['当前项目需要重新整理下，2048 玩法可以删除，一点不留','先梳理再实施','先出删除方案，然后落地修改',
    '先梳理依赖，再把 2048 删掉，一点不留','先梳理并清理2048模块','先分析引用，再把 2048 游戏删除',
    '实现茶肆入口并写入工程','Remove the obsolete gameplay from Unity','修复战斗崩溃',
    '删除 2048 模块，不要修改 Assets/Shared.cs','先梳理需求后立即实施']){
    assert.equal(inferKind(request),'implementation',request)
  }
  for(const request of ['只出删除方案，不修改文件','只做分析，列出删除模块的影响','设计一套拾取反馈','不要删除共享代码，仅给建议']){
    assert.equal(inferKind(request),'report',request)
  }
  const request='只出删除方案，不修改文件'
  const report=draftGoal({prompt:request,goal})
  assert.equal(report.kind,'report')
  assert.doesNotThrow(()=>validateGoal(report,[{...code,task:request,kind:'report',access:'read'}]))
  assert.throws(()=>validateGoal(report,rows),/方案|只读|实施/)
  assert.equal(inferKind('验证 2048 已被删除，检查茶肆入口'),'verification')
  assert.equal(inferKind('只读审查 2048 移除方案'),'verification')
  for(const id of ['regression','combat','skill','prototype','performance','tuning','motion','pickup']){
    const recipe=gameWorkflows.find(x=>x.id===id)
    const program=recipe.tasks.find(row=>row.role==='code')
    const task=program.task.replace('{{目标}}','修复重复触发')
    const assigned=[{...program,task,access:'full',kind:'implementation'}]
    assert.doesNotThrow(()=>validateGoal(draftGoal({prompt:'修复重复触发',goal}),assigned))
  }
})

test('scope, ordinary writes and test filters reject unsafe, contradictory and unsupported requests',async()=>{
  const {draftGoal,validateGoal}=await import('../lib/goals.mjs')
  const base=draftGoal({prompt:'修复入口',goal})
  const check=(path,access='full')=>validateGoal({...base,targets:[{...target,path,action:'modify'}]},[{...rows[0],access}])
  for(const path of ['../outside','Assets/../Editor.cs','C:/Unity/Assets/A.cs','Assets','repo:','repo:.git/config',
    'Assets/.git/info','repo:Tools/../A','Library/generated.cs','Assets/Temp/A.cs','Assets/*.cs','Assets/CON.cs','Assets/a.cs:stream']){
    assert.throws(()=>check(path),undefined,path)
  }
  for(const path of ['Assets/A.prefab','Assets/A.asset','Assets/Levels','Assets/A.png.meta','Packages/manifest.json','ProjectSettings/EditorSettings.asset','repo:Tools/a.cs']){
    assert.throws(()=>check(path,'write'),/程序.*普通写入/,path)
    assert.doesNotThrow(()=>check(path))
  }
  assert.doesNotThrow(()=>check('Assets/Code/Game.cs','write'))
  assert.doesNotThrow(()=>check('Assets/Code/Game.cs.meta','write'))
  assert.doesNotThrow(()=>check('repo:Tools/build.js'))
  for(const test of [{mode:'capture',filter:''},{mode:'playmode',filter:'--help'},{mode:'editmode',filter:'a\nb'}]){
    assert.throws(()=>validateGoal({...base,tests:[test]},rows))
  }
  assert.throws(()=>validateGoal({...base,criteria:['必须跑 PlayMode'],tests:[{mode:'editmode',filter:''}]},rows),/PlayMode/)
  assert.throws(()=>validateGoal({...base,targets:[target,{...target,action:'preserve'}]},rows))
})

test('entire feature removal must specify a full scope, entry cleanup and requested shared content',async()=>{
  const {draftGoal,validateGoal}=await import('../lib/goals.mjs')
  const scoped=draftGoal({prompt:'删除 2048 玩法，一点不留，保留茶肆和共享功能',goal})
  const [module,entry,common]=scoped.targets
  const check=targets=>validateGoal({...scoped,targets},rows)
  assert.throws(()=>check([{...module,path:'Assets/Puzzle/README.md'},entry,common]),/模块|范围/)
  assert.throws(()=>check([{...module,path:module.path+'/One.cs'},entry,common]),/模块|范围/)
  assert.throws(()=>check([module,common]),/入口|注册/)
  assert.throws(()=>check([module,{...entry,absent:''},common]),/入口|注册/)
  assert.throws(()=>check([module,entry]),/保留/)
  assert.throws(()=>check([module,entry,{...common,path:module.path+'/Shared.cs'}]),/冲突/)
  assert.doesNotThrow(()=>check([module,entry,common]))
})

test('advice-only requests cannot inherit full access and structured input is safe for a review form',async()=>{
  const {draftGoal,validateGoal,explicitReadOnly}=await import('../lib/goals.mjs')
  for(const prompt of ['请只做分析','只建议，不写代码','请分析要删除哪些模块','仅出方案，不要修改文件']){
    const report=draftGoal({prompt})
    assert.equal(explicitReadOnly(prompt),true,prompt)
    assert.throws(()=>validateGoal(report,[{role:'code',task:prompt,access:'full',kind:'report'}]),/只读/)
  }
  for(const prompt of ['先梳理再实施','只修改指定文件，不要修改其他文件','先分析再删除 2048']){
    assert.equal(explicitReadOnly(prompt),false,prompt)
  }
  for(const change of [{targets:[{...target,path:123}]},{targets:[{...target,role:{}}]},{tests:[{mode:'playmode',filter:45}]}]){
    assert.throws(()=>draftGoal({prompt,goal:{...goal,...change}}),/目标|必测/)
  }
})
