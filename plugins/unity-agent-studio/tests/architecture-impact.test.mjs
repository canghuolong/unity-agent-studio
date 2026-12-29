import {test} from 'node:test'
import assert from 'node:assert/strict'
import {architectureImpact} from '../lib/architecture-impact.mjs'

function expectImpact(level,input){
  const result=architectureImpact(typeof input==='string'?{prompt:input}:input)
  assert.equal(result.level,level,JSON.stringify(input)+' · '+result.reason)
  assert.ok(result.reason.trim())
}
const target={role:'code',action:'modify',path:'Assets/RewardService.cs'}
const original='新增每日签到，复用已有计时、存档和发奖接口'
const change='修改共享发奖接口的签名，让背包与任务系统共用'
const goal={original,kind:'implementation',targets:[target]}

test('using existing contracts, even for a new system, does not require a design pass',()=>{
  for(const prompt of [original,'新增每日签到系统，沿用已有框架与发奖接口',
    '实现完整的签到系统，调用现有计时、存档和发奖接口','增加签到功能，复用现有公共 API',
    '为背包增加排序按钮','修改技能冷却时间为 1.5 秒','修复战斗系统中按钮重复点击',
    '修复存档逻辑','调整共享接口调用方的显示顺序','修改发奖接口的调用方式','新增每日签到系统，现有公共接口不动',
    '修复公共接口调用处的空引用','调整底层框架中的按钮颜色，接口保持不变','实现调用公共接口完成每日签到',
    '调用公共发奖接口实现签到系统','新增每日签到系统，仅通过现有接口发奖','修改私有接口的名称',
    '修改共享接口文档','更新文档里的公共接口说明',
    'Add a check-in system using existing rewards and storage APIs','Fix the tooltip in the inventory panel'])
    expectImpact('local',prompt)
})

test('a change to a shared contract, persistence or project foundation requires architecture',()=>{
  for(const prompt of [change,'修改共享发奖接口并接入技能系统','调整公共 API','更新现有公共接口',
    '变更共享数据归属','重新划分模块边界','改变模块之间的依赖方向','让背包、装备和仓库共用物品数据',
    '统一背包和仓库的物品编号','旧存档迁移','迁移旧存档','调整序列化字段结构',
    '升级存档格式以兼容旧存档','调整存档兼容规则','重构战斗框架','替换底层框架','新增公共奖励框架',
    '从零搭建新的 Unity 项目','创建一个新的 Unity 游戏工程','从头搭建游戏架构',
    'Change a public API signature','Modify the shared reward interface',
    'Move data ownership to the inventory service','Migrate legacy saves','Refactor the combat framework',
    'Create a new Unity project from scratch','Implement a new save file format'])
    expectImpact('required',prompt)
})

test('a reuse or compatibility constraint only applies to its object, including phased requests',()=>{
  for(const prompt of ['沿用现有框架新增共享接口','修改共享接口时保持兼容','使用现有框架更新存档版本',
    'Update the shared API to preserve backward compatibility','先检查现有实现，再把共享接口修改为异步',
    '先分析现有实现，再将共享接口改为异步','保持计时器不变，重构战斗框架时保留已有技能',
    '通过修改共享接口实现签到','先检查实现再改共享接口'])
    expectImpact('required',prompt)
  for(const prompt of ['沿用现有框架新增签到按钮','使用现有框架更新签到页','调整按钮文案并保持公共接口兼容',
    'Use the existing public API to implement daily rewards','Update the UI but preserve the public API'])
    expectImpact('local',prompt)
  for(const prompt of ['只检查现有实现，不要把共享接口修改为异步','仅分析沿用现有框架新增共享接口的风险',
    '只读分析，再把共享接口修改为异步','先分析，禁止修改文件，再把共享接口改为异步',
    'Review the shared API for backward compatibility'])expectImpact('none',prompt)
})

test('uncertain changes are evaluated by the lead instead of unconditionally adding an architect',()=>{
  for(const prompt of ['新增背包系统','实现跨模块联动','调整发奖接口','重构整个战斗系统','重做整个战斗系统',
    '新增签到，必要时调整共享发奖接口','修复签到，可能涉及现有契约','重构整个项目','Implement a new inventory system',
    'Fix the cooldown and if needed change the public API'])
    expectImpact('review',prompt)
})

