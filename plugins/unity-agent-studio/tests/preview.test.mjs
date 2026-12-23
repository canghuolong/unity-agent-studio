import {test} from 'node:test'
import assert from 'node:assert/strict'
import {workspace} from './workspace.mjs'

const raw='<html lang="zh"><body><canvas></canvas></body></html>'
const block=html=>'~~~HTML\n'+html+'\n~~~'
async function review(t,result,options={}){
  const w=workspace(t,{run:async req=>({result:typeof result==='string'?result:result(req)})})
  await w.open(w.a)
  const task=await w.run(options)
  assert.equal(task.status,'done',task.error)
  return w.send('acceptance.previews',{path:w.a,id:task.id})
}

test('a complete HTML document is viewable without a Markdown wrapper',async t=>{
  const data=await review(t,raw)
  assert.deepEqual(data.effects.map(d=>d.html),[raw])
  assert.deepEqual(data.warnings,[])
})

test('preview selection skips nested, unrelated, duplicate and incomplete blocks without truncating deliverables',async t=>{
  const fragment='<canvas></canvas><script>void 0</script>'
  const shown=await review(t,['````md','```html',raw,'```','````','```csharp',raw,'```',block(raw),
    block(raw),block(fragment),block('<html><canvas></canvas><script>')].join('\n'))
  assert.deepEqual(shown.effects.map(d=>d.html),[raw+'\n',fragment+'\n'])
  assert.match(shown.warnings.join(' '),/不完整/)
})
test('single-file HTML supports an omitted html tag and an unlabelled complete document',async t=>{
  const source='<!doctype html><title>小星光</title><canvas></canvas><script>void 0</script>'
  const actual=await review(t,block(source)+'\n```\n'+raw+'\n```')
  assert.deepEqual(actual.effects.map(f=>f.html),[source+'\n',raw+'\n'])
  assert.deepEqual(actual.warnings,[])
})
test('an unclosed HTML code fence has a visible warning but never starts a partial effect',async t=>{
  const actual=await review(t,'```html\n'+raw)
  assert.deepEqual(actual.effects,[])
  assert.match(actual.warnings[0],/不完整/)
})

test('the preview cap skips whole documents and does not leak extra snippets',async t=>{
  const result=await review(t,Array.from({length:10},(_,i)=>block('<html><title>预览 '+i+'</title></html>')).join('\n'))
  assert.equal(result.effects.length,8)
  assert.equal(result.effects.at(-1).title,'预览 7')
  assert.equal(result.warnings.length,1)
})

test('an oversized effect is skipped as a whole, later previews remain available',async t=>{
  const shown=await review(t,[block('<html>'+'x'.repeat(2*1024*1024)+'</html>'),block(raw)].join('\n'))
  assert.deepEqual(shown.effects.map(d=>d.html),[raw+'\n'])
  assert.match(shown.warnings.join(' '),/过大|上限/)
})

test('ordinary text, raw file names and links never become executable markup',async t=>{
  const data=await review(t,'请参考 Assets/Fire.html 和 https://example.invalid/a.html。示例中有 <html> 标签。')
  assert.deepEqual(data,{effects:[],warnings:[]})
})

test('staged teams include completed member HTML with no other project or task content',async t=>{
  const result=await review(t,req=>req.instructions.includes('团队的美术')?block(raw):'团队其他内容',{team:true,role:'lead'})
  assert.equal(result.effects.length,1)
  assert.equal(result.effects[0].role,'art')
  assert.equal(result.effects[0].html,raw+'\n')
})
