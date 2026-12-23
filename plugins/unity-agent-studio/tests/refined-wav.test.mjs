import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdirSync} from 'node:fs'
import {workspace} from './workspace.mjs'
import {synth} from '../lib/sound.mjs'

const base={preset:'coin',durationMs:360,pitch:1,level:50,seed:6282}
const tail={source:'audio.wav.2',startMs:144,toneHz:3840,toneDb10:-457,attackMs:16,decayMs:58,gainDb10:0}
const digest=wav=>createHash('sha256').update(wav).digest('hex')
const upload=(wav,sha256=digest(wav),offset=0)=>({offset,sha256,base64:wav.toString('base64')})
const play=async(w,t,i=0)=>Buffer.from((await w.send('audio.read',{path:w.a,id:t.id,index:i})).base64,'base64')

test('the final in-memory WAV, not a preset approximation, becomes a verified attachment across restarts',async t=>{
  const {wav}=synth(base)
  const edited=Buffer.from(wav)
  edited.writeInt16LE(1000,24680)
  let ack
  const w=workspace(t,{run:async r=>{
    assert.equal(r.writable,false)
    const sha=digest(edited)
    const part=await r.attachWav(upload(edited.subarray(0,3000),sha))
    assert.equal(part.nextOffset,3000)
    assert.ok(!part.name)
    await assert.rejects(r.attachWav(upload(edited.subarray(3000),sha,2998)))
    ack=await r.attachWav(upload(edited.subarray(3000),sha,3000))
    return {result:ack.name}
  }})
  await w.open(w.a)
  const task=await w.run({role:'audio'})
  assert.equal(task.status,'done',task.error)
  assert.equal(ack.sha256,digest(edited))
  assert.equal(ack.nextOffset,null)
  assert.equal(ack.temporaryPath,undefined)
  assert.equal(ack.name,'custom-'+digest(edited).slice(0,8)+'.wav')
  assert.equal(task.audio.length,1)
  assert.equal(task.audio[0].spec.durationMs,360)
  assert.equal(task.audio[0].peaks.length,96)
  assert.ok(!JSON.stringify(task).includes(edited.toString('base64').slice(0,96)))
  await assert.rejects(w.calls[0].attachWav(upload(edited)),/结束/)
  w.restart()
  assert.deepEqual(await play(w,task),edited)
  assert.deepEqual(readdirSync(w.a).sort(),['Assets','ProjectSettings','docs'])
  await w.open(w.b)
  await assert.rejects(w.send('audio.read',{id:task.id,path:w.b,index:0}))
})

test('rejects malformed, clipped, empty, forged or incomplete WAVs without publishing or touching disk',async t=>{
  const {wav}=synth(base)
  let checks=0
  const w=workspace(t,{run:async r=>{
    const bad=[{...upload(wav),path:'external.wav'},upload(wav,'0'.repeat(64)),
      {...upload(wav),base64:'@@@@'},upload(Buffer.concat([wav,Buffer.alloc(2)]))]
    for(const i of [0,4,8,12,16,20,22,24,28,32,34,36,40]){
      const copy=Buffer.from(wav)
      copy[i]^=1
      bad.push(upload(copy))
    }
    const silent=Buffer.from(wav);silent.fill(0,44)
    const clipped=Buffer.from(wav);clipped.writeInt16LE(-32768,68)
    bad.push(upload(silent),upload(clipped))
    for(const b of bad){await assert.rejects(r.attachWav(b));checks++}
    await r.attachWav(upload(wav.subarray(0,60),digest(wav)))
    return {result:'only partial data'}
  }})
  await w.open(w.a)
  const result=await w.run({role:'audio'})
  assert.equal(checks,19)
  assert.equal(result.status,'failed')
  assert.match(result.error,/WAV/)
  assert.equal(result.audio,undefined)
  await assert.rejects(play(w,result))
})

test('render, edit and raw import share one turn limit and cannot be used by discussion or non-audio roles',async t=>{
  const w=workspace(t,{run:async r=>{
    if(!r.renderSound)return {result:'讨论'}
    const {wav}=synth(base)
    await r.renderSound(base)
    const recipe={...tail,source:'current.wav.1'}
    for(const patch of [{source:'audio.wav.1'},{source:'other.wav.1'},{source:'current.wav.2'},
      {source:'C:/other.wav'},{startMs:359},{toneHz:25000},{toneDb10:300},{attackMs:0},
      {gainDb10:0,toneHz:0},{startMs:-1},{durationMs:900}]){
      await assert.rejects(r.refineSound({...recipe,...patch}))
    }
    await r.refineSound(recipe)
    for(const seed of [1,2])await r.attachWav(upload(synth({...base,seed}).wav))
    for(const fn of [()=>r.renderSound(base),()=>r.refineSound(recipe),()=>r.attachWav(upload(wav))])
      await assert.rejects(fn(),/4/)
    return {result:'四份'}
  }})
  await w.open(w.a)
  const task=await w.run({role:'audio'})
  assert.equal(task.status,'done',task.error)
  assert.equal(task.audio.length,4)
  const refined=task.audio[1]
  assert.equal(refined.refinement.sourceSha256,task.audio[0].sha256)
  assert.equal(refined.refinement.source,'current.wav.1')
  assert.deepEqual((await play(w,task,1)).subarray(0,44+144*96),synth(base).wav.subarray(0,44+144*96))
  await assert.rejects(w.calls[0].refineSound(tail),/结束/)
  await w.run({role:'audio',renderAudio:false})
  await w.run({role:'art'})
  for(const call of w.calls.slice(1)){
    assert.equal(call.refineSound,undefined)
    assert.equal(call.attachWav,undefined)
  }
})

