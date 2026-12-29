import test from 'node:test'
import assert from 'node:assert/strict'
import {previewWorkflow,recommend,scenes} from '../app-src/producer.mjs'
import {specialties} from '../app-src/specialties.mjs'
import {gameWorkflows} from '../plugins/unity-agent-studio/lib/game-workflows.mjs'
import {criteriaFor} from '../plugins/unity-agent-studio/lib/acceptance.mjs'

test('workbench knowledge is planned as a reviewed deliverable without adding file writer instructions',()=>{
  for(const mode of ['quick','standard','full']){
    const goal='整理开发文档并将新条目写入项目资料'
    const plan=recommend({goal,mode},true)
    assert.equal(plan.kind,'implementation')
    assert.ok(plan.prompt.startsWith(goal))
    assert.match(plan.prompt,/知识候选/)
    assert.doesNotMatch(plan.prompt,/实际修改项目|负责实际修改的成员|必测范围/)
    assert.match(plan.criteria.join(' '),/知识|候选/)
    assert.doesNotMatch(plan.prompt,/渲染管线/)
    if(mode==='quick')assert.doesNotMatch(plan.prompt,/按需求选择必要角色/)
    const candidate=recommend({goal:'仅提交知识候选，不要写入知识库',mode},true)
    assert.doesNotMatch(candidate.prompt,/审核后入库/)
    assert.match(candidate.criteria.join(' '),/候选/)
    assert.ok(!plan.writable&&!plan.access)
  }
})

test('producer preserves the requested delivery before adding read-only planning or specialist guidance',()=>{
  for(const mode of ['quick','full']){
    for(const [goal,kind] of [
      ['当前项目需要重新整理下，2048 玩法可以删除，一点不留，保留茶肆与共享功能','implementation'],
      ['先梳理再实施删除 2048 玩法','implementation'],
      ['只出删除方案，不修改文件','report']
    ]){
      const plan=recommend({mode,goal},true)
      assert.equal(plan.kind,kind,mode+' · '+goal)
      assert.equal(plan.original,goal)
      assert.ok(plan.prompt.startsWith(goal))
      assert.ok(!plan.writable&&!plan.access)
    }
  }
})

test('automatic choices distinguish a narrow change, a known production workflow and an open project',()=>{
  const auto=goal=>recommend({goal},true)
  const combat=auto('优化近战攻击的打击感')
  assert.equal(combat.route,'workflow')
  assert.equal(combat.workflow.id,'combat')
  assert.equal(combat.calls,combat.workflow.tasks.length+1)
  assert.equal(auto('只分析攻击打击感，不制作音效').route,'design')
  assert.equal(auto('只调整命中停顿，把 50 ms 改到 60 ms').route,'code')
  assert.equal(auto('只制作水晶拾取音效').route,'audio')
  assert.equal(auto('只改按钮颜色').person.id,'ui')
  assert.equal(auto('仅检查技能的内存泄漏').person.id,'performance')
  assert.equal(auto('为技能制作一个命中音效').route,'audio')
  assert.equal(auto('只评审战斗系统，不制作原型').route,'design')
  assert.equal(auto('设计并制作一个可玩的玩法原型').workflow.id,'prototype')
  assert.equal(auto('从零到验收完整实现一个战斗系统').route,'plan')
  assert.equal(auto('实现公会战的整套后台逻辑').route,'plan')
  assert.equal(auto('   ').error.length>0,true)
})

test('all scenes resolve to reviewed workflows and each specialty produces an editable, scoped draft',()=>{
  assert.deepEqual(scenes.map(x=>x.id).sort(),gameWorkflows.map(x=>x.id).sort())
  for(const {id} of scenes){
    const value=recommend({goal:'验证 $&',mode:'standard',scene:id,tuning:{path:'speed',target:'8'}},true)
    assert.equal(value.error,'')
    assert.equal(value.workflow.id,id)
    assert.ok(value.prompt.includes('验证 $&'))
    assert.ok(value.prompt.length<=300)
  }
  for(const s of specialties){
    const value=recommend({goal:'检查水晶',specialty:s.id,mode:'quick'},true)
    assert.equal(value.route,s.role)
    assert.equal(value.calls,1)
    assert.ok(value.prompt.includes(s.brief))
    assert.deepEqual(criteriaFor(value.criteria),s.criteria)
    assert.ok(!value.access&&!value.writable&&!value.approved)
  }
})

