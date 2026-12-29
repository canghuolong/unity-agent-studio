import {digest,trackFiles,trackedSource} from './evidence.mjs'
import {checkTargetPath} from './goals.mjs'
import {preflightQuality} from './quality-preflight.mjs'
import {matchesTest} from './editor-verification.mjs'
import {assessCorrectionProof} from './quality-proof.mjs'

const hash=value=>digest(JSON.stringify(value))
const key=({mode,filter})=>JSON.stringify([mode,filter.trim()])
const manual=/手感|打击感|主观|感觉|发飘|好听|好看|美感|更爽|不够爽|多个原因|原因不明|无法区分|可能.{0,32}(?:或|也可能)|game feel|subjective/i
const titles={blocked:'先排除阻塞项',manual:'需要人工判断',check_scope:'先核对测试范围',retest:'只需补测',
  add_test:'先补回归用例',repair:'建议定向修复并复测',review:'交给人工验收'}

function validate(p,goal){
  if(Object.keys(p).some(k=>!['path','id','version','symptom','caseGoal'].includes(k))||
    p.symptom!==undefined&&(typeof p.symptom!=='string'||p.symptom.length>800||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(p.symptom)))
    throw Error('诊断只接受当前任务、验收版本、问题描述和待核对的用例')
  const c=p.caseGoal
  if(c!==undefined&&(!c||Object.keys(c).some(k=>!['fullName','criterionIndex'].includes(k))||
    typeof c.fullName!=='string'||c.fullName.length>180||!/^[_\p{L}][\p{L}\p{N}_]*(?:\.[_\p{L}][\p{L}\p{N}_]*)+$/u.test(c.fullName)||
    !Number.isSafeInteger(c.criterionIndex)||!goal.criteria[c.criterionIndex]))
    throw Error('请填写完整用例名并选择一条原验收条件')
}

// Keep the original contract and any additional retest obligations. Invalid,
// detached and imported reports never supply a target for a code change.
function scopes({goal,tests}){
  const all=new Map(goal.tests.map(t=>[key(t),{mode:t.mode,filter:t.filter.trim(),required:true}]))
  for(const f of tests.runs){
    if(!f.valid)continue
    const {mode,filter}=f.editor,k=key(f.editor)
    if(!all.has(k))all.set(k,{mode,filter,required:false})
  }
  return [...all.values()]
}

