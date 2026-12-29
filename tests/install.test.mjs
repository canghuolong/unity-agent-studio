import test from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {install, version, marketplace, pluginId, github} from '../scripts/install.mjs'

function fixture({source,old,enabled=true,login=true,wrongResult=false}={}) {
  const root=resolve('工作台 示例')
  const calls=[]
  let location=source, current=old
  function cli(args) {
    const command=args.join(' ')
    calls.push(command)
    if(command==='--version')return 'codex-cli 0.179.0'
    if(command==='login status'){
      if(!login)throw Error('not signed in')
      return ''
    }
    if(command==='plugin marketplace list --json')return JSON.stringify({marketplaces:!location?[]:[
      location.startsWith('https:')?{name:marketplace,marketplaceSource:{sourceType:'git',source:location}}:{name:marketplace,root:location}
    ]})
    if(command==='plugin list --marketplace '+marketplace+' --json')return JSON.stringify({
      installed:current?[{pluginId,version:current,installed:true,enabled,marketplaceSource:{
        sourceType:location.startsWith('https:')?'git':'local',source:location}}]:[]
    })
    if(command.startsWith('plugin marketplace add '))location=args[3]==='canghuolong/unity-agent-studio'?github:args[3]
    else if(command==='plugin add '+pluginId+' --json')current=wrongResult?'0.0.1':version
    else if(command!=='plugin marketplace upgrade '+marketplace+' --json')throw Error('unexpected command '+command)
    return '{}'
  }
  return {run:opts=>install({root,cli,...opts}),root,writes:()=>calls.filter(s=>s.includes(' add ')||s.includes(' upgrade '))}
}

test('one installer registers GitHub or a local ZIP, verifies the result, and is idempotent',()=>{
  for (const remote of [false,true]) {
    const f=fixture()
    const result=f.run({remote})
    assert.equal(result.version,'2.9.0')
    assert.equal(result.action,'installed')
    assert.equal(result.source,remote?github:f.root)
    assert.deepEqual(f.writes(),['plugin marketplace add '+(remote?'canghuolong/unity-agent-studio':f.root)+' --json','plugin add '+pluginId+' --json'])
    assert.equal(f.run({remote}).action,'current')
    assert.equal(f.writes().length,2)
  }
})

test('upgrade refreshes only the known Git source, and never downgrades, enables or replaces another origin',()=>{
  for(const old of ['1.5.0','1.6.0','1.6.1','1.6.2','1.7.0','1.8.0','1.8.1','1.9.0','2.0.0','2.6.0','2.7.0','2.7.1','2.7.2','2.8.0','2.8.1']){
    const f=fixture({source:github,old})
    assert.equal(f.run({remote:true}).action,'updated')
    assert.deepEqual(f.writes(),['plugin marketplace upgrade '+marketplace+' --json','plugin add '+pluginId+' --json'])
  }
  for (const setup of [
    {source:github+'.invalid'}, {source:'https://example.com/unity-agent-studio.git'},
    {source:resolve('another')}, {source:github,old:(Number(version.split('.')[0])+1)+'.0.0'}, {source:github,old:'1.4.1',enabled:false}
  ]) {
    const blocked=fixture(setup)
    assert.throws(()=>blocked.run({remote:true}),/来源|版本|停用/)
    assert.deepEqual(blocked.writes(),[])
  }
})

test('check mode never writes, missing login is distinct from missing installation, and wrong version fails verification',()=>{
  const f=fixture({login:false})
  const info=f.run({remote:true,check:true})
  assert.equal(info.authenticated,false)
  assert.equal(info.action,'check')
  assert.equal(info.installed,false)
  assert.deepEqual(f.writes(),[])
  assert.equal(f.run({remote:true}).authenticated,false)
  const other=fixture({wrongResult:true})
  assert.throws(()=>other.run({remote:true}),/安装验证/)
})
