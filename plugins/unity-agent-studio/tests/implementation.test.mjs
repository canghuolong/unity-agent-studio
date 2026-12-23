import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdirSync,mkdtempDisposableSync,realpathSync,renameSync,rmdirSync,symlinkSync,truncateSync,unlinkSync,writeFileSync} from 'node:fs'
import {baseline,finishImplementation,checkImplementation} from '../lib/implementation.mjs'

const target=(action,path,absent)=>({role:'code',action,path,absent})
function project(t,targets){
  const dir=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'studio-disk-'))
  t.after(()=>dir.remove())
  const root=dir.path,path=join(root,'Unity')
  const task={id:'worker',parent:'batch',round:3,path,role:'code',goal:{kind:'implementation',targets}}
  const file=name=>name.startsWith('repo:')?join(root,name.slice(5)):join(path,name)
  function put(name,text='contents'){
    mkdirSync(dirname(file(name)),{recursive:true})
    writeFileSync(file(name),text)
  }
  function asset(name,text){
    put(name,text)
    put(name+'.meta','guid: '+name)
  }
  function git(...args){
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
    execFileSync('git',['-C',root,...args],{env,windowsHide:true})
  }
  mkdirSync(file('Assets'),{recursive:true})
  return {task,git,file,put,asset}
}

test('disk baseline compares dirty, staged and untracked contents, ignoring reverted changes, caches and unrelated documentation',t=>{
  const {task,git,file,put}=project(t,[target('modify','Tools/Game')])
  git('init','-q','-b','feat/example')
  put('Tools/Game/dirty.js','staged')
  put('Tools/Game/pending.js','staged')
  git('add','--','Unity/Tools/Game/dirty.js','Unity/Tools/Game/pending.js')
  put('Tools/Game/dirty.js','unsaved')
  put('Tools/Game/new.js','untracked')
  put('Tools/Game/again.js','old')
  const before=baseline(task)
  put('Tools/Game/again.js','edited')
  put('Tools/Game/again.js','old')
  put('Tools/Game/Temp/noise.js')
  put('Tools/Game/README.md')
  put('Tools/Game/summary.txt')
  put('Tools/Game/build.log')
  put('repo:Tools/Other.js')
  const empty=finishImplementation(task,before)
  assert.deepEqual(empty.changes,[])
  assert.equal(empty.insufficient,false)
  assert.ok(empty.gaps.length)
  execFileSync(process.execPath,['-e',"require('node:fs').writeFileSync(process.argv[1],'staged')",file('Tools/Game/dirty.js')],{windowsHide:true})
  put('Tools/Game/new.js','edited')
  const result=finishImplementation(task,before)
  assert.deepEqual(result.changes.map(c=>[c.path,c.type]),[['Tools/Game/dirty.js','modify'],['Tools/Game/new.js','modify']])
  assert.equal(result.changes[0].before.exists,true)
  assert.notEqual(result.changes[0].before.hash,result.changes[0].after.hash)
  assert.deepEqual(result.gaps,[])
  assert.doesNotMatch(JSON.stringify(result),/unsaved|untracked/)
})

test('module removal checks all files, folder meta, entry references, retained assets and explicitly approved Git-root tools',t=>{
  const module='Assets/Game/Modules/Puzzle2048',entry='Assets/Tea.cs',shared='Assets/Shared.cs',tool='repo:Tools/2048.js'
  const {task,git,file,put,asset}=project(t,[target('delete',module),target('modify',entry,'Puzzle2048'),
    target('delete',tool),{...target('preserve',shared),role:'art'}, {...target('add','Assets/Art.png'),role:'art'}])
  git('init','-q','-b','feat/example')
  put(module+'.meta')
  for(let i=0;i<68;i++)asset(module+'/'+i+'.cs','class Module'+i+' {}')
  asset(entry,'Register(Tea); Register(Puzzle2048);')
  asset(shared,'class Shared {}')
  put(tool)
  const before=baseline(task)
  unlinkSync(file(module+'/0.cs'))
  assert.match(finishImplementation(task,before).gaps.join(' '),/Puzzle2048/)
  for(let i=0;i<68;i++){
    if(i)unlinkSync(file(module+'/'+i+'.cs'))
    unlinkSync(file(module+'/'+i+'.cs.meta'))
  }
  rmdirSync(file(module))
  unlinkSync(file(tool))
  put(entry,'Register(Tea); Register(Puzzle2048); // edited')
  const partial=finishImplementation(task,before)
  assert.match(partial.gaps.join(' '),/Puzzle2048\.meta/)
  assert.match(partial.gaps.join(' '),/Tea\.cs/)
  unlinkSync(file(module+'.meta'))
  put(entry,'Register(Tea);')
  const result=JSON.parse(JSON.stringify(finishImplementation(task,before)))
  assert.equal(result.insufficient,false)
  assert.deepEqual(result.gaps,[])
  assert.equal(result.changes.length,139)
  const removal=result.changes.find(c=>c.path===module+'/67.cs')
  assert.equal(removal.before.exists,true)
  assert.equal(removal.after.exists,false)
  assert.equal(removal.mate,module+'/67.cs.meta')
  assert.equal(result.changes.find(c=>c.path===tool).type,'delete')
  assert.equal(checkImplementation(task,result).stale,false)
  put('repo:README.md','unrelated')
  assert.equal(checkImplementation(task,result).stale,false)
  put(shared,'class Replaced {}')
  assert.equal(checkImplementation(task,result).stale,true)
  assert.match(finishImplementation(task,before).gaps.join(' '),/Shared\.cs/)
  put(shared,'class Shared {}')
  asset(module+'/68.cs')
  assert.equal(checkImplementation(task,result).stale,true)
})

