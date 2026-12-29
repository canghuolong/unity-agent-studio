import test from 'node:test'
import assert from 'node:assert/strict'
import * as goals from '../lib/goals.mjs'
import {proposedPlan,planSchema} from '../lib/dispatch.mjs'

const prompt='读取当前项目中的所有文档，根据情况看看如何写入项目资料中去\n规划时保留负责实际修改的成员，明确文件目标、验收条件、必测范围与回退方式。'
const tasks=[
  {role:'design',kind:'report',task:'负责全量文档盘点与知识条目编排',criterion:'资料有清单',dependsOn:[]},
  {role:'code',kind:'implementation',task:'将缺失主题实际写入工作台「项目资料／知识库」。保存写入前的条目清单。已有覆盖、存在冲突或证据不足的内容不写入。禁止修改、覆盖或删除已有条目。',
    criterion:'新增知识入库并取得条目 ID',dependsOn:['design']},
  {role:'test',kind:'verification',task:'只读核对',criterion:'逐条对账',dependsOn:['code']}
]
const agents={design:{access:'full'},code:{access:'full'},test:{access:'full'}}
const target={role:'code',action:'modify',path:'Assets/Gate.cs'}
const output={role:'code',type:'knowledge',scope:'缺失的架构条目',minimum:1}
const preserve=path=>({role:'design',action:'preserve',path})
const legacy={kind:'implementation',original:prompt,criteria:['全量对照'],tests:[],
  targets:[preserve('repo:AGENTS.md'),preserve('repo:design/gdd/systems-index.md'),preserve('Packages/com.jx.core/README.md')]}
const rows=tasks.map(row=>({...row,access:'read'}))
const goal={...legacy,outputs:[output]}
const validate=(contract,team=rows)=>goals.validateGoal(contract,team)

test('dispatch grants no inherited full access to advice or review, and never promotes an explicit read or template',()=>{
  const contract={...legacy,original:'修改门禁脚本',targets:[target]}
  const init=(row,safe=false)=>goals.assignment(row,agents,contract,safe).access
  assert.deepEqual(tasks.map(r=>init(r)),['read','full','read'])
  assert.equal(init({...tasks[0],access:'full'}),'read')
  assert.equal(init({...tasks[1],access:'read'}),'read')
  assert.equal(init(tasks[1],true),'read')
  assert.equal(init({...tasks[1],kind:'verification'}),'read')
  assert.equal(init({...tasks[1],role:'design'}),'read')
  assert.equal(goals.assignment(tasks[0],{design:{access:'isolated'}},contract).access,'isolated')
  assert.equal(goals.assignment(tasks[1],{code:{access:'read'}},contract).access,'read')
  assert.equal(goals.assignment({...tasks[1],access:'full'},{code:{access:'read'}},contract).access,'read')
  assert.equal(goals.assignment({...tasks[1],access:'full'},{code:{access:'isolated'}},contract).access,'isolated')
  assert.equal(goals.assignment(tasks[1],agents,{...contract,original:'只出方案，不修改文件'}).access,'read')
  assert.equal(goals.assignment({...tasks[1],access:'full'},agents,goal).access,'read')
})

test('the legacy workbench-only plan can be reviewed without granting file writes or inventing tests',()=>{
  const proposed=goals.suggestOutputs(legacy,tasks)
  assert.equal(proposed.outputs[0].role,'code')
  assert.equal(proposed.outputs[0].type,'knowledge')
  assert.deepEqual(proposed.targets,legacy.targets)
  assert.equal(legacy.outputs,undefined)
  const ready=tasks.map(r=>goals.assignment(r,agents,proposed))
  assert.deepEqual(ready.map(r=>r.access),['read','read','read'])
  assert.doesNotThrow(()=>validate(proposed,ready))
  assert.deepEqual(goals.suggestOutputs({...legacy,outputs:[]},tasks).outputs,[])
  assert.equal(goals.suggestOutputs({...legacy,original:'修复游戏入口'},tasks).outputs,undefined)
})

test('planning retains typed non-file goals, and rejects removal or weakening of an original commitment',()=>{
  const proposal=proposedPlan(JSON.stringify({summary:'入库',tasks,goal}))
  assert.ok(planSchema.properties.goal.properties.outputs)
  assert.deepEqual(proposal.goal.outputs,[output])
  const draft=goals.draftGoal({prompt,goal:proposal.goal,rows:tasks})
  assert.deepEqual(draft.outputs,[output])
  assert.doesNotThrow(()=>validate(draft))
  for(const outputs of [[],[{...output,type:'candidate'}],[{...output,scope:'其他主题'}]])
    assert.throws(()=>goals.validateOriginal({...draft,outputs},draft),/非文件|知识/)
  assert.throws(()=>goals.validateOriginal(draft,{...draft,outputs:[{...output,minimum:2}]}),/非文件|知识/)
})

test('workbench-only operations require a known target, scope, actor, read access and a real acceptance check',()=>{
  assert.doesNotThrow(()=>validate(goal))
  for(const item of [{type:'arbitrary'},{role:'review'},{role:'design'},{scope:' '},{minimum:0},{minimum:1.5},{minimum:'1'},{minimum:4},{path:'Assets/x.cs'}]){
    assert.throws(()=>validate({...goal,outputs:[{...output,...item}]}),/目标|实施|知识|范围|权限|角色/)
  }
  for(const access of ['full','write','isolated'])
    assert.throws(()=>validate(goal,rows.map(r=>r.role==='code'?{...r,access}:r)),/程序.*只读/)
  for(const change of [{task:'只给出建议，不要写入知识库'},{criterion:'仅输出方案'},{kind:'report'}])
    assert.throws(()=>validate(goal,rows.map(r=>r.role==='code'?{...r,...change}:r)))
  for(const path of ['repo:../secret.md','repo:private/token.md','repo:design/gdd/file.cs','repo:design/.git/config.md'])
    assert.throws(()=>validate({...goal,targets:[preserve(path)]}),/路径|目录/)
  assert.throws(()=>goals.checkTargetPath('repo:AGENTS.md'),/路径/)
  assert.throws(()=>goals.draftGoal({prompt,goal:{...goal,outputs:'anything'}}))
})

