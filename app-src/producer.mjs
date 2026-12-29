import {gameWorkflows} from '../plugins/unity-agent-studio/lib/game-workflows.mjs'
import {inferKind,knowledgeIntent} from '../plugins/unity-agent-studio/lib/goals.mjs'
import {architectureImpact} from '../plugins/unity-agent-studio/lib/architecture-impact.mjs'
import {withArchitect} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {specialties,matchSpecialties} from './specialties.mjs'
import {tuningSpec} from './tuning.mjs'

// Local hints only. Scene ids refer to reviewed templates, never to tool grants.
export const modes=[
  ['auto','自动推荐','根据目标推荐合适的分工，可随时改选。'],
  ['quick','快速','选一个专业方向，交给一位 Agent 处理。'],
  ['standard','标准','优先使用场景模板，按依赖组织成员。'],
  ['full','完整','主控先规划交付、整合与验证，再由你审核。']
]
export const scenes=[
  ['combat','打击感','combat',/打击感|战斗手感|命中停顿|受击硬直|近战反馈|攻击.{0,6}(太轻|反馈|手感)/],
  ['skill','技能制作','combat',/技能|大招|施法/],
  ['motion','UI 动效','motion',/动效|界面动画|弹窗|ui\s*动画/i],
  ['pickup','拾取反馈','vfx',/拾取|收集反馈/],
  ['balance','数值平衡','balance',/数值平衡|数值设计|经济系统|成长曲线|产消|掉落率|爆率/],
  ['tutorial','新手引导','level',/新手|引导流程|教学关/],
  ['experience','体验评审','design-review',/体验评审|心流|可玩性|玩法评审|综合评审|玩家体验/],
  ['performance','性能优化','performance',/卡顿|性能优化|掉帧|内存泄漏|性能瓶颈|帧率/],
  ['resources','资源检查','asset-review',/丢失引用|引用丢失|资源检查|资源审查|重复资源|资源引用|missing script/i],
  ['prototype','玩法原型','systems',/可玩(?!性)|原型|核心循环|玩法设计/],
  ['regression','缺陷回归','gameplay',/缺陷|修复|报错|闪退|崩溃|回归|空引用|无响应|(?:无法|不能)(?:触发|释放|施放|施法|拾取|点击|响应|加载)|\bbug\b/i],
  ['tuning','参数调整','gameplay',/调参|参数调整|调整参数|参数微调/]
].map(([id,label,direction,pattern])=>({id,label,direction,pattern}))

// Within a single request, symptoms describe the work. The feature name may
// only identify where it happens (e.g. "施法时掉帧"). Keep the UI order intact.
const diagnostics=['regression','performance','resources'].map(id=>scenes.find(s=>s.id===id))
export function goalClauses(text){
  // Exclude a whole instruction before splitting its list of objects.
  // “并且别调整技能和 UI 动效” excludes both items.
  const positive=[],negative=[]
  for(const part of text.normalize('NFKC').split(/[,。;!?\n]|而是|同时|还要|并且?/)){
    const clause=part.trim()
    if(!clause)continue
    if(/^(?:请|先|暂时|这次|本次|暂)*别|(?:不做|不改|不用|不要|不动|不需要|不使用|除外)$/.test(clause)){
      negative.push(clause)
      continue
    }
    const start=clause.search(/不(?:要|需要|做|改|制作|是|修复|考虑|用|使用|动|联调)|无需|排除|忽略|禁止/)
    if(start<0)positive.push(clause)
    else{
      const prefix=clause.slice(0,start).trim()
      if(!/^(?:请|先|暂时|这次|本次|暂)*$/.test(prefix))positive.push(prefix)
      negative.push(clause.slice(start))
    }
  }
  return {positive,negative}
}

export function excludesRole(role,negative){
  return role==='audio'&&/音效|声音|音频/.test(negative)||
    role==='art'&&/美术|特效|视觉/.test(negative)||
    role==='code'&&/写代码|程序开发|编程/.test(negative)
}

