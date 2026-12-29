import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {runBatch} from '../lib/batch.mjs'

// Exercise the production dependency loop, including the time between a
// worker reporting a risk, stopping its process and releasing its slot.
function batch(deps,work,{targets=[],write='',prerequisite,reevaluate,tasks={}}={}){
  const rows=Object.entries(deps).map(([role,dependsOn])=>({
    role,id:role+'-id',dependsOn,criterion:'核对'+role,status:'queued',task:tasks[role]
  }))
  const root={id:'batch',role:'lead',status:'running',path:'D:/Game',
    dispatch:{tasks:rows,phase:'executing',criteria:[]},goal:{kind:'implementation',targets,criteria:[]}}
  const children=new Map(rows.map(({id,role})=>[role,{id,role,status:'queued',writable:role===write}]))
  const running=new Map(),calls=[],saved=new Map()
  const pending=runBatch(root,children,{prerequisite,reevaluate},{
    running,parallelEnabled:()=>true,validate(){},log(){},save:t=>saved.set(t.id,structuredClone(t)),
    async execute(task,control,instruction,settings){
      calls.push(task.role)
      task.status='running'
      running.set(task.id,{t:task,controller:control})
      try{
        await work(task,control,settings)
        control.signal.throwIfAborted()
        task.status='done'
      }catch(error){
        task.status=control.signal.aborted?'stopped':'failed'
        task.error=error.message
        throw error
      }finally{
        running.delete(task.id)
      }
    }
  })
  return {root,children,calls,saved,pending,running,row:role=>rows.find(row=>row.role===role)}
}

test('passing assessment goes to its direct consumer once, then the lead can summarize',async()=>{
  const report={decision:'pass',reason:'已核对发奖接口'}
  let received
  const w=batch({code:['architect'],architect:[],art:[]},(task,control,settings)=>{
    if(task.role==='architect')task.architecture=report
    if(task.role==='code')received=settings.deliveries.map(d=>d.child.architecture)
  })
  assert.equal(await w.pending,undefined)
  assert.deepEqual(received,[report])
  assert.deepEqual(w.calls,['architect','art','code','lead'])
  assert.equal(w.row('architect').architecture,report)
  assert.equal(w.root.architectureRisk,undefined)
})

test('blocked, incomplete and missing reports pause the chain while independent work is delivered',async()=>{
  for(const decision of ['blocked','insufficient',undefined]){
    let reviews=0
    const w=batch({review:['test'],test:['code'],code:['architect'],architect:[],audio:[]},task=>{
      if(task.role==='architect'&&decision){
        task.architecture={decision,reason:'旧档兼容性待核实',markdown:'旧档样本不足'}
        task.blocked=true
        task.outcome='架构评估待补充'
      }
      if(task.role==='audio')task.audio=[{file:'cue.wav'}]
    },{reevaluate:()=>reviews++})
    assert.equal(await w.pending,'architecturePaused')
    assert.equal(reviews,0)
    assert.deepEqual(w.calls,['architect','audio'])
    assert.equal(w.root.architectureRisk.role,'architect')
    assert.equal(w.root.dispatch.phase,'stopped')
    assert.equal(w.root.audioSource,'audio-id')
    assert.equal(w.row('architect').architecture?.decision,decision)
    for(const role of ['architect','code','test','review']){
      assert.equal(w.row(role).architecturePaused,true)
      assert.equal(w.saved.get(role+'-id').status,'stopped')
      assert.match(w.row(role).error,/架构/)
    }
    assert.equal(w.running.size,0)
  }
})

test('a stale approved architecture cannot launch its worker',async()=>{
  const w=batch({architect:[],code:['architect']},task=>{
    task.architecture={decision:'pass',reason:'可继续'}
  },{prerequisite:t=>t.role==='architect'?'批准范围已变化':undefined})
  assert.equal(await w.pending,'architecturePaused')
  assert.deepEqual(w.calls,['architect'])
  assert.equal(w.row('architect').blocked,true)
  assert.equal(w.row('code').architecturePaused,true)
  assert.match(w.root.error,/批准范围已变化/)
})