test('typed workbench results cannot stand in for file work, an explicit test, a read-only request or a required publication',()=>{
  for(const original of ['修复战斗入口','删除茶肆模块','新增 Assets/Tea.cs 并写入项目知识库','修复战斗并将结果写入知识库',
    '只出知识库方案，不要写入','将文档写入项目知识库，必须运行 PlayMode'])
    assert.throws(()=>validate({...goal,original}),undefined,original)
  assert.throws(()=>validate({...goal,outputs:[{...output,type:'candidate'}]}),/入库|知识库/)
  const mixed={...goal,original:'修复游戏入口并写入项目知识库',targets:[{...target,role:'design'}]}
  const team=[{...rows[0],access:'full',kind:'implementation',task:'修复游戏入口',criterion:'可进入'},...rows.slice(1)]
  assert.throws(()=>validate(mixed,team),/必测/)
  assert.doesNotThrow(()=>validate({...mixed,tests:[{mode:'editmode',filter:'Gate'}]},team))
})

test('file-only prohibitions do not block authorized knowledge work, while analysis and verification stay read-only',()=>{
  for(const original of ['整理文档并录入知识库，不修改项目文件','将架构说明写入项目资料，不修改 Unity 文件','仅提交知识候选，不写入项目文件']){
    const candidate=original.includes('候选')
    assert.equal(goals.inferKind(original),'implementation',original)
    const contract={...goal,original,outputs:[{...output,type:candidate?'candidate':'knowledge'}]}
    assert.doesNotThrow(()=>validate(contract,rows.map(r=>r.role==='code'?{...r,task:original}:r)))
  }
  for(const original of ['只分析如何写入知识库','请列出知识库入库建议','只读检查知识库','不写入项目资料，只整理清单','如何将文档写入知识库？'])
    assert.notEqual(goals.inferKind(original),'implementation',original)
})

test('knowledge intent respects explicit denials, verification and a candidate-only publication boundary',()=>{
  for(const text of ['不要写入项目知识库','核对知识库新增条目','检查文档是否已写入项目资料','验证入库后的知识条目','只读审查知识入库结果']){
    assert.notEqual(goals.inferKind(text),'implementation',text)
    assert.equal(goals.knowledgeIntent(text),undefined,text)
  }
  for(const text of ['只提交知识候选，不要写入知识库','把架构说明提为知识候选，未经批准不得入库']){
    assert.equal(goals.knowledgeIntent(text),'candidate',text)
    const candidate={...goal,original:text,outputs:[{...output,type:'candidate'}]}
    assert.doesNotThrow(()=>validate(candidate,rows.map(r=>r.role==='code'?{...r,task:text,criterion:'已提交候选'}:r)))
  }
  assert.throws(()=>validate({...goal,original:'整理文档，禁止写入项目资料'}))
  assert.throws(()=>validate({...goal,original:'新增战斗逻辑并把说明写入知识库'}))
  assert.throws(()=>validate({...goal,original:'实现自动存档并写入项目知识库'}))
  assert.equal(goals.inferKind('新增存档组件，不要写入知识库'),'implementation')
  assert.equal(goals.inferKind('修复存档功能，不要写入项目资料'),'implementation')
  assert.doesNotThrow(()=>validate({...goal,targets:[preserve('repo:guides/Design/Intro.md')]}))
})

test('a file write grant is never inferred from a generic workbench commitment or a profile allowing ordinary writes',()=>{
  const source={...legacy,original:'新增游戏文件',targets:[target]}
  assert.equal(goals.assignment(tasks[1],{code:{access:'write'}},source).access,'read')
  assert.equal(goals.assignment({...tasks[1],access:'write'},{code:{access:'write'}},source).access,'write')
  assert.equal(goals.assignment({...tasks[1],access:'full'},agents,{...source,targets:[]}).access,'read')
  assert.throws(()=>validate({...goal,outputs:[output,output]}))
  assert.throws(()=>validate({...goal,targets:[target]}))
})

test('agents can describe the read-only sandbox and human approval without canceling the knowledge task',()=>{
  const request='只读项目，按架构文档提交知识候选，待用户批准后入库，禁止直接写入知识库。'
  assert.equal(goals.knowledgeIntent(request),'knowledge')
  const team=rows.map(r=>r.role==='code'?{...r,task:request,criterion:'用户批准后入库，原记录不变'}:r)
  assert.doesNotThrow(()=>validate({...goal,original:request},team))
  assert.throws(()=>validate({...goal,original:request,targets:[{...target,role:'design'}]},
    team.map(r=>r.role==='design'?{...r,access:'full',kind:'implementation',task:'改代码',criterion:'可用'}:r)))
  assert.throws(()=>validate(goal,team.map(r=>r.role==='code'?{...r,task:'只读项目，不得提交知识候选，也不要入库'}:r)))
  assert.equal(goals.knowledgeIntent('只读项目，整理后提交知识候选，不入库'),'candidate')
  assert.equal(goals.knowledgeIntent('只读项目，整理知识库入库方案'),undefined)
})