function analyzeGoal(clauses){
  const matches=new Set()
  for(const clause of clauses){
    for(const part of clause.split(/和|与|以及|、/)){
      const scene=diagnostics.find(s=>s.pattern.test(part))||scenes.find(s=>s.pattern.test(part))
      if(scene)matches.add(scene)
    }
  }
  const intent=clauses.join('，')
  // "点击技能按钮，游戏崩溃" describes one repro, even across clauses.
  const symptom=diagnostics.find(s=>matches.has(s))
  if(symptom&&!/制作|开发|设计|新增|增加|实现|优化|调整|改为|改成/.test(intent)){
    return {intent,matches:diagnostics.filter(s=>matches.has(s))}
  }
  return {intent,matches:[...matches]}
}
const byId=id=>specialties.find(s=>s.id===id)

// Preview the actual dependency graph without modifying the saved template or
// granting access. Applying the template sends only its ID, revision and goal.
export function previewWorkflow(workflow,prompt){
  const architecture=architectureImpact({prompt})
  const {tasks}=workflow
  if(architecture.level!=='required'&&architecture.level!=='review')return {tasks}
  try{
    return {tasks:withArchitect(tasks,architecture.reason),architecture}
  }catch(e){
    return {tasks,architecture,warning:e.message}
  }
}

