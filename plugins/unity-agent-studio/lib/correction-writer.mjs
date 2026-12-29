import {closeSync,constants,fstatSync,fsyncSync,ftruncateSync,openSync,readFileSync,writeSync} from 'node:fs'
import {digest} from './evidence.mjs'
import {inspectSource} from './implementation.mjs'

export const patchSchema={type:'object',additionalProperties:false,required:['original','replacement'],
  properties:{original:{type:'string'},replacement:{type:'string'}}}

const invalid=()=>Error('补丁超出批准的方法、原始表达式或安全范围，已停止纠错。')
const changed=()=>Error('玩法脚本、测试或配套文件已变化或无法核对，已停止纠错。')
const unsupported=()=>Error('仅支持一个可核实的静态 int 或 bool 方法及单一返回表达式，请改用人工返工。')

// This grammar has no member access, invocations, casts, assignment, mutation,
// arbitrary identifiers or string interpolation. Only primitive values reach
// its operators, including in the existing expression shown to the model.
const operators={
  '||':[1,'bool','bool'],'&&':[2,'bool','bool'],'==':[3,null,'bool'],'!=':[3,null,'bool'],
  '<':[4,'int','bool'],'>':[4,'int','bool'],'<=':[4,'int','bool'],'>=':[4,'int','bool'],
  '+':[5,'int','int'],'-':[5,'int','int'],'*':[6,'int','int']
}
function validateExpression(text,{parameter,input,output},requireInput=true){
  if(typeof text!=='string'||text.length>300||!text||text.trim()!==text||
    /[^A-Za-z0-9_ \t!<>=?&|():+*-]|\+\+|--/.test(text))throw invalid()
  const tokens=text.match(/[a-zA-Z_]\w*|\d+|==|!=|<=|>=|&&|\|\||\S/g)
  if(!tokens||tokens.length>80||requireInput&&!tokens.includes(parameter))throw invalid()
  let i=0
  function expression(min=0){
    const token=tokens[i++]
    let type
    if(token===parameter)type=input
    else if(/^(0|[1-9]\d{0,8})$/.test(token))type='int'
    else if(['true','false'].includes(token))type='bool'
    else if(token==='('){
      type=expression()
      if(tokens[i++]!==')')throw invalid()
    }else if(token==='!'||token==='-'){
      type=expression(7)
      if(type!==(token==='!'?'bool':'int'))throw invalid()
    }else throw invalid()
    while(Object.hasOwn(operators,tokens[i])&&operators[tokens[i]][0]>=min){
      const [level,needed,result]=operators[tokens[i++]]
      if(needed&&needed!==type||expression(level+1)!==type)throw invalid()
      type=result
    }
    if(!min&&tokens[i]==='?'){
      if(type!=='bool')throw invalid()
      i++
      type=expression()
      if(tokens[i++]!==':'||expression()!==type)throw invalid()
    }
    return type
  }
  if(expression()!==output||i!==tokens.length)throw invalid()
  return tokens.join(' ')
}