test('same-content moves retain source and destination and a missing .meta cannot pass',t=>{
  const {task,file,asset}=project(t,[target('delete','Assets/A.cs'),target('add','Assets/B.cs')])
  asset('Assets/A.cs','source')
  const before=baseline(task)
  renameSync(file('Assets/A.cs'),file('Assets/B.cs'))
  assert.match(finishImplementation(task,before).gaps.join(' '),/\.meta/)
  renameSync(file('Assets/A.cs.meta'),file('Assets/B.cs.meta'))
  const result=finishImplementation(task,before)
  assert.deepEqual(result.gaps,[])
  assert.deepEqual(result.changes.map(c=>[c.type,c.from,c.path]),[
    ['rename','Assets/A.cs','Assets/B.cs'],['rename','Assets/A.cs.meta','Assets/B.cs.meta']])
})

test('preexisting absence is separate from a missing, wrong-task or unreadable baseline',t=>{
  const {task,file,put}=project(t,[target('delete','Assets/Missing.cs')])
  const before=baseline(task)
  assert.equal(finishImplementation(task,before).unnecessary,true)
  assert.equal(finishImplementation(task,null).insufficient,true)
  assert.equal(finishImplementation({...task,id:'different'},before).insufficient,true)
  assert.equal(checkImplementation(task,null).insufficient,true)
  put('Assets/Missing.cs')
  truncateSync(file('Assets/Missing.cs'),17*1024*1024)
  const result=finishImplementation(task,before)
  assert.equal(result.insufficient,true)
  assert.equal(result.unnecessary,false)
  assert.ok(result.gaps.length)
})

test('paths cannot traverse out of scope or follow a junction and unreadable scopes never count as zero changes',t=>{
  const {task,file,put}=project(t,[target('delete','Assets/Linked')])
  put('repo:Private/secret.cs','NEVER LOG THIS')
  symlinkSync(file('repo:Private'),file('Assets/Linked'),'junction')
  for(const path of ['Assets/Linked','Assets/Linked/secret.cs','Assets/../../Private/secret.cs','repo:../Private/secret.cs']){
    task.goal.targets=[target('delete',path)]
    const result=finishImplementation(task,baseline(task))
    assert.equal(result.insufficient,true,path)
    assert.equal(result.unnecessary,false)
    assert.doesNotMatch(JSON.stringify(result),/NEVER LOG THIS/)
  }
})

test('changing the Git root or losing part of a persisted baseline cannot fabricate changes',t=>{
  const {task,file,put}=project(t,[target('modify','repo:Tools/build.js')])
  mkdirSync(file('repo:.git'))
  mkdirSync(file('.git'))
  put('Tools/build.js','project')
  put('repo:Tools/build.js','outside')
  const before=JSON.parse(JSON.stringify(baseline(task)))
  assert.equal(finishImplementation(task,before).insufficient,false)
  assert.equal(finishImplementation(task,{...before,entries:{}}).insufficient,true)
  rmdirSync(file('.git'))
  assert.equal(finishImplementation(task,before).insufficient,true)
})

test('unreadable entry text cannot prove a registration was removed',t=>{
  const {task,asset,put}=project(t,[target('modify','Assets/Entry.cs','Puzzle2048')])
  asset('Assets/Entry.cs','Register(Puzzle2048);')
  const before=baseline(task)
  put('Assets/Entry.cs',Buffer.from('Register(Puzzle2048);','utf16le'))
  assert.match(finishImplementation(task,before).gaps.join(' '),/Entry\.cs/)
})

