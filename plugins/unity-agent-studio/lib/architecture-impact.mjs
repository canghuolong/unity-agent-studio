// Shared by the preview and the server. This is a routing hint, never a
// permission grant. A new instruction can raise the impact of an existing goal.
import {explicitReadOnly,inferKind,knowledgeIntent} from './goals.mjs'

const request=value=>String(value||'').normalize('NFKC')
  .split(/\n(?:本次专业方向 · |参考场景 · |规划时保留负责实际修改的成员|先明确需求边界、|按需求选择必要角色)/,1)[0].trim()
const change=/[修更]?改|调整|更新|重写|重构|重做|重建|变更|替换|新增|增加|新建|扩展|添加|引入|迁移|拆分|合并|统一|升级|重设|重新(?:设计|划分)|创建|搭建|移除|删除|实现|建立/
const englishChange=/\b(?:change|modify|adjust|update|alter|replace|extend|break|add|introduce|rewrite|migrate|redesign|rebuild|refactor|rework|create|build|implement|remove|delete|split|merge|move|switch|unify|upgrade)\b/i
const alters=text=>change.test(text)||englishChange.test(text)
const uncertain=/可能|是否|不确定|待确认|酌情|必要时|视情况|如需|如果|若需|评估|\b(?:might|may|possibly|whether|if|evaluate|assess)\b/i
const reuse=/沿用|复用|保持|保留|不变|无变化|照旧|只(?:需|要)?调用|(?:接入|调用|使用|基于|按照|遵循|利用)(?:现有|原有|已有|既有|当前)|\b(?:reuse|unchanged|keep|retain|preserve|(?:use|using|via|consume|call|follow) (?:the )?(?:current|existing))\b/i
const negated=/不(?:要|再|用|得|能|应该|需要|必|允许|会|做|动|改|变更|调整|迁移|重构|涉及|修改|影响|新增)|禁止|严禁|无需|避免|勿|别(?:再|去|改|动|重构|修改)|\b(?:do not|don't|must not|never|without|avoid|no changes? to|not (?:change|modify|touch|alter|update|migrate|refactor))\b/i
const readRequest=/^(?:请|只|仅|帮我|先|麻烦|\s)*(?:如何|怎么|能否|想(?:了解|知道|咨询|问)|评审|审查|验证|检查|分析|评估|只读|咨询|解释|讲解|讨论)|^(?:please )?(?:how|should we|review|inspect|evaluate|explain|analy[sz]e|verify|check|discuss|audit|plan)\b/i
const proposal=/^(?:请|帮我|先|麻烦|\s)*(?:提供|给出|输出|列出|讲解|讨论|设计|编写|做).{0,80}(?:方案|建议|报告|清单|计划)/
const phased=/(?:然后|再|并|后|\bthen\b|\band\b)\s*(?:实际|继续|请)?(?:(?:把|将)[^,。;\n]{1,40})?(?:修改|改|调整|更新|新增|替换|实施|实现|重构|迁移|change|implement|update|migrate|refactor)/i

// Distinguish changing a contract from using it. Keep the verb and object in
// the same instruction so "fix X, leave Y alone" never becomes "change Y".
const sharedContract=/(?:公共|公用|共享|共用|通用|全局|统一|公开|对外|跨模块|跨系统|底层|核心).{0,12}(?:接口|api|契约|协议|事件|服务|数据|模型|状态|生命周期|编号|标识|结构)/i
const structure=/(?:系统|模块|服务)(?:之间|间|的)?(?:边界|依赖|职责|划分|通信协议)|依赖方向|(?:数据|状态|资源)(?:的)?(?:归属|所有权|写入权|唯一来源)|事件总线|(?:底层|基础|核心)(?:设施|依赖)|框架|架构/
const englishContract=/\b(?:shared|public|global|common|cross[- ](?:module|system)|external|core)\b.{0,38}\b(?:apis?|interfaces?|contracts?|protocol|events?|service|state|data|schema|lifecycle)\b/i
const englishStructure=/\b(?:(?:module|system|service) boundar(?:y|ies)|(?:data|state|resource) ownership|dependency direction|event bus|framework|architecture|infrastructure)\b/i
const boundary=part=>[sharedContract,structure,englishContract,englishStructure].some(pattern=>pattern.test(part))
const storage=/(?:存档|存储|序列化|持久化|数据库).{0,6}(?:结构|格式|schema|版本|字段|模型|协议|兼容(?:性|策略|规则)?)|\b(?:save(?:game| file)?|serialization|storage|database|persisted data) (?:schema|format|version|structure|model|compatibility)\b/i
const migrate=/(?:迁移|转换|升级).{0,12}(?:存档|旧数据|历史数据|持久化数据)|(?:存档|旧数据|历史数据).{0,8}(?:迁移|升级)|\b(?:migrate|convert|upgrade)\b.{0,32}\b(?:save[s]?|savegame[s]?|legacy data|persisted data)\b/i
const sharedState=/(?:让|将|使|和|与|多个|各个|跨).{0,16}(?:共用|共享|统一).{0,12}(?:数据|状态|编号|存档|写入|模型|资源池)|(?:数据|状态|存档).{0,8}改由|\b(?:share|centralize|consolidate)\b.{0,22}\b(?:data|state|ownership|persistence)\b/i
const foundation=/(?:从零|从0|从头).{0,20}(?:项目|工程|游戏|框架|架构)|(?:新建|创建|搭建|初始化|启动|建立).{0,12}(?:新(?:的)?|游戏|unity\s*)(?:项目|工程)|\b(?:start|create|initialize|bootstrap|build)\b.{0,22}\b(?:new (?:unity )?(?:project|game)|(?:project|game) from scratch)\b/i
const broad=/跨(?:多个)?(?:系统|模块|场景)|多(?:系统|模块)联动|整体重构|(?:重构|重做|改造).{0,10}(?:系统|模块|项目|工程)|全局|底层|公共接口|共享接口|接口签名|\b(?:cross[- ](?:system|module)|system[- ]wide|architectural|breaking change|refactor.{0,20}system)\b/i
const newSystem=/(?:新增|增加|新建|创建|开发|实现|制作|搭建|做一套).{0,14}(?:系统|整套模块)|\b(?:add|create|build|implement)\b.{0,24}\bsystem\b/i
const contractFile=/(?:^|\/)(?:contracts?|interfaces?|publicapi|migrations?|schemas?)(?:\/|\.cs$)|(?:Contract|SaveData|SaveSchema|SaveMigration)\.cs$|\.asmdef$|^(?:Packages\/manifest\.json|ProjectSettings\/)/i
const isPotentialContract=path=>contractFile.test(path)||/(?:^|\/)I[A-Z][a-zA-Z0-9]*\.cs$/.test(path)
const consumer=/(?:接口|api)\s*(?:的)?(?:调用|使用方)|(?:框架|架构)(?:下|中|内)的|(?:调用|接入|使用|通过|对接).{0,16}(?:接口|api)|(?:内部|私有|本地)接口|\b(?:callers?|consumers?) of\b|\b(?:use|using|call|calling|via)\b.{0,30}\b(?:apis?|interfaces?)\b/i
const documentation=/(?:接口|api|架构|框架)(?:的)?(?:说明|文档)|(?:文档|说明书)(?:里|中)的|\b(?:documentation|docs) (?:on|for|of)\b/i

function clauses(text){
  const parts=text.split(/[,。;!?\n]|\.\s|而是|但是?|同时|还要|并且|前提下|基础上|情况下|并(?=[改修重增迁更替调沿保复])|\b(?:and|but|then|instead)\b/i)
  const result=[]
  for(const part of parts){
    const clause=part.split(negated,1)[0].trim()
    if(!clause)continue
    // "公共接口不得改变" places the excluded object before the negation.
    if(negated.test(part)&&!alters(clause)&&boundary(clause))continue
    result.push(clause)
  }
  return result
}

// Reusing a framework does not preclude changing an API. Isolate the
// requested change from preceding reuse and trailing compatibility clauses.
function changedScope(clause){
  const action=change.exec(clause)||englishChange.exec(clause)
  if(!action)return ''
  const prefix=clause.slice(0,action.index)
  const start=reuse.test(prefix)||/(?:通过|使用|调用|接入|对接)$/.test(prefix)?action.index:0
  const scope=clause.slice(start).split(reuse,1)[0]
  if(consumer.test(scope)||!alters(scope))return ''
  return boundary(scope)||storage.test(scope)||migrate.test(scope)||foundation.test(scope)?scope:''
}

function assess(text,knownReuse=false){
  let review='',system=false
  let usesExisting=knownReuse||negated.test(text)&&boundary(text)
  for(const part of clauses(text)){
    const existing=reuse.test(part)||consumer.test(part)
    usesExisting||=existing
    system||=newSystem.test(part)
    const clause=existing?changedScope(part):part
    if(!clause||documentation.test(clause))continue
    const changing=alters(clause)
    let reason=''
    if(foundation.test(clause))reason='需要确定新项目的基础架构'
    else if(migrate.test(clause)||changing&&storage.test(clause))reason='涉及存档迁移或持久化格式变更'
    else if(sharedState.test(clause))reason='涉及多个系统共享数据或状态的归属'
    else if(changing&&boundary(clause))reason='涉及公共接口、模块边界或基础架构变更'
    if(reason&&!uncertain.test(clause))return {level:'required',reason}
    if(reason||broad.test(clause)||uncertain.test(clause)&&(boundary(clause)||storage.test(clause))||
      (changing||uncertain.test(clause))&&/(?:接口|契约|\b(?:api|interface|contract)\b)/i.test(clause))
      review='需确认是否改变已有接口或跨模块约定'
  }
  if(!review&&system&&!usesExisting)review='新系统与现有框架的关系尚不明确'
  if(review)return {level:'review',reason:review}
}

export function architectureImpact({prompt='',goal,rows=[],writable=false,feedback=''}={}){
  const original=request(goal?.original),current=request(prompt),latest=current||original
  const none={level:'none',reason:'本次没有项目开发变更'}
  const edits=(goal?.targets||[]).filter(t=>t.action!=='preserve')
  const owners=rows.filter(r=>r.action!=='keep'&&r.role!=='architect'&&
    (r.kind==='implementation'||['write','full'].includes(r.access)||edits.some(t=>t.role===r.role))&&
    !goal?.outputs?.some(o=>o.role===r.role))
  // A pure knowledge delivery is typed as implementation but has no writer.
  if(!edits.length&&(goal?.outputs?.length||knowledgeIntent(latest))&&!owners.length)return none
  const intent=inferKind(latest)
  const asksForChange=clauses(latest).some(c=>alters(c)||foundation.test(c)||sharedState.test(c)||/修复|\bfix\b/i.test(c))
  // "Do not edit the project" is read-only. "Do not edit the API, adjust
  // the button" still has a separate, positive development instruction.
  const limitedBan=asksForChange&&(/\bdo not (?:modify|edit) (?!the (?:project|code|files?)\b)/i.test(latest)||
    /(?:接口|框架|存档|架构)(?:不要|不得|禁止|无需)(?:修改|改动|变更)/.test(latest))
  const thenImplement=phased.test(latest)
  const instruction=thenImplement?latest.replace(/^(?:请)?先(?:分析|评估)/,''):latest
  if(/^(?:请)?只读/.test(latest)||!limitedBan&&explicitReadOnly(instruction))return none
  if((readRequest.test(latest)||proposal.test(latest))&&!thenImplement)return none
  if(!edits.length&&!owners.length&&!writable&&goal?.kind!=='implementation'&&
    (intent==='verification'&&!thenImplement||intent!=='implementation'&&!asksForChange&&!feedback))return none
  const requests=new Set([original,current,feedback,...owners.map(r=>r.feedback)])
  const instructions=new Set([...requests,...(goal?.criteria||[]),...owners.flatMap(r=>[r.task,r.criterion])])
  // An abbreviated assignment ("implement the check-in system") need not
  // repeat the user's reuse constraints. Always evaluate new requests afresh.
  const knownReuse=[original,current].some(text=>reuse.test(text)||consumer.test(text))
  let review
  for(const value of instructions){
    if(!value)continue
    const result=assess(request(value),knownReuse&&!requests.has(value))
    if(result?.level==='required')return result
    if(result)review=result
  }
  if(review)return review
  if(edits.some(t=>isPotentialContract(t.path||'')))
    return {level:'review',reason:'目标文件可能影响共享契约、项目依赖或持久化数据'}
  return {level:'local',reason:'改动沿用现有约定，未发现跨模块设计变更'}
}
