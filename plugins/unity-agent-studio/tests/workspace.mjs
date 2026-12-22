import assert from 'node:assert/strict'
import { realpathSync, mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { createStudio } from '../lib/studio.mjs'

export function workspace(t, extra={}) {
  const temp=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'studio 16-'))
  const profile=join(temp.path,'profile')
  const project=name=>{
    const path=join(temp.path,name,'Unity')
    for (const part of ['Assets','ProjectSettings','docs']) mkdirSync(join(path,part),{recursive:true})
    writeFileSync(join(path,'ProjectSettings','ProjectVersion.txt'),'m_EditorVersion: 6000.3.24f1\n')
    return path
  }
  const a=project('甲'), b=project('乙'), calls=[]
  const services={
    catalog:async()=>({skills:[],models:[],mcp:[],warnings:[]}),check:async()=>({available:true}),probe:async()=>({matched:false}),
    inspect:async path=>({path,version:'6000.3.24f1',forceText:true,git:{branch:'feat/example',writable:true,files:[]}}),
    ...extra,
    run:async request=>{
      calls.push(request)
      return extra.run ? extra.run(request) : {result:'任务已交付'}
    }
  }
  let app=createStudio(profile,services)
  t.after(()=>{app.close();temp.remove()})
  const send=(...args)=>app.dispatch(...args)
  const done=async ({id})=>{
    for(let n=0;n<200&&app.isBusy();n++) await tick()
    assert.equal(app.isBusy(),false)
    return send('detail',{id})
  }
  return {a,b,profile,send,calls,done,
    open:path=>send('project',{path}),
    run:async options=>done(await send('start',{path:a,role:'art',prompt:'检查项目资源',...options})),
    restart(){app.close();app=createStudio(profile,services)}
  }
}
