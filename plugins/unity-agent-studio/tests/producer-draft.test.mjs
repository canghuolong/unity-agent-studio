import test from 'node:test'
import assert from 'node:assert/strict'
import {workspace} from './workspace.mjs'

test('producer edits persist per project and cannot overwrite another window or reappear after discard',async t=>{
  const w=workspace(t)
  const draft=(action,path,fields={})=>w.send('draft.'+action,{path,kind:'producer',...fields})
  const value={goal:'优化近战',mode:'quick',scene:'tuning',tuning:{path:'Hero.hitStop',target:'80 ms'}}
  await w.open(w.a)
  const {revision,basis}=await draft('get',w.a)
  const saved=await draft('save',w.a,{revision,basis,value})
  await w.open(w.b)
  assert.equal((await draft('get',w.b)).value,null)
  await assert.rejects(draft('get',w.a),/项目/)
  await w.open('')
  assert.equal((await draft('get','')).value,null)
  w.restart()
  await w.open(w.a)
  assert.deepEqual((await draft('get',w.a)).value,value)
  await assert.rejects(draft('save',w.a,{revision,basis,value}),/其他窗口/)
  await draft('discard',w.a,{revision:saved.revision})
  await assert.rejects(draft('save',w.a,{revision:saved.revision,basis,value}),/其他窗口/)
  assert.equal((await draft('get',w.a)).value,null)
  assert.equal((await w.send('state')).tasks.length,0)
  assert.equal(w.calls.length,0)
})

test('producer storage rejects permissions, invalid modes and oversized or unrecognized fields',async t=>{
  const w=workspace(t),params={path:'',kind:'producer'}
  const {revision,basis}=await w.send('draft.get',params)
  for(const value of [{access:'full'},{mode:'unsafe'},{goal:'x'.repeat(4601)},{tuning:{file:'x'}},{scene:[]},{specialty:3}]){
    await assert.rejects(w.send('draft.save',{...params,revision,basis,value}),/制作人/)
  }
  await assert.rejects(w.send('draft.get',{...params,id:'someone'}),/草稿/)
})
