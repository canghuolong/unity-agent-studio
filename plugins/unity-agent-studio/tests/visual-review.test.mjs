import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const visual='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const request={visual,confirmImage:true,independent:true,verifyEntries:true}
const doc={title:'配色',id:'tone',body:'',enabled:true,sources:['docs/style.md#配色']}

test('two read-only visual checks receive the same image and common rules without seeing each other’s findings',async t=>{
  const w=workspace(t,{run:async r=>({result:r.instructions.includes('美术 Agent')?'独有的美术回答':'独有的复核回答'})})
  await w.open(w.a)
  writeFileSync(join(w.a,'docs','style.md'),'# 配色\n使用暖黄')
  const before=await w.send('context.get',{path:w.a})
  await w.send('context.save',{path:w.a,...before,entries:[doc,
    {...doc,id:'art-only',title:'未共享美术条目',roles:['art']},
    {...doc,id:'review-only',title:'未共享复核条目',roles:['review']}]})
  await assert.rejects(w.run({...request,knowledgeIds:['art-only']}),/知识|适用/)
  const art=await w.run(request)
  assert.equal(art.status,'done')
  assert.equal(art.peer.role,'review')
  const other=await w.send('detail',{id:art.peer.id})
  assert.equal(other.peer.id,art.id)
  assert.notEqual(art.result,other.result)
  assert.equal(w.calls.length,2)
  for(const call of w.calls){
    assert.equal(call.writable,false)
    assert.equal(call.image,'data:image/png;base64,'+visual)
    assert.match(call.prompt,/画面区域/)
    assert.match(call.prompt,/证据不足/)
    assert.match(call.prompt,/使用暖黄/)
    assert.doesNotMatch(call.prompt,/独有的|未共享|iVBOR/)
  }
  w.restart()
  for(const task of [art,other]){
    const payload={path:w.a,id:task.id}
    const check=await w.send('acceptance.get',payload)
    assert.equal(check.knowledge.length,1)
    assert.equal(check.files.length,1)
    assert.equal(check.files[0].supplied,true)
    assert.doesNotMatch(JSON.stringify([task,check,await w.send('state')]),/iVBOR/)
    const file={...payload,fileId:check.files[0].id}
    assert.equal((await w.send('acceptance.file',file)).base64,visual)
    await assert.rejects(w.send('acceptance.detach',{...file,version:0}),/原图|截图/)
    const {markdown}=await w.send('acceptance.report',payload)
    assert.ok(markdown.includes(task.peer.id))
    assert.doesNotMatch(markdown,/iVBOR/)
  }
})

test('pictures require explicit consent, valid image data and read-only visual roles, and single checks use one call',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  for(const input of [{visual},{independent:true},{...request,role:'review'},{...request,role:'code'},
    {...request,writable:true},{...request,visual:'file:///example.png'},{...request,visual:'YmFk'}]){
    await assert.rejects(w.run(input))
  }
  assert.equal(w.calls.length,0)
  const single=await w.run({role:'review',visual,confirmImage:true})
  assert.equal(w.calls.length,1)
  assert.equal(single.peer,undefined)
  assert.equal(w.calls[0].image,'data:image/png;base64,'+visual)
  await w.run()
  assert.equal(w.calls[1].image,undefined)
})

test('only referenced entries have a source view and an edited section flags its own criterion',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const file=join(w.a,'docs','style.md')
  writeFileSync(file,'# 配色\n使用暖黄\n# 布局\n左上')
  const before=await w.send('context.get',{path:w.a})
  await w.send('context.save',{path:w.a,...before,entries:[doc,
    {...doc,id:'layout',title:'布局',sources:['docs/style.md#布局']},{...doc,id:'other'}]})
  const task=await w.run({knowledgeIds:['tone','layout'],verifyEntries:true})
  const input={path:w.a,id:task.id,entryId:'tone'}
  const source=await w.send('acceptance.source',input)
  assert.equal(source.revision,1)
  assert.equal(source.changed,false)
  assert.equal(source.entry.refs[0].entryId,'tone')
  assert.match(source.entry.refs[0].text,/暖黄/)
  await assert.rejects(w.send('acceptance.source',{...input,entryId:'other'}))
  writeFileSync(file,'# 配色\n改为绿色\n# 布局\n左上')
  const next=await w.send('acceptance.source',input)
  assert.equal(next.changed,true)
  assert.match(next.entry.refs[0].text,/绿色/)
  const record=await w.send('acceptance.get',input)
  assert.deepEqual(record.staleEntries,['tone'])
  assert.doesNotMatch(JSON.stringify(record),/暖黄|绿色/)
  await w.open(w.b)
  await assert.rejects(w.send('acceptance.source',{...input,path:w.b}))
})