test('a plan keeps long and multiline requests intact, handles independent space and overrides',()=>{
  for(const [goal,mode,attached] of [['水晶拾取','full',true],['水晶拾取','standard',false],['A\nB','standard',true],['字'.repeat(301),'standard',true]]){
    const plan=recommend({goal,mode,scene:'pickup'},attached)
    assert.equal(plan.route,'plan')
    assert.equal(plan.error,'')
    assert.ok(plan.prompt.includes(goal))
    assert.ok(!plan.workflow)
    assert.ok(criteriaFor(plan.criteria).length)
  }
  const card={scene:'tuning',tuning:{path:'Game.speed',target:'2',range:'1~3'}}
  const quick=recommend(card,true)
  assert.equal(quick.route,'code')
  assert.ok(quick.prompt.includes('Game.speed'))
  assert.ok(quick.prompt.includes(quick.brief))
  assert.equal(criteriaFor(quick.criteria).length,3)
  assert.equal(recommend({...card,tuning:{}},true).error.length>0,true)
  assert.equal(recommend({...card,mode:'standard'},true).workflow.id,'tuning')
  assert.equal(recommend({...card,mode:'full'},true).route,'plan')
})

test('an existing feature is context for a fault or bottleneck, not an instruction to rebuild it',()=>{
  for(const [goal,id] of [
    ['新技能释放时掉帧','performance'],['技能弹窗有丢失引用','resources'],
    ['拾取后技能无法施放','regression'],['点击技能按钮，游戏崩溃','regression'],
    ['修复技能报错','regression'],['修复丢失的拾取音效','regression'],
    ['优化近战技能的打击感','combat'],['评审游戏可玩性','experience'],
    ['制作一个群攻技能','skill']
  ]){
    const suggestion=recommend({goal},true)
    assert.equal(suggestion.workflow?.id,id,goal)
    assert.equal(suggestion.prompt,goal)
  }
})

test('exclude only negative clauses from matching and keep all constraints in the prepared request',()=>{
  for(const goal of ['不要修复技能，只制作水晶拾取音效','不是做技能，而是只制作拾取音效','只制作拾取音效，暂时不做打击感']){
    const suggestion=recommend({goal},true)
    assert.equal(suggestion.route,'audio',goal)
    assert.equal(suggestion.scene?.id,'pickup',goal)
    assert.ok(suggestion.prompt.includes(goal))
  }
  assert.equal(recommend({goal:'不要制作新技能'},true).workflow,undefined)
})

test('a negative clause after a conjunction changes neither the intended template nor the team size',()=>{
  for(const [goal,scene,route] of [
    ['优化打击感并且不要做 UI 动效','combat','workflow'],
    ['制作拾取音效并不要动特效','pickup','audio'],
    ['制作拾取音效并且不用联调','pickup','audio'],
    ['优化打击感并且别调整技能和 UI 动效','combat','workflow']
  ]){
    const plan=recommend({goal},true)
    assert.deepEqual(plan.matches.map(x=>x.id),[scene],goal)
    assert.equal(plan.route,route,goal)
    assert.ok(plan.prompt.includes(goal))
  }
})

test('independent goals are visible in a combined plan and users can still choose one template or specialty',()=>{
  const goal='优化打击感，不做 UI 动效，同时设计新手引导'
  for(const mode of ['auto','standard']){
    const plan=recommend({goal,mode},true)
    assert.equal(plan.route,'plan')
    assert.deepEqual(plan.matches.map(x=>x.id),['combat','tutorial'])
    assert.match(plan.reason,/打击感/)
    assert.match(plan.reason,/新手引导/)
    assert.ok(plan.prompt.includes(goal))
  }
  assert.equal(recommend({goal,scene:'tutorial'},true).workflow.id,'tutorial')
  assert.equal(recommend({goal,mode:'quick',specialty:'ui'},true).person.id,'ui')
  assert.equal(recommend({goal:'制作新手引导和拾取反馈'},true).route,'plan')
  assert.equal(recommend({goal:'制作 UI 动效并优化战斗打击感'},true).route,'plan')
})

