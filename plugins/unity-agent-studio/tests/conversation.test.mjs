import test from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const roles=['lead','design','code','art','audio','test','review']
const question=(question,options=[])=>({header:'需要选择',question,options:options.map(label=>({label,description:''}))})
const start=(w,role,prompt,rest={})=>w.send('start',{path:w.a,role,prompt,renderAudio:false,...rest})
const detail=(w,job)=>w.send('detail',{path:w.a,id:job.id})
const reply=(w,task,answers)=>w.send('reply',{id:task.id,path:w.a,requestId:task.question?.id,answers})
const steer=(w,job,message,revision=0)=>w.send('steer',{path:w.a,id:job.id,message,revision})
const contents=t=>t.dialogue.map(m=>m.text).join(' ')

test('all seven roles can wait and answer twice without starting another task or losing the turn',async t=>{
  const w=workspace(t,{run:async req=>{
    assert.ok(req.instructions.includes('studio_ask_user'))
    const [color]=await req.askUser([question('颜色？',['红','绿'])],req.signal)
    const [size,outline]=await req.askUser([question('像素？'),question('描边？')],req.signal)
    return {result:[color,size,outline].join('/')}
  }})
  await w.open(w.a)
  for(const role of roles){
    const job=await start(w,role,'设计 '+role)
    await tick()
    const first=await detail(w,job)
    assert.equal(first.status,'running')
    assert.equal(first.question.items[0].options[1].label,'绿')
    const state=await w.send('state')
    const brief=state.tasks.find(s=>s.id===job.id)
    assert.equal(brief.awaitingReply,true)
    assert.ok(!JSON.stringify(state).includes('颜色？'))
    await reply(w,first,['绿'])
    await tick()
    const second=await detail(w,job)
    assert.notEqual(first.question.id,second.question.id)
    await assert.rejects(reply(w,first,['red']),/问题|过期/)
    await reply(w,second,['64','无'])
    const done=await w.done(job)
    assert.equal(done.id,first.id)
    assert.equal(done.question,undefined)
    assert.equal(done.result,'绿/64/无')
    assert.match(contents(done),/颜色？.*绿.*像素？.*64/s)
    assert.equal(done.verdict,'pending')
  }
  assert.equal(w.calls.length,7)
  assert.equal((await w.send('state')).tasks.length,7)
})

test('a pending answer is scoped, validated, one-shot and cannot change access',async t=>{
  const w=workspace(t,{run:async req=>({result:(await req.askUser([question('继续？')],req.signal))[0]})})
  await w.open(w.a)
  const a=await start(w,'art','仅美术'),b=await start(w,'audio','仅音效')
  await tick()
  const art=await detail(w,a),sound=await detail(w,b)
  assert.ok(art.question&&sound.question)
  await assert.rejects(w.open(w.b),/等待/)
  await assert.rejects(start(w,'art','另一个'),/角色/)
  await assert.rejects(w.send('reply',{id:a.id,path:w.b,requestId:art.question.id,answers:['红']}),/项目/)
  await assert.rejects(reply(w,{...art,id:b.id},['红']),/问题/)
  for(const answers of [[],[''],[' ',2],['a','b'],[{}],['x'.repeat(6001)],['a\u0000b'],'xyz'])
    await assert.rejects(reply(w,art,answers),/回复/)
  await assert.rejects(steer(w,art,'跳过'),/问题|回复/)
  const both=await Promise.allSettled([reply(w,art,['草地']),reply(w,art,['水面'])])
  assert.equal(both.filter(r=>r.status==='fulfilled').length,1)
  assert.equal((await detail(w,b)).question.id,sound.question.id)
  await w.send('reply',{path:w.a,id:sound.id,requestId:sound.question.id,answers:['短音'],fullAccess:true})
  assert.equal((await w.done(b)).result,'短音')
  assert.equal((await detail(w,a)).result,'草地')
  assert.ok(w.calls.every(r=>!r.fullAccess&&!r.writable))
  await assert.rejects(reply(w,sound,['再一次']),/结束|问题/)
  w.restart()
  assert.match(contents(await detail(w,b)),/短音/)
  assert.doesNotMatch(contents(await detail(w,a)),/短音/)
})

