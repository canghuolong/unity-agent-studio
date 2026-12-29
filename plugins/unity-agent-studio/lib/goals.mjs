// Shared by the review form and the server. Text can flag an inconsistent
// proposal, but cannot authorize a writer, invent a scope or count a test.
import {accessChoices,goalKinds,nameOf,outputTypes,targetActions} from './dispatch.mjs'

const writeBan=/(?:不(?:得|要|可|允许|能)?|禁止|严禁|无需|避免|勿)\s*(?:实际|直接|对项目进行)?(?:写入|写文件|改动|修改|更改|变更)(?:任何)?(?:项目|工程|源|实际)?(?:文件|代码|项目|工程)?[ \t]*(?:$|[\n，。；,;.、]|或)|\b(?:read.only|do not (?:write|modify|edit))\b/i
const advice=/(?:只|仅)(?:需|需要|做|要|给出?|提供|输出|提出|编写|提交|交付|生成|出|列出)?(?:分析|梳理|讨论|建议|咨询|[^\n，。；]{0,18}(?:清单|方案|计划|报告|思路|补丁))|(?:咨询|方案|建议|分析)\s*(?:即可|就行)|\b(?:analysis|plan|proposal) only\b/i
const phased=/(?:然后|后|并|再|接着|最终|还要)\s*(?:立即|实际|直接|落地|完成|进行)?(?:(?:把|将)[^，。；\n]{1,60})?(?:实施|动手|实现|改动|修改|删除|删掉|移除|清理|修复|落地)|先.{0,40}(?:再|后)(?:写入|去做|执行)/
const remove=/(?:删除|删掉|移除|清除|去掉|彻底清理|一点不留|\b(?:delete|remove)\b)/i
const verification=/^(?:请|帮我|只读|仅|只|先|麻烦|\s)*(?:检查|验证|核对|复核|审查|审阅|评审|跑测试|回归测试|测试|review\b|verify\b)/i
const implement=/(?:实际|直接|落地)?(?:实施|实现|写入项目|改代码|改项目|修复|新增|添加|重构)|(?:修改|调整|优化|改动|改为|改成|清理|接入|开发|制作|改造).{0,48}(?:Assets[\\/]|Packages[\\/]|ProjectSettings[\\/]|代码|脚本|工程|项目|模块|配置|文件|组件|玩法|功能|系统|界面|入口|技能|脚本|打击感|场景)|(?:做|开发)一套.+系统|\b(?:implement|fix|refactor)\b/i
const changeContract=/(?:修改|改动|调整|变更|改变|替换|迁移|改造|重写|升级|重做|改成|改为|拆分|合并|更新|重新划分|统一)[^，。；\n]{0,40}(?:接口|API\b|数据归属|所有权|模块边界|依赖方向|框架|架构|存档|序列化(?:格式|字段)|物品编号)/i
const newFoundation=/(?:从零|从头|从0)(?:开始)?(?:搭建|创建|新建|开发|实现|构建)[^，。；\n]{0,32}(?:项目|工程|框架|架构|游戏)|(?:创建|新建|搭建)[^，。；\n]{0,14}(?:新|Unity\s*|游戏)(?:工程|项目)|(?:让|使|将)[^，。；\n]{0,24}(?:共用|共享|统一)[^，。；\n]{0,12}(?:数据|状态|编号|存档)/i
const changeContractEn=/^(?:please\s+)?(?:change|modify|replace|update|migrate|move|create|build)\b.{0,48}\b(?:apis?|interfaces?|framework|saves?|save format|save data|data ownership|new (?:unity )?project)\b/i
const positive=text=>text.replace(/(?:不要|禁止|无需|不得|不必|不能|不需要|不允许|别|不)(?:再|直接|实际)?(?:删除|删掉|移除|清除|去掉|清理|修改|修复|实现|新增|改动|开发|实施|调整|变更|改变|替换|迁移|改造|重写|升级|重做|改成|改为|拆分|合并|更新|重新划分|统一|创建|新建|搭建|让|使|将)/g,'')