test('route a numerical change to code without treating every number as a parameter or dismissing collaboration',()=>{
  assert.equal(recommend({goal:'把技能冷却从 6 秒缩短到 4 秒'},true).route,'code')
  assert.equal(recommend({goal:'只调整命中停顿到 80 ms，不联调'},true).route,'code')
  assert.equal(recommend({goal:'只改伤害参数'},true).route,'code')
  assert.equal(recommend({goal:'只改第 2 个按钮颜色'},true).person.id,'ui')
  const goal='把命中停顿改为 80 ms，联调特效和音效'
  assert.equal(recommend({goal},true).workflow?.id,'combat')
  assert.equal(recommend({goal,mode:'quick'},true).route,'code')
  assert.equal(recommend({goal:'命中停顿改为 80 ms，不用联调'},true).route,'code')
  assert.equal(recommend({goal:'命中停顿改为 80 ms，同步更新特效和音效'},true).workflow?.id,'combat')
})

test('keep a single sound request with duration or exclusions on the audio role',()=>{
  for(const goal of ['制作拾取音效，时长 0.2 秒','只给技能做音效，不动特效']){
    assert.equal(recommend({goal},true).route,'audio',goal)
  }
})

test('a goal excluding a required deliverable never silently proposes a template that orders it',()=>{
  for(const goal of ['优化打击感，不做音效','制作拾取反馈，不需要特效','做技能，不要写代码']){
    const plan=recommend({goal},true)
    assert.equal(plan.route,'plan',goal)
    assert.ok(plan.prompt.includes(goal))
    assert.match(plan.reason,/排除/)
  }
})

test('quick and automatic modes keep existing interfaces local but send contract changes to lead planning',()=>{
  for(const mode of ['quick','auto']){
    const local=recommend({goal:'新增每日签到系统，复用现有计时、存档和发奖接口',mode},true)
    assert.equal(local.route,'code')
    assert.equal(local.calls,1)
    assert.equal(local.architecture,null)
    const goal='修改共享发奖接口'
    const routed=recommend({goal,mode},true)
    assert.equal(routed.route,'plan')
    assert.equal(routed.architecture.level,'required')
    assert.equal(routed.kind,'implementation')
    assert.ok(routed.prompt.startsWith(goal))
    assert.ok(!routed.writable&&!routed.access)
  }
  const review=recommend({goal:'新增每日签到系统，需评估是否修改现有接口',mode:'quick'},true)
  assert.equal(review.route,'plan')
  assert.equal(review.architecture.level,'review')
  const advisory=recommend({goal:'仅分析修改共享发奖接口的方案，不修改代码',mode:'quick'},true)
  assert.equal(advisory.kind,'report')
  assert.equal(advisory.calls,1)
  assert.equal(advisory.architecture,null)
})

test('architecture preview shows the additional call and dependencies without editing the original template',()=>{
  const source=gameWorkflows.find(s=>s.id==='skill')
  const original=structuredClone(source)
  const goal='修改共享发奖接口并接入技能系统'
  const plan=recommend({goal,mode:'standard',scene:'skill'},true)
  assert.equal(plan.route,'workflow')
  assert.equal(plan.calls,source.tasks.length+2)
  assert.equal(plan.workflow.id,source.id)
  assert.equal(plan.workflow.revision,source.revision)
  assert.equal(plan.workflow.tasks.filter(t=>t.role==='architect').length,1)
  assert.ok(plan.workflow.tasks.find(t=>t.role==='code').dependsOn.includes('architect'))
  assert.ok(plan.workflow.tasks.every(t=>!t.access))
  const repeated=previewWorkflow(plan.workflow,goal)
  assert.deepEqual(repeated.tasks,plan.workflow.tasks)
  assert.deepEqual(source,original)
  assert.deepEqual(previewWorkflow(source,'只调整技能冷却时间').tasks,source.tasks)
  const noWriter=previewWorkflow({tasks:source.tasks.filter(t=>t.role==='art')},goal)
  assert.match(noWriter.warning,/实施/)
})
