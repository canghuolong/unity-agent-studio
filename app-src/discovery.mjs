import {specialties} from './specialties.mjs'
import {goalClauses,excludesRole} from './producer.mjs'

// These aliases describe common game skills. Only catalog entries can become
// results, and the roles here are suggestions, never configuration changes.
const gameSkills=new Map([
  ['game-studios',['lead','design'],['游戏制作','游戏工作室','玩法原型','核心循环']],
  ['pacing-and-the-player-journey',['lead','design','review'],['玩家体验','新手引导','体验评审','心流','关卡节奏','体验节奏']],
  ['combat-design',['design'],['战斗设计','技能设计','战斗策划','战斗手感','打击感','命中停顿','击退','硬直']],
  ['combo-design',['design'],['连招','连击','取消窗口','输入缓冲']],
  ['action-feel',['code','test'],['操作手感','动作手感','动作反馈','打击感','命中停顿','输入缓冲','hitstop','前摇','后摇']],
  ['hitstun-recover',['code','test'],['受击','硬直','僵直','受击恢复']],
  ['knockback-launch',['code'],['击退','击飞','浮空']],
  ['game-feel-and-juice',['art','audio'],['游戏手感','游戏反馈','打击感','拾取反馈','命中反馈','震屏']],
  ['juice-vfx',['art'],['特效','命中闪光','拖尾','视觉反馈','拾取反馈']],
  ['audio-feel',['audio'],['音效','声音反馈','提示音','打击音','音画同步']],
  ['audio-and-sound',['audio'],['声音设计','音效','混音','背景音乐','环境音']],
  ['input-keyboard-mouse-touch',['code','test'],['键盘','鼠标','触控','触摸','输入响应']],
  ['gamex-balance',['design'],['数值平衡','数值设计','成长曲线','掉落率','经济系统']],
  ['particles',['art'],['粒子','粒子特效']],
  ['cameras',['code','art'],['镜头','摄像机','相机跟随']],
  ['animations',['art'],['动画','动效','关键帧','UI 动效']],
  ['filters-and-postfx',['art'],['滤镜','后处理']],
  ['opengame',['lead','design'],['可玩原型','游戏原型']]
].map(([name,roles,terms])=>[name,{roles,terms}]))

const normalize=(s='')=>s.normalize('NFKC').toLowerCase().replaceAll('\\','/')
const compact=s=>normalize(s).replace(/[\s_-]/g,'')
const assignedTo=(assignments,id)=>Object.keys(assignments).filter(role=>assignments[role].includes(id))

export function buildIndex({roles={},workflows=[],skills=[],prompts=[],assignments={}}={}){
  const name=role=>roles[role]?.[0]||role
  return [
    ...Object.entries(roles).map(([id,[title,,description]])=>({
      kind:'role',id,title,description,keywords:['角色','agent',id]
    })),
    ...specialties.map(s=>({
      kind:'specialty',id:s.id,title:s.name,description:s.brief,role:s.role,
      keywords:['专业方向',name(s.role),...s.keywords]
    })),
    ...workflows.map(({id,name:title,tasks})=>{
      const members=tasks.map(t=>t.role)
      return {kind:'workflow',id,title,description:members.map(name).join(' · '),roles:members,
        keywords:['工作流','模板',...tasks.flatMap(t=>[t.task,t.criterion])]}
    }),
    ...skills.map(({id,name:skillName,label,description='',source='local',relativePath=''})=>{
      const members=assignedTo(assignments,id).filter(role=>Object.hasOwn(roles,role))
      return {kind:'skill',id,title:label||skillName,description,name:skillName,roles:members,source,relativePath,
        keywords:['skill',skillName,source==='project'?'项目技能':'本机技能',relativePath,
          ...members.map(name),...(gameSkills.get(normalize(skillName))?.terms||[])]}
    }),
    ...prompts.map(({id,title,category='',body})=>({
      kind:'prompt',id,title,description:body,category,body,keywords:['提示词',category]
    }))
  ]
}

export function searchIndex(items,query=''){
  const terms=normalize(query).split(/\s+/).map(compact).filter(Boolean)
  if(!terms.length)return items
  const phrase=terms.join('')
  function score(item){
    const title=compact(item.title)
    if(title===phrase)return Infinity
    const keywords=(item.keywords||[]).map(compact)
    const description=compact(item.description||'')
    let rank=0
    for(const term of terms){
      if(title.startsWith(term))rank+=8
      else if(title.includes(term))rank+=6
      else if(keywords.includes(term))rank+=4
      else if(keywords.some(k=>k.includes(term)))rank+=2
      else if(description.includes(term))rank++
      else return 0
    }
    return rank
  }
  return items.map(item=>({item,rank:score(item)})).filter(x=>x.rank)
    .sort((a,b)=>b.rank-a.rank).map(x=>x.item)
}

export function recommendSkills({goal='',plan={},skills=[],assignments={}}){
  const {positive,negative}=goalClauses(goal)
  const include=normalize(positive.join('，')),exclude=normalize(negative.join('，'))
  if(!include)return []
  // Require whole names for ASCII identifiers, e.g. "art" inside "particle".
  const words=' '+include.replace(/[^\w-]+/g,' ')+' '
  const goalText=compact(include)
  const participants=plan.person?[plan.person.role]:plan.workflow?.tasks.map(t=>t.role)
  const choices=[]
  for(const skill of skills){
    const key=normalize(skill.name),topic=gameSkills.get(key)
    const names=[skill.name,skill.label].filter(name=>name&&name.length>=3)
    if(names.some(name=>exclude.includes(normalize(name))))continue
    const explicit=names.find(name=>/^[\w-]+$/.test(name)?
      words.includes(' '+normalize(name)+' '):include.includes(normalize(name)))
    const term=topic?.terms.find(word=>goalText.includes(compact(word))&&!exclude.includes(word))
    const scene=plan.workflow&&plan.scene?.label
    if(!explicit&&!term&&!(scene&&topic?.terms.includes(scene)&&!exclude.includes(scene)))continue
    const assigned=assignedTo(assignments,skill.id)
    const candidates=topic?.roles||(assigned.length?assigned:participants||[])
    const roles=candidates.filter(role=>(!participants||participants.includes(role))&&!excludesRole(role,exclude))
    if(!roles.length)continue
    const rank=(explicit?8:term?4:0)+(roles.some(role=>assigned.includes(role))?2:0)+(skill.source==='project'?1:0)
    const reason=explicit?'目标提到「'+explicit+'」。':term?'与「'+term+'」相关。':'适用于「'+scene+'」场景。'
    choices.push({key,rank,result:{skill,roles,reason}})
  }
  // Keep both sources searchable but avoid spending two slots on one skill.
  const best=new Map()
  for(const choice of choices.sort((a,b)=>b.rank-a.rank)){
    if(!best.has(choice.key))best.set(choice.key,choice.result)
    if(best.size===4)break
  }
  return [...best.values()]
}
