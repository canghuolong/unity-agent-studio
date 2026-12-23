import {createHash} from 'node:crypto'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync,lstatSync} from 'node:fs'
import {join} from 'node:path'
import {presets,renderTool,validInput} from './studio-tools.mjs'
import {refineWav,wavReceiver} from './wav.mjs'

const rate=48000, tau=Math.PI*2
const tone=(phase)=>Math.sin(tau*phase)
const decay=x=>Math.exp(-x)
const clamp=x=>Math.max(0,Math.min(1,x))

// Original procedural one-shots. Seeded detuning, filtered noise, transients
// and pitched partials share one clock. No samples, web requests or encoders.
export function synth(spec) {
  if(!validInput(renderTool,spec))throw Error('音效参数无效，请检查预设、时长、音高、音量和变体。')
  const {preset,durationMs,pitch,level,seed}=spec
  let state=seed, bass=0, body=0, air=0, sweep=0, peak=0
  function noise(){
    state^=state<<13;state^=state>>>17;state^=state<<5
    return (state>>>0)/2147483648-1
  }
  noise()
  const tune=2**(pitch/12)*(1+noise()*.016)
  const color=.6+.24*noise()
  const seconds=durationMs/1000, count=durationMs*48
  const samples=new Float32Array(count)
  for(let i=0;i<count;i++){
    const t=i/rate, u=t/seconds, n=noise()
    bass+=(n-bass)*.018*tune
    body+=(n-body)*.091*tune
    air+=(n-air)*color
    const strike=(air-body)*decay(55*u)
    function note(start,hz,tail,harmonic=2) {
      const local=u-start
      if(local<0)return 0
      const ph=local*seconds*hz*tune
      const attack=clamp(local*seconds*600)
      return attack*decay(local*tail)*(tone(ph)+.21*decay(local*4)*tone(ph*harmonic)+.075*tone(ph*3.012))
    }
    let s=0
    switch(preset){
      case 'click':
        s=.6*note(0,1060,8)+.32*note(.045,740,9)+strike*.9
        break
      case 'confirm':
        s=note(0,659.25,7)+.94*note(.225,987.77,6)+.24*note(.265,1318.51,5)
        break
      case 'coin':
        s=.85*note(0,987.77,11,2.72)+note(.135,1318.51,5,2.71)+.26*note(.14,2637,9)+strike*.23
        break
      case 'magic':
        s=.56*note(0,523.25,4)+.57*note(.085,659.25,5)+.55*note(.17,783.99,5)+
          .53*note(.26,1046.5,5)+.23*note(.4,1567.98,6)+.13*note(.52,2093,7)+
          .12*(air-body)*Math.sin(Math.PI*u)**2
        break
      case 'jump':
        s=decay(2.8*u)*tone(tune*seconds*(280*u+480*u*u))+.28*note(.18,880,8)
        break
      case 'hit':
        s=Math.tanh((1.7*tone(tune*(73*t+2.9*(1-decay(78*t))))+
          2.7*body+strike*3.8)*decay(7*u))+.32*note(.019,159,9,2.56)
        break
      case 'whoosh': {
        const wave=Math.sin(Math.PI*u)**3
        sweep+=(n-sweep)*(.025+.42*wave)*tune
        s=wave*(sweep-bass+1.6*bass+.085*tone(tune*seconds*(255*u-95*u*u)))
        break
      }
      case 'explosion':
        s=Math.tanh(2.3*(7*bass+body+.56*strike)*decay(3.6*u))+
          .75*tone(tune*(39*t+5.1*(1-decay(23*t))))*decay(5*u)
        break
      case 'step':
        s=(body+1.45*bass+.17*air)*(.9*decay(15*u)+.54*decay(Math.abs(u-.28)*14))+
          .21*note(.01,115,14)+.1*note(.27,156,15)
        break
      case 'alert':
        s=note(0,880,8)+note(.39,699,8)+.11*note(.41,1398,10)
        break
    }
    const fade=Math.min(1,t*900,(count-1-i)/(rate*Math.min(.018,seconds*.16)))
    samples[i]=s*fade
    peak=Math.max(peak,Math.abs(samples[i]))
  }
  if(!Number.isFinite(peak)||peak<.0001)throw Error('音效合成失败，请调整参数')
  const wav=Buffer.alloc(44+count*2)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28)
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34)
  wav.write('data',36);wav.writeUInt32LE(count*2,40)
  const peaks=Array(96).fill(0)
  let energy=0
  for(let i=0;i<count;i++){
    const v=Math.round(samples[i]/peak*32767*level/100)
    wav.writeInt16LE(v,44+i*2)
    const bin=Math.floor(i/count*peaks.length)
    peaks[bin]=Math.max(peaks[bin],Math.round(Math.abs(v)*100/32767))
    energy+=v*v
  }
  const sha256=createHash('sha256').update(wav).digest('hex')
  const meta={spec,sha256,name:preset+'-'+sha256.slice(0,8)+'.wav',label:presets[preset][0],
    rate,bits:16,channels:1,bytes:wav.length,peaks,peakDb:Math.round(Math.log10(level/100)*200)/10,
    rmsDb:Math.round(Math.log10(Math.sqrt(energy/count)/32767)*200)/10}
  return {meta,wav}
}

