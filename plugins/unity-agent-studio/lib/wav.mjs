import {createHash} from 'node:crypto'
import {validInput,attachWavTool,refineTool} from './studio-tools.mjs'

const rate=48000,header=44
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const db=ratio=>Number((20*Math.log10(ratio)).toFixed(3))
const envelope=x=>.5-.5*Math.cos(Math.PI*Math.min(1,Math.max(0,x)))

// Keep the same canonical layout as the synthesizer, player and handoff reader.
// Reject extra chunks, trailing payloads, odd samples and unbounded allocations.
function expectedBytes(b){
  if(b.length<header||b.toString('latin1',0,4)!=='RIFF'||b.toString('latin1',8,16)!=='WAVEfmt '||
    b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1||
    b.readUInt32LE(24)!==rate||b.readUInt32LE(28)!==rate*2||b.readUInt16LE(32)!==2||
    b.readUInt16LE(34)!==16||b.toString('latin1',36,40)!=='data')throw Error('仅支持标准 48 kHz 单声道 16 位 PCM WAV')
  const n=b.readUInt32LE(40)
  if(n<60*96||n>5000*96||n%2||b.readUInt32LE(4)!==36+n)throw Error('WAV 长度或头部无效')
  return header+n
}
function inspect(wav){
  if(expectedBytes(wav)!==wav.length)throw Error('WAV 长度不符')
  const samples=(wav.length-header)/2,peaks=Array(96).fill(0)
  let energy=0,peak=0
  for(let i=0;i<samples;i++){
    const v=wav.readInt16LE(header+i*2)
    const bin=Math.floor(i*peaks.length/samples)
    peaks[bin]=Math.max(peaks[bin],Math.round(Math.abs(v)*100/32768))
    peak=Math.max(peak,Math.abs(v))
    energy+=v*v
  }
  if(peak>=32767||!energy)throw Error('WAV 存在削波或为全静音')
  const meta={sha256:hash(wav),bytes:wav.length,rate,bits:16,channels:1,samples,peaks,
    peakDb:Number(db(peak/32768).toFixed(1)),peakDbFS:db(peak/32768),rmsDb:db(Math.sqrt(energy/samples)/32768),
    first:wav.readInt16LE(header),last:wav.readInt16LE(wav.length-2)}
  return {meta,energy}
}
function clip(wav,refinement){
  const {meta:measured}=inspect(wav)
  const name=(refinement?'refined-':'custom-')+measured.sha256.slice(0,8)+'.wav'
  const meta={...measured,name,label:refinement?'精修音效':'原始 WAV',spec:{durationMs:+(measured.samples/48).toFixed(3)}}
  if(refinement)meta.refinement=refinement
  return {meta,wav}
}

// A partial upload lives in this turn only. Only complete, hash-verified bytes
// can reach the sound bank. No local path or URL is ever accepted from a model.
export function wavReceiver(){
  let pending
  return input=>{
    if(!validInput(attachWavTool,input)||!/^[a-f0-9]{64}$/i.test(input.sha256))throw Error('无效的 WAV 片段')
    const {offset,base64}=input,sha256=input.sha256.toLowerCase()
    const bytes=Buffer.from(base64,'base64')
    if(!bytes.length||bytes.toString('base64')!==base64)throw Error('无效的 Base64')
    if(!offset)pending={sha256,offset:0,wav:Buffer.alloc(expectedBytes(bytes))}
    if(!pending||pending.offset!==offset||pending.sha256!==sha256||offset+bytes.length>pending.wav.length)
      throw Error('WAV 片段顺序、长度或校验值不符')
    bytes.copy(pending.wav,offset)
    pending.offset+=bytes.length
    if(pending.offset<pending.wav.length)return {nextOffset:pending.offset}
    const {wav}=pending
    pending=undefined
    if(hash(wav)!==sha256)throw Error('WAV 文件校验不符')
    return {clip:clip(wav),nextOffset:null}
  }
}

// The host resolves the source from a capability bound to this audio turn.
// Never resynthesize the attack, resample, or normalize the whole clip.
export function refineWav(input,original,sourceTaskId,sourceIndex){
  if(!validInput(refineTool,input))throw Error('精修参数无效')
  const {startMs,toneHz,toneDb10,attackMs,decayMs,gainDb10}=input
  const wav=Buffer.from(original.base64,'base64')
  const {meta:before,energy:total}=inspect(wav)
  if(before.sha256!==original.sha256)throw Error('精修来源校验失败')
  const start=startMs*48,attack=attackMs*48,span=before.samples-start
  if(span<=attack||(!toneHz&&!gainDb10))throw Error('请给渐入和尾音留出时间并提供有效修改')
  const gain=10**(gainDb10/200)-1,amplitude=toneHz?32768*10**(toneDb10/200):0
  const release=Math.min(576,span-attack)
  let peakDelta=0,changedSamples=0,energy=0,prior=0
  for(let n=0;n<span;n++){
    const pos=header+2*(n+start),base=wav.readInt16LE(pos)
    const rise=envelope(n/attack)
    const fade=envelope((span-1-n)/release)*Math.exp(-Math.max(0,n-attack)/(48*decayMs))
    const added=amplitude*Math.sin(2*Math.PI*toneHz*n/rate)*fade
    const sample=base+Math.round(rise*(base*gain+added))
    if(Math.abs(sample)>=32767)throw Error('精修音量过高，请降低增益')
    if(sample!==base)changedSamples++
    peakDelta=Math.max(peakDelta,Math.abs(sample-base))
    prior+=base*base
    energy+=sample*sample
    wav.writeInt16LE(sample,pos)
  }
  if(!changedSamples)throw Error('精修没有产生采样变化')
  const refinement={...input,sourceTaskId,sourceIndex,sourceSha256:before.sha256,sourceName:original.name,
    preservedSamples:start,changedSamples,peakDeltaDbFS:db(peakDelta/32768),
    tailDeltaDb:prior&&energy?db(Math.sqrt(energy/prior)):null,
    rmsDeltaDb:db(Math.sqrt((total-prior+energy)/total))}
  return clip(wav,refinement)
}
