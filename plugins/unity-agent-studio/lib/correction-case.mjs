import {digest} from './evidence.mjs'
import {inspectSource,testDestination,createTestSource} from './implementation.mjs'
import {codeMask,inspectRepair,checkRepair,metaGuid} from './correction-writer.mjs'

const unclear=()=>Error('无法唯一确定调用和预期。请核对原验收条件中的静态方法示例，如 Gate.Count(2) 应返回 1，或使用人工返工。')
const mismatch=()=>Error('测试建议与批准的输入、预期或断言不一致，未写入测试。')
const keywords=new Set(('abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while').split(' '))
const identifier=s=>/^[A-Za-z_][A-Za-z_0-9]*$/.test(s)&&!keywords.has(s)
const scalar=(type,s)=>type==='bool'?/^(?:true|false)$/.test(s):/^(?:0|-?[1-9]\d{0,8})$/.test(s)

export const designSchema={type:'object',additionalProperties:false,required:['method','inputs','expected','assertion'],
  properties:{method:{type:'string'},inputs:{type:'array',items:{type:'string'}},expected:{type:'string'},assertion:{type:'string'}}}

// Establish the oracle before asking either model. A symptom is never a
// source of the expected value. Unsupported natural language stays a suggestion.
function contract(code,rule,symptom){
  const spaces=[...code.matchAll(/\bnamespace\s+([\w.]+)\s*[{;]/g)]
  const type=/\bpublic\s+(?:static\s+|sealed\s+)?class\s+(\w+)\s*\{/.exec(code)?.[1]
  const ns=spaces[0]?.[1]
  if(!identifier(type||'')||spaces.length>1||ns&&!ns.split('.').every(identifier))throw unclear()
  const methods=[...code.matchAll(/\bpublic\s+static\s+(int|bool)\s+(\w+)\s*\(\s*(int|bool)\s+(\w+)\s*\)/g)]
  const candidates=[]
  const explicit=/^\s*(?:调用\s*)?(\w+)\.(\w+)\(\s*(-?\d+|true|false)\s*\)\s*(?:应(?:当|该)?(?:返回|等于|为)|必须(?:返回|等于|为)|should return|must return|==|=>|=)\s*(-?\d+|true|false)\s*[。.]?$/i.exec(rule)
  const reopen=/关闭.{0,24}(?:再|重新|重开)/.test(rule)&&/关闭/.test(symptom)
  const double=/(?:双击|(?:连点|点击)\s*(?:两|二|2)\s*次)/.test(rule)&&/(?:点击|双击|连点)/.test(symptom)
  const once=/(?:应(?:该|当)?|只|仅|必须)(?:只|仅|能|可|允许|重新)*(?:打开|触发|进入|显示)\s*(?:一|1)\s*次[。！.!]?$/.test(rule.trim())
  const ambiguous=/不|禁止|无需|或|再打开|可能|除非|[三四五六七八九十3-9]\s*次/.test(rule)||double&&reopen
  for(const [,out,name,input,parameter] of methods){
    if(!identifier(name))continue
    let inputs,expected
    if(explicit){
      if(explicit[1]!==type||explicit[2]!==name)continue
      inputs=[explicit[3].toLowerCase()]
      expected=explicit[4].toLowerCase()
    }else if(once&&!ambiguous){
      if(out==='int'&&input==='int'&&/^(?:Count|OpenCount|CountOpens|ClickCount)$/.test(name)&&/^(?:clicks?|taps?|clickCount|tapCount)$/i.test(parameter)){
        if(reopen){inputs=['1','0','1'];expected='true'}
        else if(double){inputs=['2'];expected='1'}
      }else if(reopen&&name==='CanOpen'&&input==='bool'&&out==='bool'&&/^(?:is)?closed$/i.test(parameter)){
        inputs=['true']
        expected='true'
      }
    }
    if(inputs&&inputs.every(n=>scalar(input,n))&&scalar(inputs.length===3?'bool':out,expected))
      candidates.push({method:type+'.'+name,inputs,expected,assertion:'AreEqual'})
  }
  if(candidates.length!==1)throw unclear()
  return {design:candidates[0],namespace:ns||''}
}

function template({design,namespace,requested}){
  const names=requested.split('.'),name=names.pop(),suite=names.pop()
  const fixture=suite+name+'Tests',ns=names.join('.')
  if(!suite||![...names,suite,name,fixture].every(identifier))throw unclear()
  const fullName=[...names,fixture,name].join('.')
  if(fullName.length>160)throw unclear()
  const lines=ns?['namespace '+ns,'{']:[]
  const indent=ns?'    ':''
  const add=s=>lines.push(indent+s)
  add('public sealed class '+fixture)
  add('{')
  add('    [global::NUnit.Framework.Test]')
  add('    public void '+name+'()')
  add('    {')
  const calls=design.inputs.map(input=>'global::'+(namespace?namespace+'.':'')+design.method+'('+input+')')
  if(calls.length===3){
    add('        int opened = '+calls[0]+';')
    add('        int closed = '+calls[1]+';')
    add('        int reopened = '+calls[2]+';')
  }
  const actual=calls.length===1?calls[0]:'opened == 1 && closed == 0 && reopened == 1'
  add('        global::NUnit.Framework.Assert.AreEqual('+design.expected+', '+actual+');')
  const line=lines.length
  add('    }')
  add('}')
  if(ns)lines.push('}')
  return {code:lines.join('\n')+'\n',fullName,line,file:fixture+'.cs'}
}

export function inspectCase({path,script,scriptHash,target,symptom,definition}){
  const {testPath,fullName:requested,expected:criterion,assembly,mode}=target
  const code=codeMask(inspectSource(path,script).bytes.toString('utf8'))
  const {design,namespace}=contract(code,criterion,symptom)
  const generated=template({design,namespace,requested})
  if(!testPath.endsWith('/'+generated.file))throw unclear()
  const scope=inspectRepair({path,script,call:design.method,scriptHash,target},true)
  const {anchor}=testDestination(path,testPath,definition)
  const {fullName,line}=generated
  const expected=design.expected.replace(/^[tf]/,s=>s.toUpperCase())
  const addition={requested,design,namespace,hash:digest(generated.code),
    target:{mode,filter:fullName,fullName,assembly,testPath,line,expected}}
  return {...scope,anchor,addition}
}

export function caseDraft(scope,raw){
  let data
  try{
    if(typeof raw!=='string'||raw.length>2048)throw mismatch()
    data=JSON.parse(raw)
    const {design}=scope.addition
    if(!data||Object.keys(data).length!==4||!Object.keys(design).every(k=>JSON.stringify(data[k])===JSON.stringify(design[k])))
      throw mismatch()
  }catch{throw mismatch()}
  // Never concatenate model output into the C# source.
  return template(scope.addition).code
}

export function writeCase(scope,code){
  const {path,addition,anchor}=scope
  if(scope.files.length!==2||digest(code)!==addition.hash||code!==template(addition).code)throw mismatch()
  checkRepair(scope)
  const source=createTestSource(path,addition.target.testPath,anchor,code)
  scope.files=[...scope.files,source]
  return source
}

export function bindCase(scope){
  const {path,files,addition}=scope
  const name=addition.target.testPath+'.meta'
  if(files.length!==3||files[2].hash!==addition.hash)throw mismatch()
  checkRepair(scope)
  let meta
  try{meta=inspectSource(path,name)}catch{throw Error('Unity 未生成可核实的配套文件，请检查 '+name)}
  if(metaGuid(meta.bytes)===metaGuid(inspectSource(path,files[1].path).bytes)||files.some(f=>f.identity===meta.identity))
    throw Error('新测试的 .meta 与原文件身份或 GUID 重复，请人工核对。')
  const mate={path:name,identity:meta.identity,hash:meta.hash}
  scope.files=[...files,mate]
  return mate
}

// A crash can leave a file between the write intent and the receipt. This
// read-only observation is never persisted as proof or fed back to a writer.
export function observeCase(run){
  if(!run||run.active||run.fingerprint||!run.testPlan&&!run.planned)return run
  const {testPlan,testFiles=[],planned,change}=run
  const observation={},notes=[]
  function inspect(name){
    try{return inspectSource(run.path,name).hash}catch{return null}
  }
  if(testPlan&&!testFiles.length){
    const hash=inspect(testPlan.path)
    observation.test=!hash?'unknown':hash===testPlan.hash?'matches':'different'
    notes.push(!hash?'无法核实测试文件':hash===testPlan.hash?'测试内容与批准的模板一致，写入记录不完整':'测试内容与批准的模板不同')
  }
  if(testPlan&&testFiles.length<2&&inspect(testPlan.path+'.meta')){
    observation.mate='present'
    notes.push('发现配套 .meta，尚未核实')
  }
  if(planned&&!change){
    const hash=inspect(planned.path)
    observation.script=hash===planned.afterHash?'after':hash===planned.beforeHash?'before':'unknown'
    notes.push(hash===planned.afterHash?'玩法内容与计划修改结果一致，写入记录不完整':
      hash===planned.beforeHash?'玩法内容与原版一致':'无法核实玩法文件的写入结果')
  }
  if(!notes.length)return run
  observation.message='磁盘检查 · '+notes.join('。')+'。请人工核对差异。'
  return {...run,observation}
}