test('a writing task holds its slot until exit, then unrelated work runs once',async()=>{
  const exit=Promise.withResolvers()
  const risk={reason:'共享接口变更',evidence:'物品编号被两处引用',affected:['InventoryService']}
  const w=batch({code:[],test:['code'],art:[]},async(task,control,settings)=>{
    if(task.role!=='code')return
    task.architectureRisk=risk
    settings.onArchitectureRisk()
    settings.onArchitectureRisk()
    control.abort()
    await exit.promise
  },{write:'code'})
  await tick()
  assert.deepEqual(w.calls,['code'])
  assert.deepEqual(w.saved.get('batch').architectureRisk,{...risk,role:'code',taskId:'code-id'})
  assert.equal(w.saved.get('batch').architectureRisks.length,1)
  assert.equal(w.row('test').status,'stopped')
  assert.equal(w.row('art').status,'queued')
  exit.resolve()
  assert.equal(await w.pending,'architecturePaused')
  assert.deepEqual(w.calls,['code','art'])
  assert.equal(w.row('art').status,'done')
  assert.equal(w.running.size,0)
})

test('only exact affected targets and roles stop, and live siblings must finish shutting down',async()=>{
  const exit=Promise.withResolvers()
  const w=batch({art:[],audio:[],code:[],test:['art'],review:['test'],design:[]},async(task,control,settings)=>{
    if(task.role==='art')await exit.promise
    if(task.role==='code'){
      task.architectureRisk={reason:'物品编号改变',evidence:'图标也按编号加载',
        affected:['Assets\\Icon.asset.meta','design','audio may be unrelated','Assets/Sound']}
      settings.onArchitectureRisk()
      control.abort()
    }
  },{targets:[{role:'art',path:'Assets/Icon.asset'},{role:'audio',path:'Assets/Sound.wav'}]})
  await tick()
  assert.equal(w.running.get('art-id').controller.signal.aborted,true)
  assert.equal(w.root.status,'running')
  assert.equal(w.row('audio').status,'done')
  exit.resolve()
  assert.equal(await w.pending,'architecturePaused')
  assert.deepEqual(w.calls,['art','audio','code'])
  for(const role of ['art','code','test','review','design'])assert.equal(w.row(role).architecturePaused,true)
  assert.equal(w.row('audio').architecturePaused,undefined)
})

test('explicitly stopping a batch with a pending risk suppresses automatic reassessment',async()=>{
  const exit=Promise.withResolvers()
  let reviews=0
  const w=batch({code:[],art:[]},async(task,control,settings)=>{
    if(task.role==='code'){
      task.architectureRisk={reason:'依赖变化',evidence:'本轮证据',affected:[]}
      settings.onArchitectureRisk()
      control.abort()
    }else await exit.promise
  },{reevaluate:()=>reviews++})
  await tick()
  w.running.get('batch').controller.abort()
  exit.resolve()
  assert.equal(await w.pending,undefined)
  assert.equal(w.root.status,'stopped')
  assert.equal(w.root.error,'整组派发已停止')
  assert.equal(reviews,0)
  assert.equal(w.running.size,0)
})

