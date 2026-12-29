import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,renameSync,linkSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {project,put,script,target,testPath,definition,criterion,caseGoal,symptom} from './quality-fixture.mjs'
import {inspectCase,caseDraft,writeCase,bindCase} from '../lib/correction-case.mjs'
import {digest} from '../lib/evidence.mjs'
import {inspectRepair,checkRepair,applyRepair,repairPatch} from '../lib/correction-writer.mjs'

const original='\uFEFFpublic static class TeaGate {\r\n  public static int Count(int clicks) => clicks;\r\n  public static bool CanOpen(bool closed) => closed;\r\n}\r\n'
const fixed='clicks > 0 ? 1 : 0'
const propose=(replacement=fixed,overrides={})=>JSON.stringify({original:'clicks',replacement,...overrides})
function fixture(t,source=original){
  const path=project(t),file=join(path,script)
  put(path,script,source)
  put(path,script+'.meta','guid: '+'4'.repeat(32))
  put(path,testPath,'using NUnit.Framework;\n// private\nAssert.AreEqual(1, TeaGate.Count(n));\n')
  put(path,testPath+'.meta','guid: '+'6'.repeat(32))
  const input={path,script,call:'TeaGate.Count',target,scriptHash:digest(source),testHash:digest(readFileSync(join(path,testPath)))}
  const scope=inspectRepair(input)
  const patch=(...args)=>repairPatch(scope,propose(...args))
  return {path,file,input,scope,patch}
}
test('writer only changes the original return expression, preserving BOM, CRLF, unrelated methods and Unity mates',t=>{
  const {path,file,scope,patch}=fixture(t)
  assert.ok(!JSON.stringify(scope).includes('private'))
  assert.ok(!JSON.stringify(scope).includes('CanOpen'))
  const plan=patch()
  assert.equal(plan.path,script)
  assert.equal(plan.beforeHash,digest(original))
  const after=original.replace('=> clicks;', '=> '+fixed+';')
  assert.equal(plan.afterHash,digest(after))
  const mates=[script+'.meta',testPath,testPath+'.meta'].map(p=>join(path,p))
  const hashes=mates.map(p=>digest(readFileSync(p)))
  checkRepair(scope)
  applyRepair(scope,plan)
  checkRepair(scope,plan)
  assert.equal(readFileSync(file,'utf8'),after)
  assert.deepEqual(mates.map(p=>digest(readFileSync(p))),hashes)
  assert.throws(()=>applyRepair(scope,plan))
})
test('writer accepts a single return in a block and rejects an ambiguous or non-scalar method',t=>{
  const {scope,patch,file,input,path}=fixture(t,original.replace('=> clicks;','{ return clicks; }'))
  applyRepair(scope,patch())
  assert.match(readFileSync(file,'utf8'),/return clicks > 0 \? 1 : 0;/)
  for(const source of [original.replace('CanOpen','Count'),original.replace('int clicks','object clicks'),
    original.replace('=> clicks;','{ Send(); return clicks; }'),original.replace('clicks;', 'Tea.SideEffect(clicks);')]){
    put(path,script,source)
    assert.throws(()=>inspectRepair({...input,scriptHash:digest(source)}))
  }
})
test('writer refuses extra fields, no-op, unrelated preimages, arbitrary C# payloads and constant test shortcuts',t=>{
  const {scope,patch,file}=fixture(t)
  for(const value of ['','clicks','1','clicks; System.IO.File.Delete("file")','clicks++', 'clicks / 0',
    'new Evil(clicks)', 'SideEffect(clicks)', 'clicks.ToString()', 'clicks /* keep */', 'clicks\n#pragma', 'clicks = 3',
    'other > 1 ? 1 : 0', 'clicks) => Exit(', 'clicks ? ', '('.repeat(1000)+'clicks'+')'.repeat(1000)])
    assert.throws(()=>patch(value),value)
  for(const extra of [{original:'closed'},{path:'Assets/Other.cs'},{command:'run'},{replacement:null}])assert.throws(()=>patch(fixed,extra))
  for(const raw of [propose()+' extra','null','{}','[]'])assert.throws(()=>repairPatch(scope,raw))
  assert.equal(readFileSync(file,'utf8'),original)
})
test('writer detects a late replacement, links, missing mates, changed tests and forged patch identity before opening for writes',t=>{
  const {scope,input,path,file,patch}=fixture(t)
  const plan=patch()
  for(const forged of [{path:testPath},{afterHash:'a'.repeat(64)},{beforeHash:'a'.repeat(64)},{replacement:'Unsafe()'}])
    assert.throws(()=>applyRepair(scope,{...plan,...forged}))
  assert.throws(()=>inspectRepair({...input,script:'Assets/../'+script}))
  assert.throws(()=>inspectRepair({...input,scriptHash:'f'.repeat(64)}))
  assert.throws(()=>inspectRepair({...input,testHash:'f'.repeat(64)}))
  linkSync(file,file+'.extra')
  assert.throws(()=>applyRepair(scope,plan))
  unlinkSync(file+'.extra')
  for(const p of [testPath,script+'.meta',testPath+'.meta',script]){
    const text=readFileSync(join(path,p),'utf8')
    put(path,p,text+' ')
    assert.throws(()=>applyRepair(scope,plan))
    put(path,p,text)
  }
  renameSync(file,file+'.old')
  put(path,script,original)
  assert.throws(()=>applyRepair(scope,plan))
  assert.equal(readFileSync(file,'utf8'),original)
  unlinkSync(file+'.meta')
  assert.throws(()=>inspectRepair(input))
})