test('stopping a waiting role does not answer it or stop another waiting role',async t=>{
  const w=workspace(t,{run:async r=>({result:(await r.askUser([question('选哪个？')],r.signal))[0]})})
  await w.open(w.a)
  const a=await start(w,'test','测试'),b=await start(w,'review','审查')
  await tick()
  const qa=await detail(w,a),qb=await detail(w,b)
  assert.ok(qa.question&&qb.question)
  await w.send('stop',a)
  await tick()
  const stopped=await detail(w,a)
  assert.equal(stopped.status,'stopped')
  assert.ok(!stopped.question)
  await assert.rejects(reply(w,qa,['不送达']),/结束|问题/)
  await reply(w,qb,['乙'])
  assert.equal((await w.done(b)).result,'乙')
  const c=await start(w,'test','改选甲',{continueFrom:a.id})
  await tick()
  assert.match(w.calls.at(-1).prompt,/选哪个/)
  await reply(w,await detail(w,c),['甲'])
  await w.done(c)
})

test('live messages are only stored when acknowledged, with stale tabs and duplicates rejected',async t=>{
  const end=Promise.withResolvers(),ack=Promise.withResolvers(),sent=[]
  t.after(()=>{end.resolve();ack.resolve()})
  const w=workspace(t,{run:async r=>{
    r.onEvent({type:'log',text:'还有补充吗？',commentary:true})
    r.onSteer(async text=>{if(text==='拒绝')throw Error('发送失败');sent.push(text);await ack.promise})
    await end.promise
    return {result:'已收到'}
  }})
  await w.open(w.a)
  const job=await start(w,'art','走查')
  await tick()
  assert.ok((await detail(w,job)).canSteer)
  await assert.rejects(steer(w,job,'拒绝'),/失败/)
  await assert.rejects(steer(w,job,' '),/回复|补充/)
  const first=steer(w,job,'自定义补充')
  await assert.rejects(steer(w,job,'再次发送'),/发送|更新/)
  ack.resolve()
  await first
  await assert.rejects(steer(w,job,'旧窗口'),/更新|过期/)
  end.resolve()
  const result=await w.done(job)
  assert.deepEqual(sent,['自定义补充'])
  assert.match(contents(result),/还有补充吗？.*自定义补充/s)
  assert.ok(!result.canSteer)
  await assert.rejects(steer(w,job,'完成后'),/结束|完成/)
})