test('reassessment waits for the lead slot and finishes before a stopped batch can be resumed',async()=>{
  const exit=Promise.withResolvers(),review=Promise.withResolvers()
  let reviews=0
  const w=batch({code:[],test:['code']},async(task,control,settings)=>{
    task.architectureRisk={reason:'共享接口变化',evidence:'调用链',affected:[]}
    settings.onArchitectureRisk()
    control.abort()
    await exit.promise
  },{write:'code',reevaluate:async signal=>{
    reviews++
    await review.promise
    signal.throwIfAborted()
    w.root.architectureReview={id:'review-1',summary:'需在原清单补充架构评估'}
  }})
  w.running.set('other',{t:{id:'other',role:'design',writable:true}})
  exit.resolve()
  await tick()
  assert.equal(reviews,0)
  assert.equal(w.running.has('code-id'),false)
  assert.equal(w.root.status,'running')
  w.running.delete('other')
  w.running.get('batch').wake()
  await tick()
  assert.equal(reviews,1)
  assert.equal(w.root.status,'running')
  review.resolve()
  assert.equal(await w.pending,'architecturePaused')
  assert.equal(w.saved.get('batch').architectureReview.summary,'需在原清单补充架构评估')
  assert.equal(w.root.steps.at(-1).status,'completed')
  assert.match(w.root.error,/待审核恢复/)
  assert.deepEqual(w.calls,['code'])
})

test('stopping the batch aborts a running lead review without restarting any worker',async()=>{
  let reviewSignal
  const w=batch({code:[],test:['code']},(task,control,settings)=>{
    task.architectureRisk={reason:'共享数据冲突',evidence:'两处写入',affected:[]}
    settings.onArchitectureRisk()
    control.abort()
  },{reevaluate:signal=>new Promise(resolve=>{
    reviewSignal=signal
    signal.addEventListener('abort',resolve,{once:true})
  })})
  await tick()
  w.running.get('batch').controller.abort()
  assert.equal(await w.pending,undefined)
  assert.equal(reviewSignal.aborted,true)
  assert.equal(w.root.error,'整组派发已停止')
  assert.deepEqual(w.calls,['code'])
})

test('concurrent and sequential reports retain every source once, including after a blocked architect',async()=>{
  for(const architectFirst of [false,true]){
    let reviews=0
    const w=batch({architect:[],code:[],art:[],audio:[]},async(task,control,settings)=>{
      if(task.role==='architect'){
        task.architecture={decision:'blocked',reason:'缺少旧档'}
      }else if(task.role!=='audio'){
        if(architectFirst)await tick()
        task.architectureRisk={reason:task.role+'发现新风险',evidence:'证据 '+task.role,affected:[]}
        settings.onArchitectureRisk()
        settings.onArchitectureRisk()
        control.abort()
      }
    },{reevaluate:()=>reviews++})
    assert.equal(await w.pending,'architecturePaused')
    const {architectureRisk,architectureRisks}=w.saved.get('batch')
    assert.equal(reviews,1)
    assert.equal(architectureRisk.role,architectFirst?'architect':'code')
    assert.deepEqual(architectureRisks[0],architectureRisk)
    assert.deepEqual(architectureRisks.map(r=>r.taskId).sort(),['architect-id','art-id','code-id'])
    assert.equal(w.row('audio').status,'done')
  }
})

test('risk matches nested target paths and exact interface references, not near misses',async()=>{
  const w=batch({code:[],test:[],review:[],art:[],design:[],audio:[]},(task,control,settings)=>{
    if(task.role!=='code')return
    task.architectureRisk={reason:'共享接口变更',evidence:'文件和接口',
      affected:['repo:Tools/Bag','Assets/Icons/Item.png.meta','IBagService','RewardService.Grant']}
    settings.onArchitectureRisk()
    control.abort()
  },{targets:[
    {role:'art',path:'Assets/Icons'},
    {role:'review',path:'Tools/Bag/Check.cs'},
    {role:'audio',path:'repo:Tools/BagAudio/Play.cs'}
  ],tasks:{
    test:'测试 IBagService.Move()',
    design:'校验 RewardService.Grant 的配置',
    audio:'IBagServiceV2、NewIBagService、RewardService.GrantExtra、RewardService.Revoke'
  }})
  assert.equal(await w.pending,'architecturePaused')
  assert.deepEqual(w.calls,['code','audio'])
  for(const role of ['test','review','art','design'])assert.equal(w.row(role).architecturePaused,true)
  assert.equal(w.row('audio').status,'done')
})