function scriptFor({goal,changes}){
  const edits=goal.targets.filter(t=>t.action!=='preserve')
  const item=edits[0]
  if(edits.length!==1||item.role!=='code'||item.action!=='modify'||!/^Assets\/.+\.cs$/.test(item.path)||
    /\/(?:Editor|Tests?|EditMode|PlayMode)\//i.test(item.path))return
  return changes.find(c=>c.role==='code'&&c.path===item.path&&c.type==='modify'&&c.before?.exists&&c.after?.exists)
}

function report(scope,runs,env){
  const hit=runs.find(f=>f.valid&&key(f.editor)===key(scope))
  const prior=runs.some(f=>f.editor&&f.editor.mode===scope.mode&&f.editor.filter===scope.filter)
  const imported=runs.some(f=>!f.editor)
  // A newer XML import cannot supersede a failure. Only live evidence can.
  const failedImport=runs.findLast(f=>!f.editor&&f.summary?.failed)
  const status=!hit?prior?'stale':imported?'imported':'missing':
    hit.detached||env.version&&hit.editor.version!==env.version?'stale':
    hit.summary.failed?'failed':!hit.summary.passedAll?'incomplete':
    failedImport&&(!failedImport.at||hit.editor.at<=failedImport.at)?'imported':'passed'
  const catalog=env.cases.filter(c=>c.mode===scope.mode)
  // Pipeline's TestName filter is a case-insensitive literal substring. The
  // existing verification command does not opt in to explicit tests.
  const found=catalog.filter(c=>matchesTest(scope,c))
  const runnable=found.filter(c=>!c.explicit)
  const examples=(runnable.length?runnable:found.length?found:catalog).slice(0,3).map(c=>c.fullName)
  const label=(scope.mode==='playmode'?'PlayMode':'EditMode')+' · '+(scope.filter||'全部用例')
  return {...scope,status,label,note:notes[status],matches:env.discovered?runnable.length:null,explicit:found.length-runnable.length,examples,
    ...(status==='failed'&&{failed:hit.summary.failed,failures:(hit.editor.failures||[]).filter(r=>r.status==='Failed').map(r=>r.name)})}
}

const notes={
  stale:'报告已过期、被移除或未绑定当前版本。',imported:'导入的 XML 不能证明当前版本的结果。',
  missing:'尚无当前版本的 Unity 实测报告。',incomplete:'用例有跳过或未完成项。',failed:'当前版本存在失败项。',passed:'本范围已有当前版本的通过记录。'
}

function proposeCase({caseGoal,symptom,goal,env,script,path,scope,finish,block}){
  const {fullName,criterionIndex}=caseGoal,expected=goal.criteria[criterionIndex]
  if(!symptom||!/(?:点击|双击|连点|按下|输入|进入|选择|关闭|启动|触发|移动|释放|切换|调用|加载|打开|碰撞|拖动|重启|执行|click|tap|press|input|start|call|\w+\()/i.test(symptom)||
    manual.test(expected)||!/(?:应|必须|不得|不能|不再|保持|等于|仅|只|[一二三四五六七八九十]次|\d|shall|must|should|expect|(?:==|=>)\s*(?:true|false)\b)/i.test(expected))
    return finish('manual','请说清可重复的输入，并选定能明确判断对错的原验收条件。')
  const parts=fullName.split('.'),suite=parts.slice(0,-1).join('.')+'.'
  const siblings=env.cases.filter(c=>c.fullName.startsWith(suite)&&!c.fullName.slice(suite.length).split('(')[0].includes('.'))
  const assemblies=env.assemblies.filter(a=>siblings.some(c=>c.mode===a.mode&&c.assembly===a.name)&&
    scope.tests.some(t=>t.required&&t.mode===a.mode&&fullName.toLowerCase().includes(t.filter.toLowerCase())))
  if(assemblies.length!==1)return finish('check_scope','请对照实际用例，确认同一测试类、模式和唯一适用的测试程序集。')
  const {name:assembly,mode,path:definition}=assemblies[0]
  const testPath=definition.slice(0,definition.lastIndexOf('/')+1)+parts.slice(-2).join('')+'Tests.cs'
  let file
  try{file=trackFiles(path,[checkTargetPath(testPath)]).tracked[0]}catch{}
  const proposed=testPath.normalize('NFC').toLowerCase()
  const overlaps=goal.targets.some(t=>{
    const path=t.path.normalize('NFC').toLowerCase()
    return proposed===path||proposed+'.meta'===path||proposed.startsWith(path+'/')
  })
  if(file?.hash!=='deleted'||file.mateHash!=='deleted'||overlaps){
    block('path_occupied','拟新增的测试文件或 .meta 已有占用，或路径无法核实','核对测试目录，保留已有文件。',testPath)
    return finish('blocked','测试路径未确认，不能覆盖已有文件。')
  }
  scope.target={mode,assembly,fullName,testPath,expected}
  scope.files=[{path:testPath,action:'add'},{path:testPath+'.meta',action:'generated'},{path:script.path,action:'after_failure'}]
  scope.participants=['test','code']
  return finish('add_test','先验证旧逻辑能在指定断言处失败。只有复现后才考虑修改玩法脚本，随后复测全部必测项。')
}

// A single changed file does not identify a cause. Only suggest a location for
// a direct assertion against a method in the hash-bound implementation.
function locate({path,env,script},assessment,failed){
  const files=assessment.tests.runs
  const hit=files.find(f=>f.valid&&key(f.editor)===key(failed)),run=hit?.editor
  if(!run?.caseResult&&(!run?.candidate||run.reported!==hit.summary.total||hit.summary.failed!==1))return
  const {status,assertionMatched,...target}=run.caseResult||run.candidate
  const before={project:path,fingerprint:assessment.fingerprint,files,taskIds:[...new Set(files.map(f=>f.taskId))]}
  if(run.caseResult&&assessCorrectionProof({target,before}).status!=='reproduced')return
  const {mode,assembly,fullName,testPath,line}=target
  const match=env.cases.filter(c=>c.mode===mode&&c.fullName===fullName)
  if(match.length!==1||match[0].explicit||match[0].assembly!==assembly||!env.assemblies.some(a=>a.mode===mode&&a.name===assembly&&
    a.path.slice(0,a.path.lastIndexOf('/'))===testPath.slice(0,testPath.lastIndexOf('/'))))return
  const budget={left:2*1024*1024}
  const source=trackedSource(path,{path:script.path,hash:script.after.hash},budget)
  const test=trackedSource(path,{path:testPath,hash:run.testHash},budget)
  if(!source||!test)return
  const assertion=test.split(/\r?\n/)[line-1]
  if(!assertion||assertion.length>2048)return
  const call=/^\s*(?:NUnit\.Framework\.)?Assert\.AreEqual\(\s*([^,()]+?)\s*,\s*(\w+)\.(\w+)\([^()]*\)\s*(?:,\s*"[^"]*"\s*)?\);\s*$/.exec(assertion)
  const expected=/^(True|False)$/.test(target.expected)?target.expected.toLowerCase():target.expected
  if(!call||call[1]!==expected)return
  const [, ,type,method]=call
  const code=source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"/g,' ')
  // A same-named method in a second type, partial file or overload is not
  // enough evidence to attribute the failure to this implementation.
  const declarations=[...code.matchAll(/\b(partial\s+)?(?:class|struct|record|interface)\s+(\w+)/g)]
  if(declarations.length!==1||declarations[0][1]||declarations[0][2]!==type)return
  const methods=[...code.matchAll(/\bstatic\s+\w+\s+(\w+)\s*\(/g)].filter(m=>m[1]===method)
  if(methods.length!==1)return
  return {target,call:type+'.'+method,candidate:!run.caseResult}
}

function diagnose({task,record,latestId,canWrite},p,env,tests,script,revision){
  const {goal,tests:{runs},implementationReady,stale}=record.assessment
  const symptom=p.symptom?.trim(),findings=[],hypotheses=[],questions=[],blockers=[...env.issues]
  const rows=task.dispatch?.tasks||[]
  const scope={tests:tests.map(t=>report(t,runs,env)),files:[],keep:[],participants:[],
    selected:(record.selection?.picks||[]).map(({role,edition})=>({role,edition}))}
  const environment={version:env.version,branch:env.branch,framework:env.framework,pipeline:env.pipeline,assemblies:env.assemblies}
  const find=(code,message)=>findings.push({code,message})
  const block=(code,message,recheck,path='当前交付')=>blockers.push({code,kind:'unverified',path,message,recheck,impact:'保留原交付，暂缓变更。'})
  function finish(action,summary){
    scope.keep=rows.filter((r,i)=>r.status==='done'&&!scope.participants.includes(r.role)&&
      !['fail','insufficient'].includes(record.items?.[i]?.status)).map(r=>r.role)
    const planId=hash([task.path,task.id,record.version,p.symptom,p.caseGoal])
    const result={action,title:titles[action],summary,findings,hypotheses,questions,scope,blockers,environment}
    return {planId,revision:hash([revision,result]),...result}
  }
  for(const t of scope.tests)find('report_'+t.status,t.label+' · '+t.note)
  if(record.selection&&!record.delivery?.confirmed||stale||record.stale.length)
    block('delivery_stale','交付、文件或所选版本已变化','在验收区重新核实交付选择和变更依据。')
  else if(!implementationReady||!tests.length)
    block('delivery_unknown','无法核实本轮实施记录或必测范围','核对开发验收中列出的缺口和任务基线。')
  if(latestId!==task.id)block('older_edition','这不是最新交付','切到最新一版后复查。')
  if(blockers.some(x=>!x.writeOnly))return finish('blocked','保留当前证据。按下方清单处理后重新诊断。')
  if(['changes','insufficient'].includes(record.verdict)){
    find('human_review','本版已记录人工退回意见。')
    return finish('manual','请先逐项核对已保存的退回意见，可从定向返工继续处理。')
  }
  if(record.delivery?.confirmed&&record.delivery.checks.some(c=>['old','mixed'].includes(c.status))){
    find('selection_mismatch','成员引用与最终选定版本不一致。')
    return finish('manual','先核对版本对比和交付引用，确定应验证的版本。')
  }
  const failed=scope.tests.filter(t=>t.status==='failed')
  if(manual.test(symptom||'')||failed.reduce((n,t)=>n+t.failed,0)>1){
    questions.push(failed.length?'先确认需要解决的单一失败用例和触发条件。':'哪些输入和可观测结果能判断问题是否解决？')
    return finish('manual','当前证据无法区分原因，请先由人明确判断标准。')
  }
  if(scope.tests.some(t=>!t.matches)){
    if(scope.tests.some(t=>!t.matches&&t.explicit))find('explicit_only','匹配项仅有 Explicit 用例，常规验证不会执行它们。')
    if(scope.tests.some(t=>!t.matches&&!t.explicit))find('no_matches','未找到匹配项。零匹配无法证明缺少框架或用例。')
    questions.push('核对 EditMode / PlayMode、程序集和完整用例名，在 Test Runner 确认实际范围。')
    return finish('check_scope','对照实际清单复核筛选范围，暂不建议新增用例。')
  }
  if(scope.tests.some(t=>['imported','stale','incomplete'].includes(t.status)))
    return finish('retest','先用已有用例补齐本版本的实测证据，再判断是否需要新增测试或修改脚本。')
  if(!failed.length&&!p.caseGoal){
    if(scope.tests.some(t=>t.status!=='passed'))return finish('retest','已有匹配用例，只补跑缺证据的范围。保留其他交付和通过记录。')
    if(!record.assessment.eligible||symptom)return finish('manual','核对验收缺口和具体复现条件，再确定下一步。')
    return finish('review','当前版本必测项已通过，请逐项核对验收条件。')
  }
  if(!failed.length){
    // Inspect both modes to avoid creating a duplicate. Only originally
    // required modes and outstanding failures enter the retest obligations.
    const name=p.caseGoal.fullName.toLowerCase()
    const existing=env.cases.filter(c=>c.fullName.split('(')[0].toLowerCase()===name)
    if(existing.length){
      const labels=existing.map(c=>(c.mode==='editmode'?'EditMode':'PlayMode')+' · '+c.assembly)
      const owners=new Set(labels)
      find('existing_case','已有同名或参数化用例 · '+[...owners].slice(0,3).join('、'))
      if(owners.size===1&&existing.every(c=>!c.explicit&&scope.tests.some(t=>t.required&&matchesTest(t,c))))
        return finish('retest','先复用现有用例核对问题，无需新增测试脚本。')
      return finish('check_scope','核对同名用例的模式、程序集、参数和 Explicit 标记。')
    }
  }
  if(!script||task.role!=='lead'||task.dispatch?.phase!=='complete'||!task.dispatch.approvedAt||
    !rows.some(r=>r.role==='code'&&r.id===script.taskId&&['write','full'].includes(r.access)))
    return finish('manual','定向修改只适用于主控已批准修改一个现有玩法脚本的实施任务。请使用人工返工。')
  if(!canWrite)block('permission','程序成员当前没有写入权限','核对项目成员的权限设置。')
  if(blockers.length)return finish('blocked','修改范围暂未满足条件，保留本次检查结果。')
  const context={caseGoal:p.caseGoal,symptom,goal,env,script,path:task.path,scope,finish,block}
  if(!failed.length){
    questions.push('确认原验收条件可转化为断言，并核对独立测试文件中的类名和用例名。')
    return proposeCase(context)
  }
  const location=locate(context,record.assessment,failed[0])
  if(p.caseGoal&&p.caseGoal.fullName!==location?.target.fullName.split('(')[0]){
    questions.push('先确认应处理已失败的用例，还是另行核对缺失的用例。')
    return finish('manual','拟补充的用例与当前失败记录不同，请分开核对。')
  }
  if(!location){
    find('case_unverified','未核实唯一失败断言、原测试内容或与获准脚本的直接调用关系。')
    questions.push('核对完整用例名、参数、断言行、原始预期及被测调用。')
    return finish('manual','有失败记录，但不足以定位修改范围。')
  }
  scope.target=location.target
  scope.call=location.call
  scope.files=[{path:script.path,action:'modify'}]
  scope.participants=['code']
  if(location.candidate)find('assertion_candidate','已从 Unity 定位可能的失败断言。确认后先用原版核实，复现成立才允许修改。')
  else find('assertion_failed','已核实原版目标断言失败，测试内容和程序集与本轮一致。')
  hypotheses.push('断言直接调用 '+location.call+'，该方法的返回值可能不符合预期。')
  questions.push('确认输入和预期符合玩法规则，并排除测试准备阶段的影响。')
  return finish('repair','建议只排查获准的玩法脚本。保留原断言，修复后复测同一用例和全部约定范围。')
}

export async function previewCorrection(p,{read,inspect,editor,pending,busy,bind}){
  const initial=read()
  const {record}=initial
  if(!record.assessment||record.assessment.goal.kind!=='implementation')throw Error('仅支持开发验收的诊断')
  if(record.assessment.tests.status==='not-required')throw Error('纯知识交付无需 Unity 诊断，请核对候选和入库记录')
  validate(p,record.assessment.goal)
  const signature=({task,record,latestId,canWrite,authority})=>hash([task.dispatch?.version,latestId,canWrite,authority,record.version,
    record.selection?.hash,record.delivery?.confirmed,record.assessment])
  const revision=signature(initial)
  const tests=scopes(record.assessment),script=scriptFor(record.assessment)
  const env=await preflightQuality({path:p.path,tests,script:script?.path,checkBothModes:!!p.caseGoal},{inspect,editor,pending,busy})
  const current=read()
  if(signature(current)!==revision)throw Error('诊断期间验收版本或交付已变更，请刷新后重试')
  const plan=diagnose(current,p,env,tests,script,revision)
  return bind?bind(plan,current,env):plan
}
