// Shared by the review form and the server. Text can flag an inconsistent
// proposal, but cannot authorize a writer, invent a scope or count a test.
import {goalKinds,nameOf,targetActions} from './dispatch.mjs'

const writeBan=/(?:不(?:得|要|可|允许|能)?|禁止|严禁|无需|避免|勿)\s*(?:实际|直接|对项目进行)?(?:写入|写文件|改动|修改|更改|变更)(?:任何)?(?:项目|工程|源|实际)?(?:文件|代码|项目|工程)?[ \t]*(?:$|[\n，。；,;.、]|或)|\b(?:read.only|do not (?:write|modify|edit))\b/i
const advice=/(?:只|仅)(?:需|需要|做|要|给出?|提供|输出|提出|编写|提交|交付|生成|出|列出)?(?:分析|梳理|讨论|建议|咨询|[^\n，。；]{0,18}(?:清单|方案|计划|报告|思路|补丁))|(?:咨询|方案|建议|分析)\s*(?:即可|就行)|\b(?:analysis|plan|proposal) only\b/i
const phased=/(?:然后|后|并|再|接着|最终|还要)\s*(?:立即|实际|直接|落地|完成|进行)?(?:(?:把|将)[^，。；\n]{1,60})?(?:实施|动手|实现|改动|修改|删除|删掉|移除|清理|修复|落地)|先.{0,40}(?:再|后)(?:写入|去做|执行)/
const remove=/(?:删除|删掉|移除|清除|去掉|彻底清理|一点不留|\b(?:delete|remove)\b)/i
const verification=/^(?:请|帮我|只读|仅|只|先|麻烦|\s)*(?:检查|验证|核对|复核|审查|审阅|评审|跑测试|回归测试|测试|review\b|verify\b)/i
const implement=/(?:实际|直接|落地)?(?:实施|实现|写入项目|改代码|改项目|修复|新增|添加|重构)|(?:修改|调整|优化|改动|改为|改成|清理|接入|开发|制作|改造).{0,48}(?:Assets[\\/]|Packages[\\/]|ProjectSettings[\\/]|代码|脚本|工程|项目|模块|配置|文件|组件|玩法|功能|系统|界面|入口|技能|脚本|打击感|场景)|(?:做|开发)一套.+系统|\b(?:implement|fix|refactor)\b/i
const positive=text=>text.replace(/(?:不要|禁止|无需|不得|不必|不能|不需要|不允许|别|不)(?:再|直接|实际)?(?:删除|删掉|移除|清除|去掉|清理|修改|修复|实现|新增|改动|开发|实施)/g,'')

// Producer guidance appended below the request describes the specialist or
// the planning step. It must not change the user's requested deliverable.
const requestOf=text=>String(text||'').split(/\n(?:本次专业方向 · |参考场景 · |规划时保留负责实际修改的成员|先明确需求边界、|按需求选择必要角色)/,1)[0].trim()
const reportOnly=text=>writeBan.test(text)||!phased.test(text)&&
  (advice.test(text)||/^(?:请|帮我|麻烦|\s)*(?:分析|评估|咨询|解释|讨论|只读)/.test(text))
export const explicitReadOnly=prompt=>reportOnly(requestOf(prompt))
export function inferKind(prompt){
  const request=requestOf(prompt)
  if(verification.test(request)&&!phased.test(request)&&!/(?:同时|且)(?:修复|修改|删除|实施|实现)/.test(request))return 'verification'
  if(reportOnly(request))return 'report'
  if(phased.test(request))return 'implementation'
  if(/^(?:请|帮我|先|想问|麻烦|\s)*(?:如何|怎么|能否|分析|评估|梳理|设计|讨论|给出|提供|列出|解释|咨询)|(?:方案|建议|分析|计划|清单)[？?。]?$/.test(request))return 'report'
  const intent=positive(request)
  return remove.test(intent)||implement.test(intent)?'implementation':'report'
}

const field=(s,max)=>typeof s==='string'&&s.trim()&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s)
const list=(value,limit,label)=>{
  if(value===undefined)return []
  if(!Array.isArray(value)||value.length>limit)throw Error(label+'最多 '+limit+' 项')
  return value
}
export function draftGoal({prompt,criteria=[],goal,rows=[],role}){
  const inferred=inferKind(prompt)
  const proposed=goal?.kind??(rows.some(r=>r.kind==='implementation')?'implementation':inferred)
  if(!goalKinds.includes(proposed))throw Error('请选择有效的交付类型')
  const kind=inferred==='implementation'||reportOnly(requestOf(prompt))?inferred:proposed
  const checks=[...new Set([...criteria,...list(goal?.criteria,10,'验收条件')])]
  if(checks.length>10||checks.some(c=>!field(c,180)))throw Error('验收条件最多 10 条，每条 1 至 180 字')
  const targets=kind==='implementation'?list(goal?.targets,256,'目标范围').map(t=>({
    role:t?.role??role,action:t?.action,path:t?.path??'',...(t?.absent!==undefined&&t.absent!==''&&{absent:t.absent})
  })):[]
  const tests=list(goal?.tests,10,'必测项').map(t=>({mode:t?.mode,filter:t?.filter??''}))
  if(targets.some(t=>typeof t.role!=='string'||typeof t.path!=='string'||typeof t.action!=='string'||t.absent!==undefined&&typeof t.absent!=='string'))
    throw Error('目标范围格式无效，请核对责任人、路径和变更方式')
  if(tests.some(t=>typeof t.mode!=='string'||typeof t.filter!=='string'))throw Error('必测项格式无效，请核对模式和筛选范围')
  return {kind,original:prompt,criteria:checks,targets,tests}
}