test('explicit B refinement binds the selected older source and hands the lead both WAVs with auditable evidence',async t=>{
  const steps=['art','audio','code','test'].map(role=>({role,task:'交付 '+role,criterion:'核对 '+role,dependsOn:[]}))
  let round=0,result,review,editRequest
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'水晶',tasks:steps})}
    if(r.outputSchema?.properties.reviews){
      review=r
      return {result:JSON.stringify({summary:'本版汇总',reviews:[]})}
    }
    if(r.renderSound){
      round++
      if(round===1)await r.renderSound({...base,durationMs:480,seed:6281})
      await r.renderSound({...base,durationMs:round===1?360:390})
    }else if(r.refineSound){
      editRequest=r
      assert.equal(r.attachWav,undefined)
      await assert.rejects(r.refineSound({...tail,source:'audio.wav.1'}))
      await assert.rejects(r.refineSound({...tail,source:'current.wav.1'}))
      result=await r.refineSound(tail)
      return {result:result.name}
    }
    return {result:'已交付'}
  }})
  await w.open(w.a)
  const send=(a,p={})=>w.send(a,{path:w.a,...p})
  const state=await send('state')
  const grant=(d,tasks)=>({id:d.id,version:d.dispatch.version,tasks,approved:true,parallel:false,contextToken:state.context.token,
    revisions:Object.fromEntries(Object.entries(state.agents).map(([id,a])=>[id,a.revision]))})
  const draft=await w.done(await send('start',{role:'lead',plan:true,prompt:'水晶拾取'}))
  const orig=await w.done(await send('dispatch.approve',grant(draft,steps.map(s=>({...s,access:'read',...(s.role==='audio'&&{renderAudio:true})})))))
  const oldB=await play(w,orig,1)
  const redo=opts=>steps.map(({role})=>role==='audio'?{role,action:'revise',access:'read',feedback:'只修 B 尾音',renderAudio:true,clipIndex:1,...opts}:{role,action:'keep'})
  const v2=await w.done(await send('dispatch.rework',grant(orig,redo({}))))
  assert.equal(v2.status,'done')
  const input={sourceId:orig.audioSource,refineOnly:true}
  for(const patch of [{clipIndex:undefined},{refineOnly:'true'},{renderAudio:false},{clipIndex:5}]){
    await assert.rejects(send('dispatch.rework',grant(v2,redo({...input,...patch}))))
  }
  w.calls.length=0
  const v3=await w.done(await send('dispatch.rework',grant(v2,redo(input))))
  assert.equal(v3.status,'done',v3.error)
  assert.equal(v3.dispatch.edition,3)
  assert.equal(w.calls.length,2)
  assert.match(editRequest.prompt,/studio_refine_sfx/)
  assert.match(editRequest.prompt,/audio\.wav\.2/)
  assert.equal(result.temporaryPath,undefined)
  assert.equal(v3.audio.length,1)
  assert.equal(v3.audio[0].sha256,result.sha256)
  const bytes=await play(w,v3)
  const head=44+144*96
  assert.equal(digest(bytes),result.sha256)
  assert.equal(result.refinement.sourceSha256,digest(oldB))
  assert.equal(result.refinement.sourceTaskId,orig.audioSource)
  assert.equal(result.refinement.sourceIndex,1)
  assert.equal(result.refinement.preservedSamples,6912)
  const energy=wav=>{
    let sum=0
    for(let i=44;i<wav.length;i+=2)sum+=wav.readInt16LE(i)**2
    return sum
  }
  assert.equal(result.refinement.rmsDeltaDb,+(10*Math.log10(energy(bytes)/energy(oldB))).toFixed(3))
  assert.equal(bytes.length,oldB.length)
  assert.deepEqual(bytes.subarray(0,head),oldB.subarray(0,head))
  assert.notDeepEqual(bytes.subarray(head),oldB.subarray(head))
  assert.equal(bytes.readInt16LE(bytes.length-2),0)
  assert.ok(Math.abs(result.refinement.rmsDeltaDb)<0.06)
  assert.equal(result.peakDb,-6)
  assert.match(review.prompt,/audio\.original\.1/)
  for(const [id,wav] of [['audio.wav.1',bytes],['audio.original.1',oldB]]){
    const f=v3.handoff.items.find(x=>x.id===id)
    assert.equal(f.sha256,digest(wav))
    assert.equal(f.bytes,wav.length)
  }
  const accepted=await send('acceptance.get',{id:v3.id})
  assert.equal(accepted.verdict,'pending')
  assert.equal(accepted.automated.sounds[0].refinement.sourceSha256,digest(oldB))
  assert.deepEqual(await play(w,orig,1),oldB)
  assert.equal((await play(w,v2)).length,44+390*96)
  w.restart()
  assert.deepEqual(await play(w,v3),bytes)
  assert.deepEqual(await play(w,{id:v3.audioSource}),bytes)
})

test('a preset cannot hide an unfinished upload of the final edit',async t=>{
  const {wav}=synth(base)
  const w=workspace(t,{run:async r=>{
    await r.renderSound({...base,durationMs:390})
    await r.attachWav(upload(wav.subarray(0,500),digest(wav)))
    return {result:'精修后的文件已附上'}
  }})
  await w.open(w.a)
  const task=await w.run({role:'audio'})
  assert.equal(task.status,'failed')
  assert.match(task.error,/WAV.*未完成/)
  assert.equal(task.audio.length,1)
  await assert.rejects(play(w,task,1))
})
