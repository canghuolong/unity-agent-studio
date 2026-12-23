import test from 'node:test'
import assert from 'node:assert/strict'
import {checkLinks} from '../lib/references.mjs'
import {digest} from '../lib/evidence.mjs'

const audio=name=>({role:'audio',name,taskId:'audio',sha256:digest(name)})
const [a,b,clip]=['take-a.wav','take-b.wav','refined.wav'].map(audio)
const selected={role:'code',name:'Pickup.cs',taskId:'code',sha256:digest('new')}
const previous={...selected,taskId:'old',sha256:digest('old')}

function inspect(body,{role='code',pick=clip,options=[clip,a,b],supplied=true,extra=[],reports=[],manual=[]}={}){
  const t={dispatch:{tasks:[{id:role,role,dependsOn:[pick.role]},{id:pick.taskId,role:pick.role,dependsOn:[]}]}}
  const items=supplied?[{id:pick.role+'.file.1',sha256:pick.sha256}]:[]
  const entry={owner:t,child:{id:role,role,handoff:{items}},evidence:{},texts:[{where:'交付',body},...extra]}
  const members=new Map([[role,entry]])
  const result=checkLinks({t,options,picks:[pick],members,manual,reports:()=>reports,failed:[]})
  return {...result,...result.checks.find(x=>x.role===role)}
}
const history=r=>r.findings.filter(f=>f.match==='historical')

test('old takes retained for comparison have locations but no effect on the current binding',()=>{
  const r=inspect(['[Tooltip("推荐绑定第 3 版 refined.wav")]',
    '旧 A 版 `take-a.wav` 和旧 B 版 `take-b.wav` 仅保留为历史对照，不再作为当前配置推荐。'].join('\n'))
  assert.equal(r.status,'current')
  assert.deepEqual(history(r).map(f=>[f.name,f.line,f.context]),[[a.name,2,'comparison'],[b.name,2,'comparison']])
  assert.deepEqual(r.suggestions,[])
  assert.equal(r.findings.find(f=>f.where.includes('Tooltip')).match,'selected')
})

test('source metadata and a comparison digest neither authenticate nor disqualify a take',()=>{
  const body=['| 最终文件 | `refined.wav` |','| **来源原件** | `take-b.wav` |','历史对照：'+b.sha256].join('\r\n')
  const r=inspect(body,{role:'test'})
  assert.equal(r.status,'current')
  assert.deepEqual(history(r).map(f=>[f.context,f.line,f.byHash]),[['source',2,false],['comparison',3,true]])
  const earlier=inspect(body,{role:'test',pick:b})
  assert.equal(earlier.status,'old')
  assert.deepEqual(earlier.suggestions.map(s=>s.role),['test'])
  const only=inspect('来源原件：'+clip.name+'\n仅作历史对照：'+clip.sha256)
  assert.equal(only.status,'unknown')
  assert.match(only.reason,/历史|来源/)
  assert.deepEqual(only.suggestions,[])
  assert.equal(inspect('对照用：'+clip.name,{supplied:false}).status,'unknown')
})

test('only the marked clause or table field is excluded, even when the same take recurs',()=>{
  for(const body of [
    '当前绑定refined.wav，旧版take-a.wav仅作历史对照。',
    '历史对照：take-a.wav；推荐绑定 refined.wav',
    '| 来源原件 | take-b.wav | 最终文件 | refined.wav |',
    'refined.wav (take-a.wav for historical comparison only)',
    'Historical reference only: take-a.wav. Bind refined.wav',
    '## 历史对照\n- take-a.wav\n- take-b.wav\n## 接入说明\nrefined.wav',
    '原始来源：TAKE-B.WAV\n已核对 refined.wav'
  ]){
    const r=inspect(body)
    assert.equal(r.status,'current',body)
    assert.ok(history(r).length,body)
    assert.ok(r.findings.some(f=>f.match==='selected'&&f.name===clip.name),body)
  }
  const r=inspect('历史对照：take-a.wav，仍在使用 take-a.wav；当前也绑定 refined.wav')
  assert.equal(r.status,'mixed')
  assert.deepEqual(r.findings.filter(f=>f.name===a.name).map(f=>f.match).sort(),['historical','other'])
})

test('unqualified comparisons and concrete uses stay visible, including code and test results',()=>{
  for(const text of [
    'A/B 对照 take-a.wav、refined.wav',
    '旧版 take-a.wav，新版 refined.wav',
    '历史对照：仍然绑定 take-a.wav，另绑定 refined.wav',
    'take-a.wav 不只是历史对照。当前使用 refined.wav',
    '当前测试对象 take-a.wav 用于历史对照；另测 refined.wav',
    '## 历史对照\n- take-b.wav\n绑定 take-a.wav\n使用 refined.wav',
    '~~~cs\nvar clip = "take-a.wav"; // 历史对照\n~~~\nrefined.wav',
    '~~~json\n{"clip":"take-a.wav","note":"历史对照"}\n~~~\nrefined.wav',
    '历史对照：take-b.wav\n'+a.sha256+'\n'+clip.sha256,
    '历史对照：take-b.wav\n[Tooltip("绑定 take-a.wav")]\n[Tooltip("绑定 refined.wav")]'
  ]) assert.equal(inspect(text).status,'mixed',text)
  const report={report:true,where:'NUnit',body:'<test-case name="历史对照：take-a.wav"/>'}
  const r=inspect('绑定 refined.wav',{role:'test',reports:[report],manual:[report]})
  assert.equal(r.status,'mixed')
  assert.equal(r.checks.find(c=>c.role==='lead').status,'old')
  assert.equal(inspect('',{role:'test',supplied:false,reports:[{...report,body:clip.sha256}]}).status,'unknown')
  assert.equal(inspect('推荐 refined.wav',{extra:[{where:'Assets/Clip.cs',body:'var clip="take-a.wav"; // 历史对照'}]}).status,'mixed')
})