// Only a confirmed writable audio turn receives paths to its own renders.
// The host never chooses a Unity destination or replaces a project asset.
export function temporarySounds(scratch){
  let folder,identity
  const files=[]
  return {
    provide(clip){
      if(!folder){
        folder=mkdtempSync(join(scratch,'sfx-'))
        identity=lstatSync(folder)
      }
      const file=join(folder,(files.length+1)+'-'+clip.meta.name)
      writeFileSync(file,clip.wav,{flag:'wx',mode:0o600})
      files.push(file)
      return file
    },
    close(){
      if(!folder)return
      const info=lstatSync(folder,{throwIfNoEntry:false})
      if(!info)return
      if(!info.isDirectory()||info.ino!==identity.ino||info.dev!==identity.dev)throw Error('临时目录已改变')
      for(const file of files){
        try{unlinkSync(file)}catch(error){if(error.code!=='ENOENT')throw error}
      }
      rmdirSync(folder)
    }
  }
}

// Only the audio task receives these closures. Sources are resolved from the
// authorized rework or the current turn, never from agent-provided task IDs.
export function audioTurn({task,previous,bank,clipIndex,refineOnly,active,temporary,persist}){
  const receive=wavReceiver()
  let pendingUpload=false,pendingEdit=false
  const references=new Map()
  if(previous?.role==='audio'&&previous.status==='done'&&previous.id===task.previousId&&previous.path===task.path){
    previous.audio?.forEach((item,i)=>{
      if(clipIndex===undefined||clipIndex===i)references.set('audio.wav.'+(i+1),i)
    })
  }
  if(refineOnly&&(!Number.isInteger(clipIndex)||references.size!==1))throw Error('缺少可核对的精修原件')
  function check(){
    if(!active())throw Error('任务已结束')
    if(task.audio?.length>=4)throw Error('最多生成 4 个音效')
  }
  function publish(clip){
    const temp=temporary?.provide(clip)
    const result=bank.attach(task,clip,persist)
    if(temp)result.temporaryPath=temp
    return result
  }
  const tools={
    refineSound:async spec=>{
      check()
      pendingEdit=true
      let owner=previous,index=references.get(spec?.source)
      if(index===undefined&&!refineOnly&&/^current\.wav\.[1-4]$/.test(spec?.source)){
        owner=task
        index=Number(spec.source.at(-1))-1
      }
      if(index===undefined)throw Error('仅可精修本轮已授权的音效')
      const original=bank.get(owner,index)
      const ack=publish(refineWav(spec,original,owner.id,index))
      pendingEdit=false
      return ack
    }
  }
  if(!refineOnly){
    tools.renderSound=async spec=>{check();return publish(synth(spec))}
    tools.attachWav=async input=>{
      check()
      pendingUpload=true
      const {clip,nextOffset}=receive(input)
      if(!clip)return {nextOffset}
      const ack=publish(clip)
      pendingUpload=false
      return {...ack,nextOffset}
    }
  }
  const sources=Array.from(references,([id,index])=>{
    const c=previous.audio[index]
    return id+'（'+c.name+'，'+c.spec.durationMs+' ms）'
  })
  const instructions=[
    refineOnly?'本轮只精修指定原 WAV。旧任务中要求调用 studio_render_sfx 的方式已被本轮替代，必须改用 studio_refine_sfx，原版由工作台保留，不能重新生成预设替代。':
      '本轮使用 studio_render_sfx 合成新音效，或用 studio_refine_sfx 精修原 WAV。合成预设 click、confirm、coin、magic、jump、hit、whoosh、explosion、step、alert。返回的 current.wav.N 也可作为本轮精修来源。自制的标准 PCM 文件可用 studio_attach_wav 按字节提交，未完成分段不算交付。',
    sources.length?'可用原 WAV 来源 '+sources.join('、')+'。用对应的 audio.wav.N 作为 source。':'',
    '精修参数 startMs 之前原样保留，toneDb10 和 gainDb10 单位为 0.1 dB，例如 -450 表示 -45 dBFS，gainDb10=0 保持底音不变。attackMs 必须小于剩余时长。精修工具直接对原始采样处理、测量、保存并返回文件名和 SHA-256。无需手抄音频数据或自行写文件。',
    '本轮须交付 1 至 4 份真实 WAV。只有工具返回文件名的 WAV 才会进入附件和版本对比，不得用内存试听、脚本、路径或文字替代。合成和精修均不向项目写入。请说明实际附件名与测量结果，听感留给用户验收。'
  ].filter(Boolean).join('\n')
  // A successful preview render must not mask a failed final edit or upload.
  function verify(){
    if(pendingUpload||pendingEdit)throw Error('WAV 精修或附件提交未完成，请核对文件和参数后重试。')
    if(!task.audio?.length)throw Error('未收到实际 WAV，请重试或使用本机音效合成。')
    if(refineOnly&&!task.audio.every(c=>c.refinement?.sourceSha256===previous.audio[clipIndex].sha256))
      throw Error('未取得基于指定 WAV 的精修附件')
    for(let i=0;i<task.audio.length;i++)bank.get(task,i)
  }
  return {tools,instructions,verify}
}

