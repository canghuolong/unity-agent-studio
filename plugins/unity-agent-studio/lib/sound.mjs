import {createHash} from 'node:crypto'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync,lstatSync} from 'node:fs'
import {join} from 'node:path'
import {presets,renderTool,validInput} from './studio-tools.mjs'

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
    attach(t,clip){
      t.audio??=[]
      if(t.audio.length>=4)throw Error('每项任务最多生成 4 个音效')
      insert.run(t.id,t.audio.length,clip.wav)
      t.audio.push(clip.meta)
      const {name,sha256,bytes,rate,peakDb,spec}=clip.meta
      return {name,sha256,bytes,rate,peakDb,spec}
    },
    get(t,index){
      const meta=Number.isSafeInteger(index)&&t.audio?.[index]
      const wav=meta&&read.get(t.audioSource||t.id,index)?.wav
      if(!wav||createHash('sha256').update(wav).digest('hex')!==meta.sha256)throw Error('音效不存在或文件校验失败')
      return {...meta,base64:Buffer.from(wav).toString('base64')}
    }
  }
}
