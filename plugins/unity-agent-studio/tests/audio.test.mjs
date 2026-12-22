import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { workspace } from './workspace.mjs'

const params={preset:'coin',durationMs:560,pitch:0,level:65,seed:12}
function inspectWave(data, spec) {
  const bytes=Buffer.from(data.base64,'base64')
  assert.equal(bytes.toString('ascii',0,4),'RIFF')
  assert.equal(bytes.toString('ascii',8,12),'WAVE')
  assert.equal(bytes.readUInt32LE(4),bytes.length-8)
  assert.equal(bytes.readUInt16LE(20),1)
  assert.equal(bytes.readUInt16LE(22),1)
  assert.equal(bytes.readUInt32LE(24),48000)
  assert.equal(bytes.readUInt16LE(34),16)
  assert.equal(bytes.readUInt32LE(40),spec.durationMs*96)
  assert.equal(bytes.length,44+spec.durationMs*96)
  let peak=0, power=0
  for(let n=44;n<bytes.length;n+=2) {
    const x=bytes.readInt16LE(n)
    peak=Math.max(peak,Math.abs(x))
    power+=x*x
  }
  assert.ok(Math.abs(peak-32767*spec.level/100)<=2)
  assert.ok(power/(spec.durationMs*48)>5000)
  assert.equal(bytes.readInt16LE(44),0)
  assert.equal(bytes.readInt16LE(bytes.length-2),0)
  assert.equal(data.sha256,createHash('sha256').update(bytes).digest('hex'))
  return bytes
}

test('offline sound bank produces distinct deterministic, bounded, non-silent PCM without a Codex login',async t=>{
  const w=workspace(t,{check:async()=>({available:false})})
  const digests=new Set()
  for (const preset of ['click','confirm','coin','magic','jump','hit','whoosh','explosion','step','alert']) {
    const spec={...params,preset}
    const preview=await w.send('audio.preview',{path:'',spec})
    inspectWave(preview,spec)
    digests.add(preview.sha256)
  }
  assert.equal(digests.size,10)
  const one=await w.send('audio.preview',{path:'',spec:params})
  const two=await w.send('audio.preview',{path:'',spec:params})
  assert.equal(one.sha256,two.sha256)
  for (const variation of [{pitch:5},{level:45},{seed:493}]) {
    const v=await w.send('audio.preview',{path:'',spec:{...params,...variation}})
    assert.notEqual(one.sha256,v.sha256)
  }
  assert.equal((await w.send('state')).tasks.length,0)
  const {id}=await w.send('audio.render',{path:'',spec:params})
  const task=await w.send('detail',{id})
  assert.equal(task.role,'audio')
  assert.equal(task.status,'done')
  assert.equal(task.writable,false)
  assert.equal(task.audio[0].sha256,one.sha256)
  assert.ok(!JSON.stringify(task).includes(one.base64.slice(0,64)))
  w.restart()
  inspectWave(await w.send('audio.read',{id,path:'',index:0}),params)
  await w.open(w.a)
  await assert.rejects(w.send('audio.read',{id,path:w.a,index:0}))
  assert.equal(w.calls.length,0)
})

test('invalid recipes and cross-project requests cannot create sounds or files',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  for(const broken of [{preset:'unknown'},{pitch:-13},{seed:-1},{level:101},{level:0},{durationMs:5001},
    {durationMs:1.3},{durationMs:'1000'},{path:'Assets/Sound.wav'},{pitch:NaN},{durationMs:0}]) {
    await assert.rejects(w.send('audio.render',{path:w.a,spec:{...params,...broken}}),/音效/)
  }
  await assert.rejects(w.send('audio.render',{path:w.b,spec:params}),/项目/)
  assert.equal((await w.send('state')).tasks.length,0)
  assert.deepEqual(readdirSync(w.a).sort(),['Assets','ProjectSettings','docs'])
})

test('audio Agent renders into its task, enforces four clips, and defaults to read-only access', async t=>{
  const w=workspace(t,{run:async r=>{
    if (!r.renderSound) return {result:'普通答复'}
    for (let seed=1;seed<=4;seed++) await r.renderSound({...params,seed})
    await assert.rejects(async()=>r.renderSound(params),/4/)
    return {result:'已生成四个变体'}
  }})
  await w.open(w.a)
  const state=await w.send('state')
  assert.equal(state.agents.audio?.access,'read')
  const task=await w.run({role:'audio',renderAudio:true})
  assert.equal(task.status,'done')
  assert.equal(task.audio.length,4)
  assert.equal(w.calls[0].writable,false)
  inspectWave(await w.send('audio.read',{id:task.id,path:w.a,index:0}),{...params,seed:1})
  assert.deepEqual(readdirSync(w.a).sort(),['Assets','ProjectSettings','docs'])
  await assert.rejects(async()=>w.calls[0].renderSound(params),/结束/)
  await w.run()
  assert.equal(w.calls[1].renderSound,undefined)
  const profile=(await w.send('agents',{path:w.a,scope:'project'})).profiles.audio
  const saved=await w.send('agent.save',{path:w.a,scope:'project',role:'audio',revision:0,
    config:{...profile,access:'write'}})
  assert.equal(saved.profile.access,'write')
  assert.equal((await w.run({role:'audio'})).writable,false)
})

test('audio delivery requires a real clip when requested, discussion mode remains read only',async t=>{
  const w=workspace(t)
  const missing=await w.run({path:'',role:'audio',renderAudio:true})
  assert.equal(missing.status,'failed')
  assert.match(missing.error,/WAV/)
  const advice=await w.run({path:'',role:'audio',renderAudio:false})
  assert.equal(advice.status,'done')
  assert.equal(w.calls.at(-1).renderSound,undefined)
})

test('opt-in audio joins design and art in a team and passes its result to the lead',async t=>{
  const w=workspace(t,{run:async r=>{
    if (r.renderSound) {await r.renderSound(params);return {result:'拾取音已生成'}}
    return {result:'记录'}
  }})
  const root=await w.run({path:'',role:'lead',team:true,includeAudio:true})
  assert.equal(root.includeAudio,true)
  assert.equal(root.status,'done')
  assert.equal(w.calls.length,8)
  assert.match(w.calls.at(-1).prompt,/拾取音已生成/)
  const sound=(await w.send('state')).tasks.find(row=>row.role==='audio')
  assert.equal(sound.parent,root.id)
  const original=inspectWave(await w.send('audio.read',{path:'',id:sound.id,index:0}),params)
  assert.equal(root.audio?.length,1)
  assert.equal(root.audioSource,sound.id)
  w.restart()
  const attached=await w.send('audio.read',{path:'',id:root.id,index:0})
  assert.deepEqual(inspectWave(attached,params),original)
  const review=await w.send('acceptance.get',{path:'',id:root.id})
  assert.equal(review.automated.sounds[0].sha256,attached.sha256)
  assert.match(review.criteria[0].label,/交付/)
  assert.match(review.criteria[1].label,/试听/)
  await w.open(w.a)
  await assert.rejects(w.send('audio.read',{path:w.a,id:root.id,index:0}),/项目/)
})
