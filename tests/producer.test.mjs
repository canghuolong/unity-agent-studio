import test from 'node:test'
import assert from 'node:assert/strict'
import {recommend,scenes} from '../app-src/producer.mjs'
import {specialties} from '../app-src/specialties.mjs'
import {gameWorkflows} from '../plugins/unity-agent-studio/lib/game-workflows.mjs'
import {criteriaFor} from '../plugins/unity-agent-studio/lib/acceptance.mjs'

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