test('follow-ups replay only this task chain, keep prior deliverables and never inherit grants',async t=>{
  const w=workspace(t,{run:async r=>{
    if(r.prompt.endsWith('首轮要求')){
      const [x]=await r.askUser([question('主色调？')],r.signal)
      r.onEvent({type:'diff',diff:'不可重放的原始补丁'})
      return {result:'我会按这个色调设计 '+x}
    }
    return {result:'回答 '+r.prompt.split('\n').at(-1)}
  }})
  await w.open(w.a)
  const path=w.a,scope='project',role='art'
  const art=(await w.send('agents',{path,scope})).profiles.art
  const full=await w.send('agent.save',{path,scope,role,revision:art.revision,config:{...art,access:'full'}})
  const a=await start(w,role,'首轮要求',{writable:true,fullAccess:true,branch:'feat/example',revisions:{art:full.profile.revision}})
  await tick()
  const active=await detail(w,a)
  await assert.rejects(start(w,role,'未完成',{continueFrom:a.id}),/结束|忙|进行/)
  assert.ok(active.question)
  await reply(w,active,['靛蓝'])
  const first=await w.done(a)
  assert.equal(first.status,'done')
  const stray=await start(w,'art','另一个独立任务')
  await w.done(stray)
  assert.doesNotMatch(w.calls.at(-1).prompt,/靛蓝/)
  const b=await start(w,'art','补充光影',{continueFrom:a.id})
  const second=await w.done(b)
  assert.equal(second.previousId,a.id)
  assert.equal(second.round,2)
  assert.equal(second.conversationId,a.id)
  assert.equal(second.writable,false)
  const call=w.calls.at(-1)
  assert.ok(!call.fullAccess)
  assert.match(call.prompt,/首轮要求.*主色调.*靛蓝.*我会按这个色调设计.*补充光影/s)
  assert.doesNotMatch(call.prompt,/另一个独立任务|不可重放的原始补丁/)
  assert.doesNotMatch(call.instructions,/靛蓝/)
  assert.equal((await detail(w,a)).result,first.result)
  w.restart()
  const c=await start(w,'art','第三个问题',{continueFrom:b.id})
  const third=await w.done(c)
  assert.equal(third.round,3)
  assert.equal(third.conversationId,a.id)
  assert.match(w.calls.at(-1).prompt,/靛蓝.*回答 补充光影.*第三个问题/s)
  assert.deepEqual(third.previousTurns.map(t=>t.id),[a.id,b.id])
  assert.ok(!JSON.stringify((await w.send('state')).tasks).includes('靛蓝'))
  const fresh=await start(w,'art','新对话')
  await w.done(fresh)
  assert.doesNotMatch(w.calls.at(-1).prompt,/靛蓝|补充光影|第三个问题/)
})
test('continuation refuses cross-project and cross-agent history, local synthesis, team fan-out and isolated scope',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const a=await start(w,'lead','仅供主控')
  await w.done(a)
  const c={continueFrom:a.id}
  await assert.rejects(start(w,'review','串线',c),/角色|对话/)
  await assert.rejects(start(w,'lead','外发',{...c,team:true}),/团队|单人|对话/)
  await assert.rejects(start(w,'lead','伪造',{continueFrom:'missing'}),/任务|对话/)
  const clip=await w.send('audio.render',{path:w.a,spec:{preset:'coin',seed:18,pitch:0,level:65,durationMs:310}})
  await assert.rejects(start(w,'audio','重放',{continueFrom:clip.id}),/本机|对话/)
  const scope='project',path=w.a
  const lead=(await w.send('agents',{scope,path})).profiles.lead
  await w.send('agent.save',{scope,path,role:'lead',revision:lead.revision,config:{...lead,access:'isolated'}})
  await assert.rejects(start(w,'lead','独立目录',c),/独立目录|范围/)
  await w.open(w.b)
  await assert.rejects(w.send('start',{path:w.b,role:'lead',prompt:'其他项目',...c}),/项目|任务/)
  assert.equal(w.calls.length,1)
})
test('a team child waits in its own task, the next stage receives its output only after reply',async t=>{
  const w=workspace(t,{run:async r=>{
    if(r.instructions.includes('团队的美术 Agent')){
      const [x]=await r.askUser([question('选图？')],r.signal)
      return {result:'美术采用'+x}
    }
    return {result:'阶段完成'}
  }})
  await w.open(w.a)
  const lead=await start(w,'lead','安排团队',{team:true})
  await tick()
  const tasks=(await w.send('state')).tasks
  const child=tasks.find(t=>t.role==='art')
  assert.ok(child.awaitingReply)
  assert.equal(child.parent,lead.id)
  assert.equal(w.calls.length,3)
  const q=await detail(w,child)
  await assert.rejects(reply(w,{...q,id:lead.id},['串线']),/问题/)
  await reply(w,q,['图甲'])
  assert.equal((await w.done(lead)).status,'done')
  assert.equal(w.calls.length,7)
  assert.match(w.calls[3].prompt,/美术采用图甲/)
  assert.ok(!w.calls.some(r=>r.writable))
})
test('a follow-up bounds long histories while keeping recent text, the first goal and an accessible source',async t=>{
  const w=workspace(t,{run:async r=>({result:'长记录'.repeat(27000)+' 重要结尾'})})
  await w.open(w.a)
  const a=await start(w,'test','初始目标')
  await w.done(a)
  const b=await start(w,'test','再次检查',{continueFrom:a.id})
  const second=await w.done(b)
  assert.ok(w.calls.at(-1).prompt.length<45000)
  assert.match(w.calls.at(-1).prompt,/初始目标.*重要结尾.*再次检查/s)
  assert.ok(second.historyTruncated)
  assert.equal(second.previousTurns[0].id,a.id)
  assert.ok((await detail(w,a)).result.length>70000)
})