// Binary payloads stay out of task polling and agent prompts.
export function soundBank(db){
  db.exec('CREATE TABLE IF NOT EXISTS sounds(task TEXT NOT NULL, idx INTEGER NOT NULL, wav BLOB NOT NULL, PRIMARY KEY(task,idx))')
  const insert=db.prepare('INSERT INTO sounds(task,idx,wav) VALUES(?,?,?)')
  const read=db.prepare('SELECT wav FROM sounds WHERE task=? AND idx=?')
  return {
    preview(spec){
      const {meta,wav}=synth(spec)
      return {...meta,base64:wav.toString('base64')}
    },
    attach(t,clip,persist){
      const idx=t.audio?.length||0
      if(idx>=4)throw Error('每项任务最多生成 4 个音效')
      const {peaks,label,...result}=clip.meta
      db.exec('SAVEPOINT attach_sound')
      try{
        insert.run(t.id,idx,clip.wav)
        t.audio??=[]
        t.audio.push(clip.meta)
        persist?.(result)
        db.exec('RELEASE attach_sound')
      }catch(error){
        if(t.audio)t.audio.length=idx
        db.exec('ROLLBACK TO attach_sound; RELEASE attach_sound')
        throw error
      }
      return {...result,id:'current.wav.'+(idx+1)}
    },
    get(t,index){
      const meta=Number.isSafeInteger(index)&&t.audio?.[index]
      const wav=meta&&read.get(t.audioSource||t.id,index)?.wav
      if(!wav||createHash('sha256').update(wav).digest('hex')!==meta.sha256)throw Error('音效不存在或文件校验失败')
      return {...meta,base64:Buffer.from(wav).toString('base64')}
    }
  }
}