// Producer guidance appended below the request describes the specialist or
// the planning step. It must not change the user's requested deliverable.
const requestOf=text=>String(text||'').split(/\n(?:本次专业方向 · |参考场景 · |规划时保留负责实际修改的成员|先明确需求边界、|按需求选择必要角色)/,1)[0].trim()
const publication=/(?:写入|录入|添加到|新增到|保存到|存入|导入|收录到|补充到|同步到|更新|补充|新增|维护)[^，。；\n]{0,18}(?:项目资料|知识库|知识条目)|(?:项目资料|知识库|知识条目)[^，。；\n]{0,16}(?:写入|录入|新增|入库|导入|收录)|(?:知识|文档|资料).{0,12}入库/
const nomination=/(?:提交|提名|提出|生成|创建|新增|添加|提为).{0,8}知识候选/
const forbidden=/(?:禁止|不要|不得|不能|不允许|无需|不必|不)(?:实际|直接|自动)?(?:写入|导入|录入|修改|变更|提交|创建|新增|更新|入库)[^，。；\n]{0,12}(?:知识库|项目资料|知识条目)|(?:禁止|不要|不得|无需|不)入库/
const noCandidate=/(?:禁止|不要|不得|不能|不允许|无需|不必|不)(?:提交|提名|提出|生成|创建|新增|添加|提为).{0,8}知识候选/
const noFiles=/(?:禁止|不要|不得|不能|不允许|无需|不必|不)\s*(?:实际|直接)?(?:写入|改动|修改|变更|更改)\s*(?:任何)?(?:Unity\s*|项目|工程|源)?(?:文件|代码|脚本)/ig
const readProject=/^(?:请|以|仅|使用|\s)*(?:只读项目|只读访问项目|只读模式)(?:权限)?[，。,、\s]*/
const afterReview=/(?:批准|审核)(?:通过)?后(?:由工作台)?(?:才|再)?(?:入库|写入)/
function knowledgeRequest(text){
  const instruction=text.replace(noFiles,'').replace(readProject,'')
    .replace(/(?:禁止|不得|不能|不要|不)(?:修改|覆盖|合并|删除|、|或)+(?:任何)?(?:已有|现有|原有)(?:条目|知识)/g,'')
    .replace(/(?:重复|冲突|已有覆盖|证据不足)(?:的)?(?:内容|条目|主题)?不写入/g,'')
  return afterReview.test(instruction)?
    instruction.replace(/(?:禁止|不要|不得|不能|不允许|不)(?:直接|自行)(?:写入|修改)(?:项目)?(?:知识库|知识条目|资料)/g,''):instruction
}
const reportOnly=text=>writeBan.test(text)||!phased.test(text)&&
  (advice.test(text)||/^(?:请|帮我|麻烦|\s)*(?:分析|评估|咨询|解释|讨论|只读)/.test(text))
// Recognizing a workbench request can suggest a target. Only the reviewed
// contract enables the proposal tool. It never enables a file writer.
export function knowledgeIntent(prompt){
  const text=knowledgeRequest(requestOf(prompt))
  if(noCandidate.test(text)||reportOnly(text)||/^(?:请|帮我|麻烦|\s)*(?:如何|怎么|能否)|(?:建议|方案|计划|清单)[？?。]?$/.test(text))return
  if(verification.test(text)&&!/(?:然后|并|后|再)(?:将|把)?.{0,20}(?:写入|提交|导入|录入|入库)/.test(text))return
  if((publication.test(text)||nomination.test(text)&&afterReview.test(text))&&!forbidden.test(text))return 'knowledge'
  if(nomination.test(text))return 'candidate'
}
function advisoryKnowledge(request){
  if(!forbidden.test(request)&&!noCandidate.test(request))return false
  const other=positive(request.replace(forbidden,'').replace(noCandidate,''))
  return !implement.test(other)&&!remove.test(other)&&!phased.test(other)
}
export function explicitReadOnly(prompt){
  const request=requestOf(prompt)
  return !knowledgeIntent(request)&&(reportOnly(request)||advisoryKnowledge(request))
}
export function inferKind(prompt){
  const request=requestOf(prompt)
  if(knowledgeIntent(request))return 'implementation'
  if(verification.test(request)&&!phased.test(request)&&!/(?:同时|且)(?:修复|修改|删除|实施|实现)/.test(request))return 'verification'
  if(reportOnly(request)||advisoryKnowledge(request))return 'report'
  if(phased.test(request))return 'implementation'
  if(/^(?:请|帮我|先|想问|麻烦|\s)*(?:如何|怎么|能否|分析|评估|梳理|设计|讨论|给出|提供|列出|解释|咨询)|(?:方案|建议|分析|计划|清单)[？?。]?$/.test(request))return 'report'
  const intent=positive(request)
  return remove.test(intent)||implement.test(intent)||changeContract.test(intent)||
    newFoundation.test(intent)||changeContractEn.test(intent)?'implementation':'report'
}