test('an asset requires a real .meta file and a preserved directory also protects child metadata',t=>{
  const {task,asset,file,put}=project(t,[target('add','Assets/New.cs'),target('preserve','Assets/Core')])
  asset('Assets/Core/Shared.cs','class Shared {}')
  const before=baseline(task)
  put('Assets/New.cs')
  mkdirSync(file('Assets/New.cs.meta'))
  assert.match(finishImplementation(task,before).gaps.join(' '),/\.meta/)
  rmdirSync(file('Assets/New.cs.meta'))
  put('Assets/New.cs.meta')
  put('Assets/Core/Shared.cs.meta','guid: changed')
  assert.match(finishImplementation(task,before).gaps.join(' '),/Core/)
})

test('a directory named like a source file is outside ordinary write permission even before execution',t=>{
  const {task,put}=project(t,[target('modify','Assets/Dir.cs')])
  task.writable=true
  task.profile={access:'write'}
  put('Assets/Dir.cs/Scene.unity')
  const before=baseline(task)
  assert.equal(before.insufficient,true)
  assert.match(before.gaps.join(' '),/普通写入/)
})

test('changes in a protected subdirectory do not count towards the broader implementation target',t=>{
  const {task,asset,put}=project(t,[target('modify','Assets/Game'),target('preserve','Assets/Game/Shared')])
  asset('Assets/Game/Shared/Old.cs','class Old {}')
  const before=baseline(task)
  put('Assets/Game/Shared/Old.cs','class New {}')
  const result=finishImplementation(task,before)
  assert.deepEqual(result.changes,[])
  assert.equal(result.violations[0].path,'Assets/Game/Shared/Old.cs')
  assert.match(result.gaps.join(' '),/保留/)
  assert.match(result.gaps.join(' '),/未按要求修改/)
})

test('a metadata-only edit cannot satisfy an already absent text check',t=>{
  const {task,asset,put}=project(t,[target('modify','Assets/Menu.cs','Puzzle2048')])
  asset('Assets/Menu.cs','Tea')
  const before=baseline(task)
  put('Assets/Menu.cs.meta','guid: changed-only')
  assert.ok(finishImplementation(task,before).gaps.length)
})

test('new asset directories require their own metadata even when every new child is paired',t=>{
  const {task,asset,put}=project(t,[target('add','Assets/Buttons')])
  const before=baseline(task)
  asset('Assets/Buttons/Tea.cs')
  assert.match(finishImplementation(task,before).gaps.join(' '),/Buttons\.meta/)
  put('Assets/Buttons.meta','guid: buttons')
  assert.deepEqual(finishImplementation(task,before).gaps,[])
})

test('the same tool cannot be credited twice through repository and project aliases',t=>{
  const {task,file,put}=project(t,[target('modify','Tools/Run.js'),target('modify','repo:Tools/Run.js')])
  mkdirSync(file('.git'))
  put('Tools/Run.js','before')
  assert.equal(baseline(task).insufficient,true)
})

test('a removed Unity root cannot count as scoped module deletion',t=>{
  const {task,file,asset}=project(t,[target('delete','Assets/A.cs')])
  asset('Assets/A.cs')
  const before=baseline(task)
  renameSync(file('Assets'),file('MissingAssets'))
  assert.equal(finishImplementation(task,before).insufficient,true)
})

test('an unrelated edit to a file which was already clean is not proof of removing a registration',t=>{
  const {task,asset,put}=project(t,[target('delete','Assets/OldGame'),target('modify','Assets/Menu.cs','OldGame')])
  asset('Assets/Menu.cs','Register(Tea);')
  const before=baseline(task)
  put('Assets/Menu.cs','Register(Tea); // no registration removed')
  const result=finishImplementation(task,before)
  assert.match(result.gaps.join(' '),/Menu\.cs/)
})

test('a file blocking a parent directory does not establish that the nested target is absent',t=>{
  const {task,file,asset,put}=project(t,[target('delete','Assets/Game/A.cs')])
  asset('Assets/Game/A.cs')
  const before=baseline(task)
  renameSync(file('Assets/Game'),file('Assets/Other'))
  put('Assets/Game','file instead of a directory')
  assert.equal(finishImplementation(task,before).insufficient,true)
})

test('an explicitly preserved GUID allows its separately approved source file to change',t=>{
  const {task,asset,put}=project(t,[target('modify','Assets/Menu.cs'),target('preserve','Assets/Menu.cs.meta')])
  asset('Assets/Menu.cs','Tea')
  const before=baseline(task)
  put('Assets/Menu.cs','TeaHouse')
  const result=finishImplementation(task,before)
  assert.deepEqual(result.gaps,[])
  assert.deepEqual(result.changes.map(c=>c.path),['Assets/Menu.cs'])
})