test('interruption clears a stale question but leaves its text available for a manual follow-up',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const a=await start(w,'lead','整理设计')
  const saved=await w.done(a)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{
    db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify({...saved,status:'running',result:'',
      question:{id:'expired',items:[question('选什么配色？')]},
      dialogue:[{role:'assistant',text:'选什么配色？',at:Date.now()}]}),a.id)
  }finally{db.close()}
  w.restart()
  const after=await detail(w,a)
  assert.equal(after.status,'stopped')
  assert.equal(after.question,undefined)
  await assert.rejects(w.send('reply',{id:a.id,path:w.a,requestId:'expired',answers:['蓝色']}),/结束/)
  assert.equal(w.calls.length,1)
  await w.done(await start(w,'lead','蓝色',{continueFrom:a.id}))
  assert.match(w.calls[1].prompt,/选什么配色？.*蓝色/s)
})
test('reply targets extend both file warnings without pausing another agent or granting extra access',async t=>{
  const end=Promise.withResolvers()
  t.after(()=>end.resolve())
  const w=workspace(t,{run:async r=>{
    if(r.prompt.endsWith('调整声音'))await r.askUser([question('文件位置？')],r.signal)
    await end.promise
    return {result:'已更新'}
  }})
  await w.open(w.a)
  const scope='project',path=w.a,revisions={}
  for(const role of ['art','audio']){
    const config=(await w.send('agents',{scope,path})).profiles[role]
    revisions[role]=(await w.send('agent.save',{scope,path,role,revision:config.revision,config:{...config,access:'full'}})).profile.revision
  }
  await w.send('parallel.set',{path,enabled:true})
  const flags={fullAccess:true,writable:true,branch:'feat/example',revisions}
  const a=await start(w,'art','修改 Assets/Pickup.asset',{...flags,goal:{kind:'implementation',
    criteria:['核对拾取资源变化'],targets:[{role:'art',action:'modify',path:'Assets/Pickup.asset'}],
    tests:[{mode:'editmode',filter:''}]}})
  const b=await start(w,'audio','调整声音',flags)
  await tick()
  await reply(w,await detail(w,b),['Assets/Pickup.asset.meta'])
  for(const job of [a,b]){
    const current=await detail(w,job)
    assert.equal(current.conflicts[0].path,'Assets/Pickup.asset')
    assert.equal(current.status,'running')
  }
  end.resolve()
  assert.equal((await w.done(a)).status,'done')
})
test('a history source excludes unselected knowledge, raw logs and model instructions, and permits explicit reselection',async t=>{
  const w=workspace(t,{run:async r=>{
    r.onEvent({type:'log',text:'不重放的日志内容'})
    return {result:'已处理'}
  }})
  const path=w.a
  await w.open(path)
  const current=await w.send('context.get',{path})
  await w.send('context.save',{path,revision:current.revision,token:current.token,rules:'',
    entries:[{id:'keep',enabled:true,title:'保留知识',body:'首项可用'},{id:'skip',enabled:true,title:'其他知识',body:'另一项知识'}]})
  const first=await start(w,'design','第一次',{knowledgeIds:['keep']})
  await w.done(first)
  const next=await start(w,'design','继续',{continueFrom:first.id})
  assert.deepEqual((await w.done(next)).knowledgeIds,['keep'])
  assert.match(w.calls[1].prompt,/首项可用/)
  assert.doesNotMatch(w.calls[1].prompt,/另一项知识|不重放的日志内容/)
  const third=await start(w,'design','再询问',{continueFrom:next.id,knowledgeIds:['keep','skip']})
  await w.done(third)
  assert.match(w.calls[2].prompt,/另一项知识/)
})

test('a pending question remains reachable after newer history fills the recent task list',async t=>{
  const w=workspace(t,{run:async r=>({result:(await r.askUser([question('继续检查？')],r.signal))[0]})})
  await w.open(w.a)
  const old=await start(w,'review','等待选择')
  await tick()
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{
    const insert=db.prepare('INSERT INTO tasks VALUES (?,?,?,?)')
    db.exec('BEGIN')
    for(let i=0;i<105;i++){
      const created=Date.now()+i+10
      const id='local'+i
      insert.run(id,w.a,created,JSON.stringify({id,role:'audio',path:w.a,prompt:'新记录 '+i,created,local:true,status:'done'}))
    }
    db.exec('COMMIT')
  }finally{db.close()}
  const state=await w.send('state')
  assert.ok(state.tasks.some(row=>row.id===old.id&&row.awaitingReply))
  assert.equal(state.tasks.length,100)
  assert.equal(new Set(state.tasks.map(r=>r.id)).size,100)
  await reply(w,await detail(w,old),['继续'])
  assert.equal((await w.done(old)).result,'继续')
})