const field=(s,max)=>typeof s==='string'&&s.trim()&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s)
const list=(value,limit,label)=>{
  if(value===undefined)return []
  if(!Array.isArray(value)||value.length>limit)throw Error(label+'最多 '+limit+' 项')
  return value
}
export const hasFileChanges=goal=>goal.targets.some(t=>t.action!=='preserve')
export const outputFor=(goal,role)=>goal?.outputs?.find(o=>o.role===role)
export const onlyOutputs=goal=>!!goal?.outputs?.length&&!hasFileChanges(goal)

// Older drafts have no outputs field. Suggest once in the review form,
// without changing the saved request or undoing a user's explicit removal.
export function suggestOutputs(goal,rows){
  if(goal.kind!=='implementation'||goal.outputs!==undefined||hasFileChanges(goal))return goal
  const type=knowledgeIntent(goal.original)
  const owners=rows.filter(r=>r.kind==='implementation')
  if(!type||owners.length!==1)return goal
  const {role,criterion}=owners[0]
  return {...goal,outputs:[{role,type,scope:criterion||'项目文档中的缺失知识',minimum:1}]}
}

export function assignment(row,agents,goal,safe=false){
  if(row.role==='architect')return {task:'',criterion:'',dependsOn:[],...row,access:'read',kind:'report'}
  const choices=accessChoices(agents[row.role]?.access)
  const file=goal.kind==='implementation'&&goal.targets.some(t=>t.role===row.role&&t.action!=='preserve')
  const kind=row.kind||((file||outputFor(goal,row.role))?'implementation':['test','review'].includes(row.role)?'verification':'report')
  const read=choices.includes('read')?'read':'isolated'
  const revoked=row.access!==undefined&&!choices.includes(row.access)
  const access=kind!=='implementation'||!file||safe||revoked||explicitReadOnly(goal.original)||outputFor(goal,row.role)
    ?read:row.access??choices[0]
  return {task:'',criterion:'',dependsOn:[],...(row.role==='audio'&&{renderAudio:true}),...row,access,kind}
}

function checkedOutputs(outputs){
  const seen=new Set()
  return list(outputs,6,'非文件目标').map(item=>{
    const {role,type,scope,minimum}=item||{}
    if(!outputTypes.includes(type)||typeof role!=='string'||!role||seen.has(role)||
      !field(scope,180)||!Number.isInteger(minimum)||minimum<1||minimum>3||
      Object.keys(item).some(k=>!['role','type','scope','minimum'].includes(k)))
      throw Error('非文件目标须指定唯一责任人、有效知识类型、1 至 180 字的主题范围和 1 至 3 条交付数量')
    seen.add(role)
    return {role,type,scope:scope.trim(),minimum}
  })
}
export function draftGoal({prompt,criteria=[],goal,rows=[],role}){
  const inferred=inferKind(prompt)
  const proposed=goal?.kind??(rows.some(r=>r.kind==='implementation')?'implementation':inferred)
  if(!goalKinds.includes(proposed))throw Error('请选择有效的交付类型')
  const kind=inferred==='implementation'||explicitReadOnly(prompt)?inferred:proposed
  const checks=[...new Set([...criteria,...list(goal?.criteria,10,'验收条件')])]
  if(checks.length>10||checks.some(c=>!field(c,180)))throw Error('验收条件最多 10 条，每条 1 至 180 字')
  const targets=kind==='implementation'?list(goal?.targets,256,'目标范围').map(t=>({
    role:t?.role??role,action:t?.action,path:t?.path??'',...(t?.absent!==undefined&&t.absent!==''&&{absent:t.absent})
  })):[]
  const tests=list(goal?.tests,10,'必测项').map(t=>({mode:t?.mode,filter:t?.filter??''}))
  if(targets.some(t=>typeof t.role!=='string'||typeof t.path!=='string'||typeof t.action!=='string'||t.absent!==undefined&&typeof t.absent!=='string'))
    throw Error('目标范围格式无效，请核对责任人、路径和变更方式')
  if(tests.some(t=>typeof t.mode!=='string'||typeof t.filter!=='string'))throw Error('必测项格式无效，请核对模式和筛选范围')
  const outputs=kind==='implementation'&&goal?.outputs!==undefined?checkedOutputs(goal.outputs):undefined
  return {kind,original:prompt,criteria:checks,targets,tests,...(outputs&&{outputs})}
}