export function recommend({goal='',mode='auto',scene,specialty,tuning},attached){
  const text=goal.trim()
  const card=scene==='tuning'?tuningSpec(tuning):null
  const request=[text,card?.text].filter(Boolean).join(' ')
  const error=card?.error||(!request?'请描述想制作或改进的内容。':request.length>5000?'目标和参数合计不能超过 5000 字。':'')
  const selected=scenes.find(s=>s.id===scene)
  const {positive,negative}=goalClauses(text)
  const {intent,matches}=analyzeGoal(positive)
  const combined=!selected&&matches.length>1
  const match=selected||matches[0]
  const example=combined?null:gameWorkflows.find(w=>w.id===match?.id)
  const direction=intent&&matchSpecialties(intent)[0]
  const numeric=/(?:改|调|调整|设置|设|缩短|延长|降低|提高|增加|减少)(?:成|为|到|至)\s*[+-]?\d/.test(intent)
    ||/(?:只调|只改|微调)[^，]*(?:数值|参数|[到至为]\s*[+-]?\d)/.test(intent)
  const adjustment=numeric||/只调|只改|微调|改为|改成|改到|调到|调整到|调至|调整为/.test(intent)
  const focused=/仅(需|做|分析|检查)|只(要|做|分析|检查|评审|看|给|制作|需要)|先出方案/.test(intent)
  const joint=/联调|跨角色|多角色|音画/.test(intent)||/特效|动效/.test(intent)&&/音效|提示音/.test(intent)
  const soundOnly=match?.id!=='regression'&&/(音效|提示音|wav)(?:$|，时长)/i.test(intent)&&!/特效|动效|和|与/.test(intent)
  const endToEnd=/端到端|完整(实现|开发|制作|交付|流程)|从零到|到验收|全流程/.test(intent)
  const auto=endToEnd?'full':combined||joint?'standard':
    adjustment||focused||soundOnly||match?.id==='tuning'?'quick':
    example?'standard':direction&&!/系统|整套/.test(intent)?'quick':'standard'
  // Classify the user's request before appending any planning or role advice.
  const kind=inferKind(request)
  const impact=architectureImpact({prompt:request})
  const architecture=['review','required'].includes(impact.level)?impact:null
  const reuse=kind==='implementation'&&impact.level==='local'&&!match&&!joint&&
    !excludesRole('code',negative.join('，'))&&/(?:沿用|复用|使用已有|接入现有).{0,30}(?:接口|框架|模块|服务|API)/i.test(intent)
  const selectedMode=mode==='auto'?(reuse&&!endToEnd?'quick':auto):mode
  const active=architecture&&selectedMode==='quick'?'full':selectedMode
  const knowledge=knowledgeIntent(request)
  const knowledgeBrief='通过工作台提交知识候选，列明主题、依据和来源。'+
    (knowledge==='candidate'?'本次只交付候选。':'用户审核后入库，按实际交付核对条目。')
  const knowledgeCriteria=knowledge&&['知识候选已查重，正文、依据及来源可核对。',
    knowledge==='candidate'?'逐条列明已提交的候选和未覆盖的主题。':'逐条读回已批准的知识并核对 ID 和引用，原有条目保持不变。']
  const base={active,scene:match,matches,error,original:request,kind,architecture}
  if(active==='quick'){
    const specific=soundOnly?matchSpecialties(intent,'audio')[0]:numeric||reuse?byId('gameplay'):direction
    const person=byId(specialty)||byId(selected?.direction)||specific||byId(match?.direction)||byId('technical')
    const brief=knowledge?'盘点项目文档，标明重复、冲突和缺失主题。':card?'先定位实际读取位置，给出单项改动与回退步骤。':person.brief
    const prompt=[request,'本次专业方向 · '+person.name,brief,
      knowledge?knowledgeBrief:kind==='implementation'?'在批准范围内实际修改项目，逐项报告变更和必测结果。':'仅处理本次目标，列出验证依据和未实测项。'].join('\n')
    return {...base,route:person.role,person,brief,prompt,calls:1,criteria:knowledgeCriteria||card?.criteria||person.criteria,
      reason:specialty?'按指定方向处理，保留当前角色配置。':card||numeric?'单项调参，先核对目标值和回退方法。':
        reuse?'沿用已有接口，程序可直接核对调用方式并实施。':
        match||direction?'由「'+person.name+'」处理本次需求，核对交付和验证依据。':'没有明确匹配，建议先核对技术约束，也可指定其他方向。'}
  }
  const fits=request.length<=300&&!/[\x00-\x1f\x7f\u2028\u2029]/.test(request)
  const conflict=example?.tasks.some(t=>excludesRole(t.role,negative.join('，')))
  if(!knowledge&&active==='standard'&&example&&attached&&fits&&!conflict){
    const {tasks,warning}=previewWorkflow(example,request)
    if(!warning)return {...base,route:'workflow',workflow:{...example,tasks},prompt:request,calls:tasks.length+1,
      reason:'匹配「'+example.name+'」模板，直接生成可编辑的待审核清单。'}
  }
  const full=active==='full'
  const reason=architecture?'由主控先核对架构影响，审核分工后再派发。':
    full?'由主控按目标拆解，覆盖交付、整合和验证。':
    combined?'涉及「'+matches.map(s=>s.label).join('」「')+'」，建议主控拆解。也可以手动指定一个场景。':
    conflict?'模板包含你已排除的工作，建议由主控按本次范围拆解。':
    !example?'未匹配固定流程，由主控按需选择成员。':
    !attached?'独立空间不能套用项目模板，建议主控先拆解。':
    '模板只接收 300 字内的单行目标，改用主控拆解以保留原文。'
  const prompt=[request,conflict?'遵守上述排除要求，不安排对应工作。':example?'参考场景 · '+example.name:'',
    knowledge?'按需求选择必要角色，明确非文件目标的范围和验收条件。'+knowledgeBrief:kind==='implementation'?'规划时保留负责实际修改的成员，明确文件目标、验收条件、必测范围与回退方式。':
    full?'先明确需求边界、分工、依赖和验收标准，保留本次交付类型及限制。':
      '按需求选择必要角色，一般安排 2 至 4 人，给出交付物、依赖和关键验收条件。'].filter(Boolean).join('\n')
  return {...base,route:'plan',reason,prompt,criteria:knowledgeCriteria||card?.criteria||[
    '交付与原目标和范围逐项对应，能定位实际结果或待完成项。',
    '说明关键行为的验证条件、证据与未验证项。',
    ...(full?['核对跨角色接入、回归风险和回退方式。']:[])
  ]}
}
