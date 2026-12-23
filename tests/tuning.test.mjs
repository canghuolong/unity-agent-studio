import test from 'node:test'
import assert from 'node:assert/strict'
import {tuningSpec} from '../app-src/tuning.mjs'

const spec=(target,range)=>tuningSpec({path:'Player.hitStop',target,range})

test('a tuning card requires a parameter and target, leaves unknowns open and accepts nonnumeric changes',()=>{
  assert.match(tuningSpec({target:'0'}).error,/参数路径/)
  assert.match(spec('  ').error,/目标值/)
  const {text,criteria,error}=spec('EaseOut','Linear 或 EaseOut')
  assert.equal(error,'')
  assert.match(text,/Player\.hitStop.*EaseOut.*Linear 或 EaseOut/)
  assert.match(text,/核对/)
  assert.equal(new Set(criteria).size,3)
  assert.ok(criteria.every(c=>c.trim()&&c.length<=180&&!/[\r\n]/.test(c)))
})

test('a tuning card preserves all fields on a single line and rejects oversized text without clipping',()=>{
  const card={path:'  Hero.jump ',current:'0',target:'0.3',range:'0-1',reason:'轻盈\r\n落地',rollback:'0.1'}
  const result=tuningSpec(card)
  assert.equal(result.error,'')
  assert.doesNotMatch(result.text,/[\x00-\x1f\x7f]/)
  for(const val of ['Hero.jump','当前值 0','目标值 0.3','允许范围 0-1','轻盈 落地','回退值 0.1'])assert.ok(result.text.includes(val))
  const reason='长'.repeat(240)+'末尾'
  const tooLong=tuningSpec({...card,reason})
  assert.match(tooLong.error,/240/)
  assert.ok(tooLong.text.includes(reason))
})

test('tuning compares signed numeric bounds, shared units and duration units, including endpoints',()=>{
  for(const [target,range] of [['-2','-2--1'],['0','0 ~ 1'],['1.5','-1 至 1.5'],['50%','10%～50%'],
    ['100ms','0.05s–0.1s'],['.1秒','50-100毫秒'],['1.001s','1001–1002ms'],['0.2','0—1'],['3帧','1至3帧']]){
    assert.equal(spec(target,range).error,'',target+' '+range)
  }
  for(const [target,range] of [['-3','-2--1'],['1.01','0-1'],['350ms','0.1~0.2s'],['100%','10%～90%'],['5','10-0']]){
    assert.match(spec(target,range).error,/范围/,target+' '+range)
  }
  assert.match(spec('80ms','2-6帧').error,/单位/)
})