test('constraints and clauses are scoped to their own action, across Chinese and English prompts',()=>{
  for(const prompt of ['只修复签到提示，不要修改共享发奖接口','调整按钮文案并且别重构战斗框架',
    '不要修改公共接口，只修复按钮点击','修改战斗数值，原有框架不变','修复冷却，不迁移旧存档',
    '修复签到按钮，发奖公共接口不得修改','仅调整冷却时间，公共接口不允许变动',
    'Implement daily login, do not modify shared APIs','Do not modify public APIs, adjust the button only',
    'Fix the reward icon without changing the shared contract'])
    expectImpact('local',prompt)
  for(const prompt of ['不改按钮，而是修改公共接口','先沿用现有框架，再迁移旧存档',
    '先分析风险再重构战斗框架','复用计时器并修改公共发奖接口','修改公共 API 并保持向后兼容',
    '在不改存档格式的前提下修改共享发奖接口','基于当前代码重构战斗框架','新增公共接口并沿用旧存档格式',
    'Keep existing timers but change the shared reward API'])
    expectImpact('required',prompt)
})

test('reports, verification, and knowledge-only work never become implementation',()=>{
  for(const prompt of ['','只分析如何重构战斗框架','评估是否需要迁移旧存档','检查共享发奖接口',
    '仅提供修改公共接口的方案，不得修改文件','验证旧存档迁移结果','如何修改公共接口？','只想了解背包与仓库共用物品数据的风险',
    '提供重构战斗架构的方案','给出修改共享接口的建议','只讲解旧存档迁移的风险',
    'Review the proposed change to a public API','How should we migrate old save files?',
    'Analyze only, do not edit the project','将迁移旧存档的说明写入项目知识库'])
    expectImpact('none',prompt)
  expectImpact('none',{prompt:'只评估如何修改公共接口',goal,writable:true})
  expectImpact('none',{goal:{kind:'implementation',original:'提交旧存档迁移知识候选',
    outputs:[{role:'code',type:'candidate'}]},rows:[{role:'code',kind:'implementation',task:'写入知识候选'}]})
  expectImpact('required',{goal:{...goal,original:'迁移旧存档并写入知识库',outputs:[{role:'design',type:'knowledge'}]}})
})

test('the original goal, follow-up, scoped work and rework are all checked without mutating the plan',()=>{
  expectImpact('local',{prompt:original,goal,writable:true})
  expectImpact('required',{prompt:change,goal,writable:true})
  expectImpact('required',{prompt:'按原计划继续',goal:{...goal,original:change}})
  expectImpact('required',{prompt:original,goal,feedback:'改成迁移旧存档'})
  expectImpact('required',{goal:{...goal,criteria:['新增公共奖励框架']}})
  for(const key of ['task','criterion','feedback']){
    const rows=[{role:'code',task:'实现签到',kind:'implementation',action:'revise',[key]:change}]
    const input={goal,rows},before=structuredClone(input)
    expectImpact('required',input)
    assert.deepEqual(input,before)
  }
  expectImpact('required',{prompt:'继续',rows:[{role:'custom_programmer',access:'full',task:change}]})
  expectImpact('local',{goal,rows:[{role:'architect',task:change,kind:'report'},
    {role:'review',task:'复核修改共享接口的风险',kind:'verification'},
    {role:'code',action:'keep',task:change,kind:'implementation'}]})
})

test('a short assignment can inherit the reuse instruction while a change in scope is checked independently',()=>{
  const row={role:'code',kind:'implementation',task:'实现每日签到系统'}
  expectImpact('local',{goal,rows:[row]})
  expectImpact('review',{goal,rows:[{...row,feedback:'再新增一套交易系统'}]})
  expectImpact('review',{goal,rows:[{...row,feedback:'可能涉及共享存档字段'}]})
  expectImpact('required',{goal,rows:[{...row,task:'为签到系统调整公共发奖接口'}]})
})

test('only effective targets provide file evidence, file count alone does not trigger review',()=>{
  const targets=Array.from({length:20},(_,i)=>({...target,path:'Assets/UI/Label'+i+'.cs'}))
  expectImpact('local',{goal:{...goal,targets:[...targets,{...target,action:'preserve',path:'Assets/Shared/IReward.cs'}]}})
  for(const path of ['Assets/Shared/IReward.cs','Assets/Contracts/Rewards.cs','Assets/Persistence/SaveData.cs',
    'Assets/Runtime/Core.asmdef','Packages/manifest.json'])
    expectImpact('review',{goal:{...goal,targets:[{...target,path}]}})
  expectImpact('required',{goal:{...goal,original:change,targets:[{...target,path:'Assets/Shared/IReward.cs'}]}})
})

test('producer guidance is not mistaken for user instructions',()=>{
  const prompt='修复签到按钮\n本次专业方向 · 架构设计\n重构战斗框架，迁移旧存档'
  expectImpact('local',{prompt,goal:{...goal,original:prompt}})
  expectImpact('required',{prompt:change+'\n参考场景 · 技能制作\n沿用已有接口'})
})