const excluded=/^(?:Library|Temp|Logs|obj|Builds?|UserSettings|node_modules|__pycache__)$|^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i
export function checkTargetPath(path){
  const parts=typeof path==='string'?path.replace(/^repo:/,'').split('/'):[]
  if(!field(path,360)||!/^(?:(?:Assets|Packages|ProjectSettings)\/|(?:repo:)?(?:(?:Tools|docs)\/|README\.md$))/.test(path)||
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

export function validateGoal(goal,rows){
  const {original,kind,targets,tests,criteria}=goal
  const request=requestOf(original)
  if(!goalKinds.includes(kind)||!request)throw Error('请确认原始目标和交付类型')
  if(kind!=='implementation'){
    if(inferKind(request)==='implementation')throw Error('原始目标要求实际实施，请恢复实施步骤和验证要求')
    // A generic analysis prompt may be run under an explicitly approved
    // profile. An actual no-write instruction always takes precedence.
    const restricted=writeBan.test(request)||advice.test(request)||/^只读/.test(request)||
      reportOnly(request)&&(remove.test(request)||implement.test(request))
    const writer=rows.find(row=>row.kind==='implementation'||restricted&&writable(row))
    if(writer||targets.length)throw Error((writer?label(writer):'')+'方案或审查不能代替实施，请核对原始要求并使用只读权限')
    return
  }
  if(reportOnly(request))throw Error('原始要求限制为只读方案，请保留用户限制')
  if(targets.some(t=>!rows.some(r=>r.role===t.role)))throw Error('目标文件的责任角色不在当前清单，请重新指定责任人')
  const edits=targets.filter(t=>t.action!=='preserve')
  const implementers=rows.filter(r=>r.kind==='implementation'||!r.kind&&edits.some(t=>t.role===r.role))
  if(!implementers.length){
    const candidate=rows.find(r=>edits.some(t=>t.role===r.role))||rows.find(writable)||rows[0]
    throw Error((candidate?label(candidate):'')+'仅交付方案或审查无法完成开发目标，请指定实际实施的责任人、范围和写入权限')
  }
  const unassigned=rows.find(r=>writable(r)&&!implementers.includes(r)&&r.action!=='keep')
  if(unassigned)throw Error(label(unassigned)+'未分配实施范围，请改为只读或明确本次变更职责和路径')
  for(const row of implementers){
    if(!writable(row))throw Error(label(row)+'实际实施需要本次批准的写入权限，请调整分工或重新审核权限')
    if(proposalOnly(row.task)||proposalOnly(row.criterion)||proposalOnly(row.feedback||''))
      throw Error(label(row)+'实施任务或验收标准只要求方案或禁止写入，请保留限制并另行安排实际实施步骤')
    if(!edits.some(t=>t.role===row.role))throw Error(label(row)+'请明确目标文件范围和预期新增、修改或删除操作')
    if(!row.criterion?.trim()&&!criteria.length)throw Error(label(row)+'请填写可核对的实施验收条件')
  }
  const paths=new Map()
  for(const target of targets){
    const {role,path,action,absent}=target
    const row=rows.find(r=>r.role===role)
    if(!targetActions.includes(action))throw Error(label(row)+'请选择目标文件的变更方式')
    try{checkTargetPath(path)}catch(e){throw Error(label(row)+e.message)}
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
  if(edits.every(t=>document.test(t.path))&&!/文档|说明书|README|\.md\b|\.txt\b/i.test(request))
    throw Error('仅修改文档无法完成实施目标，请核对目标文件范围')
  if(remove.test(positive(request)))checkRemoval(request,edits,targets)
  if(!tests.length)throw Error('实施任务须明确 Unity 必测模式与筛选范围，请添加必测项')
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
  for(const need of original.tests){
    if(!goal.tests.some(t=>t.mode===need.mode&&t.filter===need.filter))
      throw Error('缺少原始必测项 · '+need.mode+' · '+(need.filter||'全部用例'))
  }
  for(const target of original.targets){
    if(!goal.targets.some(t=>t.path===target.path&&t.action===target.action&&(!target.absent||t.absent===target.absent)))
      throw Error('请保留原始目标范围和清理要求 · '+target.path)
  }
}
