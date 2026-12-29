import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {verifyEditor} from '../lib/editor-verification.mjs'
import {caseGoal,scenario,put,scope,script,symptom,version,testPath} from './quality-fixture.mjs'

export const newPath='Assets/Tests/EntryReopenTests.cs'
export const focus='Tea.EntryReopenTests.Reopen'
export const design={method:'TeaGate.Count',inputs:['1','0','1'],expected:'true',assertion:'AreEqual'}
export const patch={original:'clicks >= 0 ? 1 : 0',replacement:'clicks > 0 ? 1 : 0'}
export async function caseFixture(t,options={}){
  const git={repo:true,branch:'feat/tea',head:'c'.repeat(40),tracked:true,creatable:true}
  const starts=[],events=[],requests=[],cases=[{FullName:'Tea.Entry.DoubleClick(2)',Assembly:'Tea.Tests',Mode:'PlayMode'}]
  const original='public static class TeaGate { public static int Count(int clicks) => '+patch.original+'; }'
  const editor={list:cases,wait:async()=>{}}
  const services={
    inspect:async path=>{
      const files=[newPath,newPath+'.meta'].filter(name=>existsSync(join(path,name))).map(name=>'?? '+name)
      if(readFileSync(join(path,script),'utf8').includes('clicks > 0'))files.push(' M '+script)
      return {path,version,forceText:true,git:{root:path,dirty:!!files.length,files,writable:!files.length,...git}}
    },
    verifyEditor:req=>verifyEditor(req,editor)
  }
  const w=await scenario(t,{editor,implementation:original,art:options.art,knowledge:options.knowledge,services,proposal:async req=>{
    requests.push(req)
    const draft=!!req.outputSchema.properties.inputs
    events.push(draft?'design':'patch')
    const reply=await options.proposal?.(draft,req)
    return {result:JSON.stringify(reply??(draft?design:patch))}
  }})
  const read=(name=script)=>readFileSync(join(w.path,name),'utf8')
  const exists=name=>existsSync(join(w.path,name))
  put(w.path,testPath+'.meta','guid: '+'7'.repeat(32))
  const base=editor.call
  let loads=1
  editor.call=async(hit,group,verb,args,signal)=>{
    if(group==='editor'&&verb==='status')return {...await base(hit,group,verb,args,signal),codeLoadCount:loads}
    if(group==='console'&&verb==='status')return {groundTruth:{compiling:false,compilationFailed:loads===options.compile}}
    if(group==='asset'&&verb==='refresh'){
      events.push('refresh')
      loads++
      if(loads===2){
        if(!options.noMeta)put(w.path,newPath+'.meta','guid: '+'9'.repeat(32))
        if(!options.zero)cases.push({FullName:focus,Assembly:'Tea.Tests',Mode:'PlayMode'})
      }
      await options.refresh?.(loads)
      return {refreshed:true}
    }
    if(group==='test'&&verb==='run'){
      const filter=args.at(-1),index=starts.push(filter)
      events.push('run:'+filter)
      return {operation:{id:'unity-new-'+index}}
    }
    if(group==='test'&&verb==='status'&&args.length){
      const id=args.at(-1),index=Number(id.split('-').at(-1)),filter=starts[index-1]
      signal.throwIfAborted()
      const line=read(newPath).split('\n').findIndex(s=>s.includes('Assert.AreEqual'))+1
      const failed=index===1?!options.passed:index===options.failed
      const results=cases.filter(c=>c.FullName.includes(filter)).map(({FullName:fullName})=>({fullName,assembly:'Tea.Tests',
        status:failed?'Failed':'Passed',message:'  Expected: True\n  But was:  False\n',
        stackTrace:'  at '+fullName+' () in '+join(w.path,newPath)+':'+line}))
      const total=results.length
      const run={id,status:'completed',results,summary:{total,failed:failed?total:0,passed:failed?0:total,skipped:0,inconclusive:0}}
      await options.result?.(run,index)
      return run
    }
    return base(hit,group,verb,args,signal)
  }
  if(options.art)await w.send('acceptance.select',{id:w.id,version:w.first.version,confirmed:true,
    keys:w.first.delivery.suggested.map(p=>p.key)})
  const preview=async(extra={})=>w.preview({version:(await w.get()).version,caseGoal,symptom,...extra})
  const approve=async(plan,extra={})=>{
    const {planId,revision}=plan||await preview()
    return w.send('correction.approve',{id:w.id,planId,revision,confirmed:true,...extra})
  }
  const status=runId=>w.send('correction.get',{id:w.id,runId})
  const cancel=runId=>w.send('correction.cancel',{id:w.id,runId})
  async function until(runId,condition=r=>!r.active){
    let r
    const end=Date.now()+8000
    do{
      await tick()
      r=await status(runId)
      if(condition(r))return r
      if(!r.active)break
    }while(Date.now()<end)
    assert.fail('unexpected test-first status '+JSON.stringify(r))
  }
  return {...w,original,read,exists,events,starts,requests,git,preview,approve,status,cancel,until,cases,
    tests:[{mode:scope.mode,filter:focus},scope]}
}