test('an existing constant or boolean return can be corrected without granting access to other members',t=>{
  for(const [body,oldValue,replacement] of [
    ['int Count(int clicks) => 2;', '2', 'clicks > 0 ? 1 : 0'],
    ['bool Count(bool closed) { return !closed; }','!closed','closed']
  ]){
    const source='public static class TeaGate { public static '+body+' }'
    const {scope,file}=fixture(t,source)
    applyRepair(scope,repairPatch(scope,JSON.stringify({original:oldValue,replacement})))
    assert.equal(readFileSync(file,'utf8'),source.replace(oldValue,replacement))
  }
})
test('a malformed, repeated or aliased Unity GUID is not a usable source pair',t=>{
  const {input,path}=fixture(t)
  for(const meta of ['no guid','guid: '+'4'.repeat(32),'guid: '+'5'.repeat(32)+'\nguid: '+'8'.repeat(32)]){
    put(path,testPath+'.meta',meta)
    assert.throws(()=>inspectRepair(input))
  }
})

const planned='Assets/Tests/EntryReopenTests.cs'
const sample={method:'TeaGate.Count',inputs:['1','0','1'],expected:'true',assertion:'AreEqual'}
const single=original.replace('public static bool CanOpen(bool closed) => closed;','')
function missing(t){
  const {path,input}=fixture(t,single)
  const req={...input,definition,symptom,target:{fullName:caseGoal.fullName,testPath:planned,expected:criterion,assembly:target.assembly,mode:target.mode}}
  return {path,req,scope:()=>inspectCase(req),file:join(path,planned)}
}
test('test-first writes one deterministic NUnit case with a distinct class, checks the Unity mate and locks the new test',t=>{
  const {scope:prepare,path,file}=missing(t),scope=prepare()
  assert.equal(scope.addition.target.fullName,'Tea.EntryReopenTests.Reopen')
  assert.deepEqual(scope.addition.design,sample)
  const code=caseDraft(scope,JSON.stringify(sample))
  const {target}=scope.addition
  assert.equal(target.expected,'True')
  assert.equal(target.filter,target.fullName)
  assert.match(code.split('\n')[target.line-1],/Assert\.AreEqual\(true, opened == 1 && closed == 0 && reopened == 1\);/)
  assert.match(code,/public sealed class EntryReopenTests/)
  assert.doesNotMatch(code,/private|Process|using System|UnityEditor|CanOpen/)
  assert.equal((code.match(/global::TeaGate\.Count\(/g)||[]).length,3)
  assert.throws(()=>writeCase(scope,code+'\n'))
  const written=writeCase(scope,code)
  assert.equal(written.hash,digest(code))
  assert.equal(readFileSync(file,'utf8'),code)
  assert.throws(()=>writeCase(scope,code))
  assert.throws(()=>bindCase(scope),/meta/)
  put(path,planned+'.meta','guid: '+'4'.repeat(32))
  assert.throws(()=>bindCase(scope))
  put(path,planned+'.meta','guid: '+'8'.repeat(32))
  const mate=bindCase(scope)
  assert.equal(mate.path,planned+'.meta')
  const patch=repairPatch(scope,propose())
  put(path,planned,code.replace('AreEqual(true','AreEqual(false'))
  assert.throws(()=>applyRepair(scope,patch))
  assert.equal(readFileSync(join(path,script),'utf8'),single)
})
test('test design cannot change the approved calls or values, emit executable code, or replace another file',t=>{
  const {scope:prepare,path,file}=missing(t),scope=prepare()
  for(const obj of [{expected:'0'},{method:'Other.Count'},{assertion:'Ignore'},{inputs:['1']},{inputs:['1','0','1); Exit();']},
    {source:'unknown'},{path:script},{command:'write'},{inputs:[1,0,1]}])
    assert.throws(()=>caseDraft(scope,JSON.stringify({...sample,...obj})))
  for(const raw of ['{}','null','[]','{"x":1}','bad'])assert.throws(()=>caseDraft(scope,raw))
  const code=caseDraft(scope,JSON.stringify(sample))
  put(path,planned+'.meta','occupied')
  assert.throws(()=>writeCase(scope,code))
  unlinkSync(file+'.meta')
  put(path,planned,'not ours')
  assert.throws(()=>writeCase(scope,code))
  assert.equal(readFileSync(file,'utf8'),'not ours')
  assert.throws(prepare)
})
test('case contract pins an explicit scalar example or a recognized double-click rule and rejects ambiguous cases',t=>{
  const {req}=missing(t)
  const explicit={...req,target:{...req.target,fullName:'Tea.Entry.Limit',testPath:'Assets/Tests/EntryLimitTests.cs',expected:'TeaGate.Count(3) 应返回 1'}}
  const three=inspectCase({...explicit,symptom:'调用 TeaGate.Count(3) 后返回 3'})
  assert.deepEqual(three.addition.design,{...sample,inputs:['3'],expected:'1'})
  const two=inspectCase({...req,symptom:'连续点击两次会打开两次',target:{...explicit.target,expected:'连点两次应该只打开一次'}})
  assert.deepEqual(two.addition.design,{...sample,inputs:['2'],expected:'1'})
  for(const rule of ['连点三次应该只打开一次','连点两次不应只打开一次','双击可能打开一次','连续点击五次应打开一次',
    '双击应先打开一次，再打开两次','双击可能打开一次或者两次','双击后不一定只打开一次',
    '连续点击两次应该只打开一次或两次','点击十次或双击应该只打开一次','双击时不应该只打开一次'])
    assert.throws(()=>inspectCase({...req,symptom:'双击茶肆入口会重复打开',target:{...explicit.target,expected:rule}}),rule)
  const booleans=fixture(t,'namespace Tea.Game { public static class TeaGate { public static int Count(int taps) => taps; public static bool CanOpen(bool closed) => !closed; } }')
  const boolean=inspectCase({...req,path:booleans.path,scriptHash:booleans.input.scriptHash,target:{...req.target,expected:'TeaGate.CanOpen(true) == true'}})
  assert.equal(boolean.addition.target.expected,'True')
  assert.match(caseDraft(boolean,JSON.stringify(boolean.addition.design)),/AreEqual\(true, global::Tea\.Game\.TeaGate\.CanOpen\(true\)\)/)
  const ambiguous=fixture(t)
  assert.throws(()=>inspectCase({...req,path:ambiguous.path,scriptHash:ambiguous.input.scriptHash}),/无法唯一确定/)
  for(const input of [{...req,symptom:'执行操作',target:{...req.target,expected:'应更准'}},
    {...req,target:{...req.target,testPath:script}},{...req,target:{...req.target,testPath:'Assets/Tests/../Else.cs'}},
    {...req,target:{...req.target,fullName:'Tea.Entry.class'}},{...req,scriptHash:'0'.repeat(64)}])assert.throws(()=>inspectCase(input))
})
