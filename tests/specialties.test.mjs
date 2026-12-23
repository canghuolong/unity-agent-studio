import {test} from 'node:test'
import assert from 'node:assert/strict'
import {specialties,matchSpecialties} from '../app-src/specialties.mjs'
import {criteriaFor} from '../plugins/unity-agent-studio/lib/acceptance.mjs'

test('specialties cover all built-in roles with unique names and usable acceptance criteria',()=>{
  const roles=['lead','design','code','art','audio','test','review']
  assert.equal(specialties.length,25)
  assert.deepEqual(new Set(specialties.map(s=>s.role)),new Set(roles))
  for(const key of ['id','name'])assert.equal(new Set(specialties.map(s=>s[key])).size,specialties.length)
  for(const s of specialties){
    assert.match(s.id,/^[a-z]+(?:-[a-z]+)*$/)
    assert.ok(s.keywords.length&&s.keywords.every(k=>k.trim().length>=2))
    assert.ok(s.brief.trim()&&s.criteria.length>=2&&s.criteria.length<=3)
    assert.deepEqual(criteriaFor(s.criteria),s.criteria)
    assert.equal(matchSpecialties(s.name)[0],s)
  }
})

test('matches player language, specialist terms, partial names and mixed-case English',()=>{
  for(const [query,id] of [
    ['命中停顿','combat'],['角色攻击的打击感太弱了','combat'],['掉落概率','balance'],
    ['如何优化卡顿','performance'],['ＵＩ设计','ui'],['  uI  动效  ','motion'],
    ['Shader','technical-art'],['请改善 hit STOP 的时长','combat'],['PlayMode 测试','functional'],
    ['Please do a Code Review','code-review'],['优化 draw call 数量','performance'],
    ['技术美','technical-art'],['请审查这段代码','code-review']
  ])assert.equal(matchSpecialties(query)[0]?.id,id,query)
  assert.ok(matchSpecialties('命中','art').some(s=>s.id==='vfx'))
  assert.equal(matchSpecialties('打击感','audio')[0]?.id,'battle')
})

test('empty and scoped lists preserve catalog order, unrelated text yields no suggestion',()=>{
  assert.deepEqual(matchSpecialties('   '),specialties)
  assert.deepEqual(matchSpecialties('', 'audio'),specialties.filter(s=>s.role==='audio'))
  assert.deepEqual(matchSpecialties('战斗','unknown'),[])
  for(const query of ['美','x','[]','builder','question','无关描述xyz']){
    assert.deepEqual(matchSpecialties(query),[],query)
  }
  const before=matchSpecialties()
  matchSpecialties('新手引导')
  assert.deepEqual(matchSpecialties(),before)
})