test('old Tooltip wins over prose regardless of historical evidence volume and preview limits',()=>{
  const many=Array.from({length:26},(_,i)=>audio('v'+i+'.wav'))
  const r=inspect([...many.map(p=>'历史对照：'+p.name),'推荐 refined.wav','[Tooltip("绑定 take-a.wav")]'].join('\n'),
    {options:[clip,a,...many]})
  assert.equal(r.status,'old')
  assert.ok(r.findings.some(f=>f.where.includes('Tooltip')&&f.match==='other'))
  assert.ok(history(r).length>0&&history(r).length<=12)
  assert.deepEqual(r.suggestions.map(s=>s.role),['code'])
  assert.doesNotMatch(r.suggestions[0].feedback,/v0\.wav|历史对照/)
})

test('same-name hints are resolved by a unique current hash in the same material only',()=>{
  const opts={role:'test',pick:selected,options:[selected,previous],supplied:false}
  const r=inspect('Pickup.cs\n历史对照：'+previous.sha256+'\n'+selected.sha256,opts)
  assert.equal(r.status,'current')
  assert.ok(r.findings.some(f=>f.line===1&&f.match==='selected'&&!f.byHash&&f.resolvedByHash))
  assert.ok(r.findings.some(f=>f.line===3&&f.match==='selected'&&f.byHash))
  const ambiguous=inspect('Pickup.cs\n历史对照：'+selected.sha256,opts)
  assert.equal(ambiguous.status,'unknown')
  assert.ok(ambiguous.findings.some(f=>f.match==='ambiguous'))
  const conflict=inspect(['Pickup.cs',selected.sha256,previous.sha256].join('\n'),opts)
  assert.equal(conflict.status,'mixed')
  assert.ok(conflict.findings.some(f=>f.match==='ambiguous'))
  const distinct=inspect('Pickup.cs',{...opts,extra:[{where:'其他文件',body:selected.sha256}]})
  assert.ok(distinct.findings.some(f=>f.match==='ambiguous'))
})

test('inline notes are local, and a comparison inside a parenthesis cannot hide another filename',()=>{
  for(const body of [
    '最终文件 refined.wav。旧版 `take-a.wav`（仅供历史对照）',
    'take-a.wav (reference only). Current: refined.wav',
    'take-b.wav 已停用，仅供对照。推荐 refined.wav',
    'refined.wav（历史对照：take-a.wav）',
    '只用于历史对照，不再绑定 take-a.wav。现用 refined.wav',
    '历史对照：take-a.wav，take-b.wav；接入 refined.wav'
  ]){
    const r=inspect(body)
    assert.equal(r.status,'current',body)
    assert.ok(history(r).length,body)
    assert.ok(!history(r).some(f=>f.name===clip.name))
  }
  for(const body of [
    '当前使用 take-a.wav（仅作历史对照），另外使用 refined.wav',
    '来源文件：take-a.wav；接入 refined.wav',
    '历史对照：take-a.wav，实际加载 take-a.wav，最终文件 refined.wav',
    '实际引用 take-a.wav（历史对照：take-b.wav），同时引用 refined.wav',
    '历史对照：take-a.wav；运行时仍用 take-a.wav 和 refined.wav'
  ])assert.equal(inspect(body).status,'mixed',body)
})

test('prose comments remain distinct from executable fields and private reports',()=>{
  const path='Assets/Bind.cs'
  const comments=inspect('推荐 refined.wav',{extra:[{where:path,body:'// 历史对照：take-a.wav\n[Tooltip("绑定 refined.wav")]'}]})
  assert.equal(comments.status,'current')
  assert.equal(history(comments)[0].line,1)
  const r=inspect('推荐 refined.wav',{extra:[{where:path,body:'[Tooltip("历史对照：take-a.wav")]'}]})
  assert.equal(r.status,'old')
  assert.equal(history(r).length,0)
})

test('sampling cannot omit all selected findings or the last conflicting binding',()=>{
  const many=Array.from({length:20},(_,i)=>audio('v'+i+'.wav'))
  const body=[...many.map(p=>p.name),'[Tooltip("绑定 take-b.wav")]','[Tooltip("绑定 refined.wav")]'].join('\n')
  const r=inspect(body,{options:[...many,b,clip]})
  assert.equal(r.status,'mixed')
  for(const match of ['other','selected'])assert.ok(r.findings.some(f=>f.where.includes('Tooltip')&&f.match===match))
  assert.ok(r.findings.length<=12)
})