export function codeMask(source){
  // Keep offsets in the untouched UTF-16 string. Reject directives and
  // unsupported literals instead of trying to interpret a C# compilation unit.
  if(/^\s*#|@"|"""|\\[uU][a-fA-F0-9]/m.test(source))throw unsupported()
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'/g,m=>' '.repeat(m.length))
}

function methodFor(source,call){
  const code=codeMask(source)
  const types=[...code.matchAll(/\b(partial\s+)?(?:class|struct|record|interface)\s+(\w+)/g)]
  const [type,name]=call.split('.')
  if(types.length!==1||types[0][1]||types[0][2]!==type||call!==type+'.'+name)throw unsupported()
  const matches=[...code.matchAll(/\bstatic\s+(\w+)\s+(\w+)\s*\(/g)].filter(m=>m[2]===name)
  if(matches.length!==1)throw unsupported()
  const start=matches[0].index
  const m=/^static\s+(int|bool)\s+\w+\s*\(\s*(int|bool)\s+([a-zA-Z_]\w*)\s*\)\s*(?:(=>)|\{\s*return\b)\s*([^;{}]+?)[ \t\r\n]*;(\s*\})?/d.exec(code.slice(start))
  if(!m||!m[4]&&!m[6])throw unsupported()
  const [from,to]=m.indices[5],original=source.slice(start+from,start+to)
  const method={input:m[2],parameter:m[3],output:m[1],original,offset:start+from}
  try{validateExpression(original,method,false)}catch{throw unsupported()}
  return method
}

function read(path,file){
  try{return inspectSource(path,file)}catch{throw changed()}
}

export function metaGuid(bytes){
  const rows=bytes.toString('utf8').split(/\r?\n/).filter(s=>/^guid:/.test(s))
  const guid=rows[0]?.slice(5).trim().toLowerCase()
  if(rows.length!==1||!/^[0-9a-f]{32}$/.test(guid)||/^0+$/.test(guid))throw Error('请核对脚本和测试的 .meta 文件及唯一 GUID。')
  return guid
}

export function inspectRepair({path,script,call,target,scriptHash,testHash},newTest=false){
  if(!/^Assets\/.+\.cs$/.test(script)||/\/(?:Editor|Tests?|EditMode|PlayMode)\//i.test(script)||
    !/^Assets\/.+\.cs$/.test(target.testPath)||script.toLowerCase()===target.testPath.toLowerCase())throw invalid()
  const files=[],guids=new Set()
  let method
  const names=[script,script+'.meta']
  if(!newTest)names.push(target.testPath,target.testPath+'.meta')
  for(const name of names){
    const {identity,hash,bytes}=read(path,name)
    if(name===script&&hash!==scriptHash||name===target.testPath&&hash!==testHash)throw changed()
    if(name===script)method=methodFor(bytes.toString('utf8'),call)
    if(name.endsWith('.meta')){
      const guid=metaGuid(bytes)
      if(guids.has(guid))throw Error('请核对脚本和测试的 .meta 文件及唯一 GUID。')
      guids.add(guid)
    }
    if(files.some(f=>f.identity===identity))throw changed()
    files.push({path:name,identity,hash})
  }
  return {path,script,call,method,files}
}

export function checkRepair(scope,change){
  let source
  for(const f of scope.files){
    const current=read(scope.path,f.path)
    if(current.identity!==f.identity||current.hash!==(change&&f.path===scope.script?change.afterHash:f.hash))throw changed()
    if(f.path===scope.script)source=current
  }
  return source
}

function render(scope,source,original,replacement){
  const {method}=scope,text=source.bytes.toString('utf8'),offset=method.offset
  if(original!==method.original||text.slice(offset,offset+original.length)!==original||
    validateExpression(replacement,method)===validateExpression(original,method,false))throw invalid()
  return Buffer.from(text.slice(0,offset)+replacement+text.slice(offset+original.length))
}

export function repairPatch(scope,raw){
  if(scope.files.length!==4)throw changed()
  let proposal
  try{
    if(typeof raw!=='string'||raw.length>2048)throw invalid()
    proposal=JSON.parse(raw)
    if(!proposal||Object.keys(proposal).sort().join(',')!=='original,replacement')throw invalid()
  }catch{throw invalid()}
  const source=checkRepair(scope)
  // The proposal contract uses an exact echo to request human review.
  if(proposal.original===scope.method.original&&proposal.replacement===proposal.original)
    throw Error('程序模型未提出可安全应用的修改，玩法脚本保持原样。请人工核对预期与其他输入的行为。')
  const bytes=render(scope,source,proposal.original,proposal.replacement)
  return {...proposal,path:scope.script,beforeHash:source.hash,afterHash:digest(bytes)}
}

// Never reopen a model-provided path. Pin the existing inode, verify the
// preimage on that very descriptor and preserve every byte outside the edit.
export function applyRepair(scope,plan){
  if(scope.files.length!==4)throw changed()
  const source=checkRepair(scope)
  const bytes=render(scope,source,plan.original,plan.replacement)
  if(plan.path!==scope.script||plan.beforeHash!==source.hash||plan.afterHash!==digest(bytes))throw invalid()
  let fd
  try{
    fd=openSync(source.file,constants.O_RDWR|(constants.O_NOFOLLOW||0))
    const stat=fstatSync(fd,{bigint:true})
    if(!stat.isFile()||stat.nlink!==1n||stat.dev+'-'+stat.ino!==source.identity||stat.size!==BigInt(source.bytes.length)||
      !readFileSync(fd).equals(source.bytes))throw changed()
    checkRepair(scope)
    let pos=0
    while(pos<bytes.length){
      const n=writeSync(fd,bytes,pos,bytes.length-pos,pos)
      if(!n)throw changed()
      pos+=n
    }
    ftruncateSync(fd,bytes.length)
    fsyncSync(fd)
  }catch{throw Error('未能完整核对或写入批准的脚本，请检查本轮文件差异。')}
  finally{if(fd!==undefined)closeSync(fd)}
  checkRepair(scope,plan)
}