const excluded=/^(?:Library|Temp|Logs|obj|Builds?|UserSettings|node_modules|__pycache__)$|^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i
export function checkTargetPath(path,preserve=false){
  const parts=typeof path==='string'?path.replace(/^repo:/,'').split('/'):[]
  const reference=preserve&&/^repo:.+\.(?:md|markdown)$/i.test(path)&&!parts.some(p=>/^(?:private|secrets?|credentials?)$/i.test(p))
  if(!field(path,360)||!reference&&!/^(?:(?:Assets|Packages|ProjectSettings)\/|(?:repo:)?(?:(?:Tools|docs)\/|README\.md$))/.test(path)||
     parts.some(p=>!p||/^[. ]|[. ]$|[\\:*?"<>|]/.test(p)||excluded.test(p))||/\.log$/i.test(path))
    throw Error('请填写具体的 Unity 相对路径，仓库根工具或文档须用 repo:Tools/… 或 repo:docs/… 明确指定')
  return path
}

const writable=row=>row.access==='write'||row.access==='full'
const label=row=>(nameOf(row.role)||'所选角色')+' Agent · '
const proposalOnly=text=>reportOnly(text)||/只读|(?:方案|计划|清单|建议|报告|补丁).{0,12}(?:完整|覆盖|齐全|可审阅|评审|详尽)|(?:覆盖|完整|给出|提供|输出|列出|编写|整理|提交).{0,12}(?:方案|计划|清单|建议|报告|补丁)/.test(text)&&!phased.test(text)
const source=/^(?:Assets|Tools)\/.+\.(?:cs|shader|compute|cginc|hlsl|js|mjs|ts|py)(?:\.meta)?$/i
const document=/^(?:repo:)?(?:docs\/|README\.md$)|\.(?:md|rst|txt)$/i

function checkRemoval(request,edits,targets){
  const deleted=edits.filter(t=>t.action==='delete')
  const entry=edits.some(t=>t.absent)||deleted.some(t=>/entry|menu|register|入口|注册/i.test(t.path))
  const module=/(?:玩法|模块|一点不留)/.test(request)
  if(!deleted.length&&(module||!entry))throw Error('原始目标要求删除，请指定要删除的文件或模块目录')
  if(module&&deleted.every(t=>document.test(t.path)||/\.meta$/i.test(t.path)))
    throw Error('请明确要删除的模块范围，不能只移除文档或 .meta')
  if(module&&/彻底|完整|全部|一点不留/.test(request)&&deleted.every(t=>/\.[a-z0-9]+$/i.test(t.path)))
    throw Error('请核实整项删除范围，列出完整模块目录，文件和配套 .meta 不能代替目录核查')
  if((/入口|注册|一点不留/.test(request)||module&&/彻底|完整|全部/.test(request))&&!entry)
    throw Error('请单列要清理的入口或注册文件，填写需清除的文本或指定删除该入口')
  if(/(?:保留|不动|不要改动|不得修改).{0,20}(?:共享|公共|共用)(?:文件|资源|代码|目录|功能)/.test(request)&&!targets.some(t=>t.action==='preserve'))
    throw Error('请标明原始目标中要保留的共享文件或资源')
}

function checkOutputs(request,outputs,rows,edits){
  const intent=knowledgeIntent(request)
  if(!outputs.length){
    if(intent)throw Error('请为项目知识添加非文件目标，明确责任人、主题和交付数量')
    return
  }
  if(!intent)throw Error('非文件实施需要明确的知识入库或提交候选要求，不能替代文件实施')
  if(!outputs.some(o=>o.type===intent)||intent==='candidate'&&outputs.some(o=>o.type==='knowledge'))
    throw Error('请保留原始知识库入库或候选要求')
  if(edits.length&&(readProject.test(request)||request.replace(noFiles,'')!==request))throw Error('原始要求禁止修改项目文件')
  const positiveRequest=positive(knowledgeRequest(request))
  if(!edits.length&&/(?:删除|移除|清除|开发|修改|调整|改动|新增|创建|添加|编辑|改造|写入).{0,32}(?:Assets\/|Packages\/|ProjectSettings\/|代码|脚本|组件|玩法|逻辑|功能|系统|场景|文件|模块|入口)|修复|重构|改代码|改项目|实现(?!知识|入库)|\b(?:fix|implement|refactor)\b/i.test(positiveRequest))
    throw Error('知识目标不能代替项目变更，请保留文件目标和必测范围')
  for(const {role,type} of outputs){
    const row=rows.find(r=>r.role===role)
    if(!row||row.kind!=='implementation')throw Error(nameOf(role)+' Agent · 非文件目标须指定清单中的实际实施角色')
    if(edits.some(t=>t.role===role))throw Error(label(row)+'请将文件写入和知识交付分给不同成员')
    if(row.access!=='read')throw Error(label(row)+'知识交付需要只读项目权限，条目由工作台审核后写入')
    for(const text of [row.task,row.criterion,row.feedback||'']){
      const instruction=knowledgeRequest(text)
      if(reportOnly(instruction)||noCandidate.test(instruction)||type==='knowledge'&&forbidden.test(instruction))
        throw Error(label(row)+'实施任务与知识目标冲突，请保留只读限制并核对交付要求')
    }
  }
}

export function validateGoal(goal,rows){
  const {original,kind,targets,tests,criteria}=goal
  const outputs=checkedOutputs(goal.outputs)
  if(rows.some(r=>r.role==='architect'&&(r.kind!==undefined&&r.kind!=='report'||r.access!==undefined&&r.access!=='read'))||
    targets.some(t=>t.role==='architect')||outputs.some(o=>o.role==='architect'))
    throw Error('架构师仅能以只读权限交付架构方案，不能负责文件或知识目标')
  const request=requestOf(original)
  if(!goalKinds.includes(kind)||!request)throw Error('请确认原始目标和交付类型')
  if(kind!=='implementation'){
    if(inferKind(request)==='implementation')throw Error('原始目标要求实际实施，请恢复实施步骤和验证要求')
    // A generic analysis prompt may be run under an explicitly approved
    // profile. An actual no-write instruction always takes precedence.
    const restricted=writeBan.test(request)||advice.test(request)||/^只读/.test(request)||advisoryKnowledge(request)||
      reportOnly(request)&&(remove.test(request)||implement.test(request))
    const writer=rows.find(row=>row.kind==='implementation'||restricted&&writable(row))
    if(writer||targets.length||outputs.length)throw Error((writer?label(writer):'')+'方案或审查不能代替实施，请核对原始要求并使用只读权限')
    return
  }
  if(explicitReadOnly(request))throw Error('原始要求限制为只读方案，请保留用户限制')
  if(targets.some(t=>!rows.some(r=>r.role===t.role)))throw Error('目标文件的责任角色不在当前清单，请重新指定责任人')
  const edits=targets.filter(t=>t.action!=='preserve')
  checkOutputs(request,outputs,rows,edits)
  const implementers=rows.filter(r=>r.kind==='implementation'||!r.kind&&edits.some(t=>t.role===r.role))
  if(!implementers.length){
    const candidate=rows.find(r=>edits.some(t=>t.role===r.role))||rows.find(writable)||rows[0]
    throw Error((candidate?label(candidate):'')+'仅交付方案或审查无法完成开发目标，请指定实际实施的责任人、范围和写入权限')
  }
  const unassigned=rows.find(r=>writable(r)&&!implementers.includes(r)&&r.action!=='keep')
  if(unassigned)throw Error(label(unassigned)+'未分配实施范围，请改为只读或明确本次变更职责和路径')
  for(const row of implementers){
    if(!row.criterion?.trim()&&!criteria.length)throw Error(label(row)+'请填写可核对的实施验收条件')
    if(outputFor(goal,row.role))continue
    if(!writable(row))throw Error(label(row)+'实际实施需要本次批准的写入权限，请调整分工或重新审核权限')
    if(proposalOnly(row.task)||proposalOnly(row.criterion)||proposalOnly(row.feedback||''))
      throw Error(label(row)+'实施任务或验收标准只要求方案或禁止写入，请保留限制并另行安排实际实施步骤')
    if(!edits.some(t=>t.role===row.role))throw Error(label(row)+'请明确目标文件范围和预期新增、修改或删除操作')
  }
  const paths=new Map()
  for(const target of targets){
    const {role,path,action,absent}=target
    const row=rows.find(r=>r.role===role)
    if(!targetActions.includes(action))throw Error(label(row)+'请选择目标文件的变更方式')
    try{checkTargetPath(path,action==='preserve')}catch(e){throw Error(label(row)+e.message)}
    const key=path.toLowerCase()
    for(const [other,prior] of paths){
      if(other===key||prior==='delete'&&key.startsWith(other+'/')||action==='delete'&&other.startsWith(key+'/'))
        throw Error(label(row)+'路径重复或目标冲突，请核对 '+path)
    }
    paths.set(key,action)
    if(absent!==undefined&&absent!==''&&(action!=='modify'||!field(absent,180)))throw Error(label(row)+'清除文本只适用于修改，限 1 至 180 字')
    if(action==='preserve')continue
    if(!implementers.includes(row))throw Error(label(row)+'负责变更的角色须标明实际实施，并核对本次写入权限')
    const audio=row.role==='audio'&&row.renderAudio!==false
    if(row.access==='write'&&!(audio?/^Assets\/.+\.wav(?:\.meta)?$/i:source).test(path))
      throw Error(label(row)+'普通写入不能覆盖 '+path+'，请核实具体源码范围或改派给已获相应权限的角色')
  }
  if(edits.length&&edits.every(t=>document.test(t.path))&&!/文档|说明书|README|\.md\b|\.txt\b/i.test(request))
    throw Error('仅修改文档无法完成实施目标，请核对目标文件范围')
  if(remove.test(positive(outputs.length?knowledgeRequest(request):request)))checkRemoval(request,edits,targets)
  if(edits.length&&!tests.length)throw Error('文件实施须明确 Unity 必测模式与筛选范围，请添加必测项')
  for(const mode of ['PlayMode','EditMode']){
    const named=new RegExp('(?:必须|必测|要求|至少|运行|执行|通过).{0,20}'+mode+'|'+mode+'.{0,12}(?:必测|必须|全部通过)','i')
    if([request,...criteria,...rows.map(r=>r.criterion)].some(c=>named.test(c))&&!tests.some(t=>t.mode===mode.toLowerCase()))
      throw Error('验收标准要求 '+mode+'，请补全对应必测项')
  }
  const scopes=new Set()
  for(const {mode,filter} of tests){
    if(!['editmode','playmode'].includes(mode)||typeof filter!=='string'||filter.length>160||/^\s*-|[\x00-\x1f\x7f]/.test(filter))
      throw Error('必测模式或筛选范围无效，请确认 EditMode 或 PlayMode 及筛选范围')
    const key=mode+':'+filter.trim()
    if(scopes.has(key))throw Error('请删除重复必测项')
    scopes.add(key)
  }
}

// A planner may suggest additional tests, but a user-supplied contract
// from the start of this plan cannot be silently replaced at approval.
export function validateOriginal(goal,original){
  if(!original)return
  if(original.kind==='implementation'&&goal.kind!=='implementation')throw Error('原始目标要求实际实施，不能改为方案或咨询')
  for(const item of original.outputs||[]){
    const current=outputFor(goal,item.role)
    if(!current||current.type!==item.type||current.scope!==item.scope||current.minimum<item.minimum)
      throw Error('请保留原始非文件目标、责任人和最低数量 · '+item.scope)
  }
  for(const need of original.tests){
    if(!goal.tests.some(t=>t.mode===need.mode&&t.filter===need.filter))
      throw Error('缺少原始必测项 · '+need.mode+' · '+(need.filter||'全部用例'))
  }
  for(const target of original.targets){
    if(!goal.targets.some(t=>t.path===target.path&&t.action===target.action&&(!target.absent||t.absent===target.absent)))
      throw Error('请保留原始目标范围和清理要求 · '+target.path)
  }
}
