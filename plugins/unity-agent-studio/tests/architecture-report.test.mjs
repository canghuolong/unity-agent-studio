import {test} from 'node:test'
import assert from 'node:assert/strict'
import {architectureSchema,architectureRules,parseArchitectureReport} from '../lib/architecture-report.mjs'

const report={
  decision:'pass',
  reason:'沿用已有发奖事务，符合批准范围。',
  boundaries:'背包持有物品数据，签到只发请求。',
  interfaces:'RewardService.Grant 返回原发奖凭据。',
  compatibility:'旧存档继续使用 itemId。',
  verification:'加载旧档后连续签到两次，核对仅发一次。',
  evidence:['Assets/RewardService.cs:37 的 Grant 已负责去重。'],
  blockers:[]
}
const parse=change=>parseArchitectureReport(JSON.stringify({...report,...change}))

test('architecture schema and instructions cover the same read-only decision and handoff',()=>{
  assert.equal(architectureSchema.additionalProperties,false)
  assert.deepEqual([...architectureSchema.required].sort(),Object.keys(report).sort())
  for(const field of Object.keys(report)){
    assert.ok(architectureSchema.properties[field])
    assert.ok(architectureRules.includes(field))
  }
  assert.match(architectureRules,/只读/)
  assert.deepEqual(architectureSchema.properties.decision.enum,['pass','blocked','insufficient'])
  const {decision,reason,markdown}=parse({})
  assert.equal(decision,'pass')
  assert.equal(reason,report.reason)
  assert.match(markdown,/可实施/)
  for(const field of ['boundaries','interfaces','compatibility','verification','reason'])
    assert.ok(markdown.includes(report[field]))
  assert.ok(markdown.includes(report.evidence[0]))
})

test('conflicts and missing evidence give actionable outcomes without approving work',()=>{
  const conflict='背包和仓库都会扣减同一件物品。'
  const blocked=parse({decision:'blocked',reason:'存在两个写入方。',blockers:[conflict]})
  assert.equal(blocked.decision,'blocked')
  assert.ok(blocked.markdown.includes(conflict))
  const missing=parse({decision:'insufficient',reason:'请提供旧存档样本。',evidence:[],compatibility:''})
  assert.equal(missing.decision,'insufficient')
  assert.match(missing.markdown,/请提供旧存档样本/)
  assert.equal(parse({blockers:[conflict]}).decision,'insufficient')
  assert.equal(parse({decision:'blocked',blockers:[]}).decision,'insufficient')
})

test('a pass requires every plan field, nonempty evidence and no blockers',()=>{
  for(const field of Object.keys(report)){
    for(const value of [null,undefined,' ',42,{},['']])
      assert.equal(parse({[field]:value}).decision,'insufficient',field)
  }
  for(const change of [
    {decision:'approved'},{decision:'PASS'},{reason:'暂缓实施'},{verification:'TODO'},
    {interfaces:'\u200b'},{compatibility:'\u0000'},{evidence:[]},{evidence:['无']},
    {evidence:[...report.evidence,'\n']},{evidence:[123]},{blockers:[false]},
    {access:'full'},{approved:true}
  ])assert.equal(parse(change).decision,'insufficient',JSON.stringify(change))
})

test('only one unambiguous JSON report can be used, malformed output is not echoed',()=>{
  const raw=JSON.stringify(report)
  for(const bad of [null,undefined,report,[],true,'','pass','null','{}','[]','secret-text '+raw,
    raw+raw,raw.slice(0,-2),'{"decision":"blocked",'+raw.slice(1),
    '{"\\u0062lockers":["尚不能迁移"],'+raw.slice(1)]){
    const result=parseArchitectureReport(bad)
    assert.equal(result.decision,'insufficient')
    assert.ok(result.reason)
    assert.match(result.markdown,/依据不足/)
    assert.doesNotMatch(result.markdown,/secret-text/)
  }
  assert.equal(parse({interfaces:'传入 {"user":"id:1"}，返回凭据。'}).decision,'pass')
})
