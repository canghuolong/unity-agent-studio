import React,{useState,useEffect,useRef} from 'react'
import {Check,CheckCheck,RefreshCw,RotateCcw,SlidersHorizontal,Blocks,Plug,ShieldCheck,Search,Copy,Info,LoaderCircle,FolderOpen,FolderLock,FilePenLine,ShieldAlert,ChevronRight,X,LockKeyhole,TriangleAlert,Layers3,Import} from 'lucide-react'
import {rpc} from './bridge'
import {speeds,accelerated,defaultSpeedModel,speedLabel,supportsSpeed} from '../plugins/unity-agent-studio/lib/speeds.mjs'
const tabs=[['提示词与模型',SlidersHorizontal],['Skills',Blocks],['工具',Plug],['权限',ShieldCheck]]
export const accessNames={isolated:'独立目录',read:'只读项目',write:'可申请写入',full:'完全权限'}
const options=[
 ['isolated',FolderLock,'只使用本机技能，不提供项目目录、项目技能、知识库和开发规范，不启用 Unity CLI 或 MCP 服务。团队仍共享阶段结论。'],
 ['read',FolderOpen,'可以检查已连接的项目和源代码，文件沙箱保持只读。'],
 ['write',FilePenLine,'默认只读。连接项目后，单人任务可选择「允许写入」并确认。'],
 ['full',ShieldAlert,'保存后，单人任务发送即执行，可读写工作目录外的文件、运行命令并联网。每个项目首次使用时提醒一次。']
]
const efforts={minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'Ultra',persistent:'持续'}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const idsWith=(list,id)=>list.includes(id)?list.filter(x=>x!==id):[...list,id]
const rejectKeys=['__proto__','constructor','prototype']
const skillLimit=32
const isProject=s=>s.source==='project'
const searchText=value=>value.replaceAll('\\','/').trim().toLowerCase()

function SkillGroup({project,skills,chosen,query,only,isolated,toggle}){
 const name=project?'项目技能':'本机技能'
 const term=searchText(query)
 const matches=skills.filter(s=>(!only||chosen.has(s.id))&&
  searchText([s.label,s.name,s.description,s.relativePath].join(' ')).includes(term))
 const count=skills.filter(s=>chosen.has(s.id)).length
 const Symbol=project?FolderOpen:Blocks
 return <section className="am-skill-group" data-source={project?'project':'local'} aria-label={name}>
  <div className="am-skill-heading">
   <strong><Symbol/>{name}<b>{skills.length}</b></strong>
   <small>{term||only?'匹配 '+matches.length+' · ':''}已选 {count}</small>
  </div>
  {matches.map(s=>{
    const checked=chosen.has(s.id),blocked=!checked&&((project&&isolated)||chosen.size>=skillLimit)
    return <label className={'am-check'+(blocked?' disabled':'')} key={s.id}>
     <input type="checkbox" checked={checked} disabled={blocked} onChange={()=>toggle(s.id)}/>
     <div><strong>{s.label||s.name}</strong>{s.label&&!s.label.includes(s.name)&&<span>{s.name}</span>}
      {s.relativePath&&<code className="am-skill-path">{s.relativePath}</code>}
      {s.description&&<small title={s.description}>{s.description}</small>}
     </div>
    </label>
  })}
  {!matches.length&&<p>{skills.length===0?(project?'当前项目暂无可用技能。添加技能后点击「刷新列表」。':'未读取到本机技能。'):only&&!count?'尚未选择'+name+'。':'未找到匹配的'+name+'。'}</p>}
 </section>
}

import {Roster} from './custom-agents'
export function Agents({items,applyRoster,role,allRoles,Icon,Sheet,selectRole,meta,apply,drafts,setDrafts,goRole,online,openProject,path='',projectName,global,setGlobal,skillQuery}){
 const template=!path||!!global
 const target={path,scope:template?'global':'project'}
 const title=template?'全局模板':projectName||path
 const effect=template?'供新项目和独立空间使用，已有项目保持原配置':'仅影响本项目的新任务'
 const [data,load]=useState(null),[tab,changeTab]=useState(skillQuery?1:0),[wait,loading]=useState(false),[saving,save]=useState(false)
 const [query,search]=useState(''),[notice,report]=useState(''),[error,fail]=useState(''),[modal,show]=useState('')
 const [only,filter]=useState(false),[source,from]=useState(''),[raw,transfer]=useState('')
 const ids=Object.keys(allRoles),name=allRoles[role][0],panel=useRef(),active=useRef(false),selectedRole=useRef(role)
 const architect=role==='architect'
 selectedRole.current=role
 const current=data?.profiles[role], form=drafts[role]||current,dirty=!!current&&!same(current,form)
 const stale=current&&Math.max(current.revision,meta?.[role]?.revision??0)>form.revision
 const fields=(next)=>{
   fail('');report('')
   const draft={...form,...next}
   if(same(draft,current))removeDraft(role)
   else setDrafts(old=>({...old,[role]:draft}))
 }
 function removeDraft(k){setDrafts(old=>{const n={...old};delete n[k];return n})}
 async function refresh(reload=false,discard=false){
  loading(true);fail('');report('')
  try{
    const fresh=await rpc('agents',{...target,refresh:reload})
    if(!active.current)return
    load(fresh)
    if(discard)removeDraft(role)
    if(reload)report(template?'已刷新本机能力列表':'已重新扫描项目技能并刷新本机能力列表')
  }catch(e){fail(e.message)}finally{loading(false)}
 }
 // The host keys each editor by project and scope. Ignore late responses after a switch.
 useEffect(()=>{active.current=true;refresh();return()=>{active.current=false}},[])
 useEffect(()=>{search(skillQuery||'');filter(false);fail('');report('');show('')},[role,skillQuery])
 async function commit(reset=false){
   if(saving||wait||!form||stale)return
   const k=role
   save(true);fail('');show('');report('')
   try{
    const r=await rpc(reset?'agent.reset':'agent.save',{...target,role:k,revision:form.revision,...(reset?{}:{config:form})})
    if(!active.current)return
    apply(r.agents)
    load(old=>({...old,profiles:{...old.profiles,[k]:r.profile}}))
    removeDraft(k)
    if(selectedRole.current===k)report(name+' Agent '+(reset?'已恢复内置默认配置':'已保存')+'。'+effect+'。')
   }catch(e){if(selectedRole.current===k)fail(e.message)}finally{save(false)}
 }
 async function loadTemplate(){
   if(template||saving||wait||stale)return
   loading(true);show('');fail('');report('')
   try{
    const fresh=await rpc('agents',target)
    if(!active.current||selectedRole.current!==role)return
    load(fresh)
    if(fresh.profiles[role].revision!==form.revision)return
    const {revision,...settings}=fresh.templates[role]
    fields(settings)
    report(same({...form,...settings},current)?'本角色已与全局模板一致':'已将'+name+' Agent 全局模板填入草稿，请核对工具和权限后保存。')
   }catch(e){if(selectedRole.current===role)fail(e.message)}finally{loading(false)}
 }
 function open(k){if(k===role||saving)return;selectRole(k);panel.current?.closest('main')?.scrollTo(0,0)}
 function loadOther(v){
   const sample={prompt:v.prompt,model:v.model,effort:v.effort,serviceTier:v.serviceTier===undefined?'':v.serviceTier,access:v.access,skills:v.skills,mcp:v.mcp,pipeline:v.pipeline===undefined?false:v.pipeline}
   if(!speeds.includes(sample.serviceTier)||typeof sample.pipeline!=='boolean'||typeof sample.access!=='string'||!Object.hasOwn(accessNames,sample.access)||!['model','prompt','effort'].every(k=>typeof sample[k]==='string')||
    !['skills','mcp'].every(k=>Array.isArray(sample[k])&&sample[k].every(x=>typeof x==='string'&&!rejectKeys.includes(x))))throw Error('无法读取这段配置，请粘贴本工作台导出的 JSON。')
   const legacy=sample.mcp.includes('unityMCP')
   if(legacy){
    sample.pipeline=true
    sample.mcp=sample.mcp.filter(name=>name!=='unityMCP')
   }
   if(sample.access==='isolated'&&(sample.pipeline||sample.mcp.length))throw Error('独立目录不能启用项目工具')
   if(architect)sample.access='read'
   fields(sample);show('');report(architect?'已填入草稿，架构师保持只读项目权限。':legacy?'已将旧版 Unity 连接替换为 Unity CLI，请检查后保存':'配置已填入草稿，请检查后保存')
 }
 const roleBar=<div className="am-roles" aria-label="切换要编辑的角色">{ids.map(k=><button key={k} disabled={saving} aria-pressed={role===k} onClick={()=>open(k)}><Icon role={k}/><span className="ca-label" title={allRoles[k][0]}>{allRoles[k][0]}</span>{drafts[k]&&!same(drafts[k],data?.profiles[k])&&<i/>}</button>)}</div>
 const locked=wait||saving
 const top=<div className="am-heading" ref={panel}>
   <div className="between title am-top"><div><h1>Agent 管理</h1><p title={template?undefined:path}>{template?effect:title+' · '+effect}</p></div><button className="outline" disabled={locked} onClick={()=>refresh(true)} title={template?'刷新本机模型、技能和服务':'重新扫描项目技能并刷新本机模型、技能和服务'}><RefreshCw className={wait?'spin':''}/>刷新列表</button></div>
   <div className="am-scope">
    <div role="group" aria-label="配置范围" className="am-switch">
     <button disabled={locked} aria-pressed={!template} onClick={()=>path?setGlobal(false):openProject()} title={path||'连接项目后可编辑项目配置'}><FolderOpen/>项目配置</button>
     <button disabled={locked} aria-pressed={!!template} onClick={()=>setGlobal(true)}><Layers3/>全局模板</button>
    </div>
    {!template&&<Roster {...{path,role,allRoles,items,Sheet,dirty}} disabled={locked} apply={applyRoster}/>}
    {!template&&data?.templates[role]?<button className="link" title={'将全局模板填入本项目的'+name+' Agent 草稿'} disabled={!current||locked||stale} onClick={()=>dirty?show('template'):loadTemplate()}><Import/>载入全局模板</button>
     :!path&&<button className="link" onClick={openProject}>连接项目<ChevronRight/></button>}
   </div>
 </div>
 if(!data)return <>{top}{roleBar}<div className="card empty">{error?<><TriangleAlert/>{error}</>:<><LoaderCircle className="spin"/>正在读取本机能力…</>}</div></>
 const {models,skills,mcp,warnings}=data.catalog
 const speedModelFor=id=>id?models.find(m=>m.id===id):defaultSpeedModel(data.catalog,form.access)
 const speedModel=speedModelFor(form.model),tier=form.serviceTier??''
 const selected=form.model?speedModel:undefined
 const invalidSpeed=!supportsSpeed(tier,speedModel)
 function selectModel(model){
   const keep=supportsSpeed(tier,speedModelFor(model))
   fields({model,effort:'',serviceTier:keep?tier:''})
   if(!keep)report('新模型无法使用原速度，已改为跟随 Codex 默认。')
 }
 const projectSkills=template?[]:skills.filter(isProject),localSkills=skills.filter(s=>!isProject(s))
 const projectIds=new Set(projectSkills.map(s=>s.id)),chosen=new Set(form.skills)
 const knownSkills=new Set([...projectIds,...localSkills.map(s=>s.id)]), knownMcp=new Set(mcp.filter(x=>x.tools.length).map(x=>x.name))
 const selectedProject=form.skills.filter(id=>projectIds.has(id)).length
 const missingSkills=form.skills.filter(id=>!knownSkills.has(id))
 const missingMcp=form.mcp.filter(id=>!knownMcp.has(id))
 const missingModel=!!form.model&&!selected
 const toolCount=form.mcp.length+(form.pipeline?1:0), isolated=form.access==='isolated'
 const invalidSkills=missingSkills.length>0||form.skills.length>skillLimit||(isolated&&selectedProject>0)
 const valid=!!form.prompt.trim()&&form.prompt.length<=6000&&!missingModel&&!invalidSpeed&&!invalidSkills&&!missingMcp.length&&(!form.effort||selected?.efforts.includes(form.effort))&&!(isolated&&toolCount)
 const skillProps={chosen,query,only,isolated,toggle:id=>fields({skills:idsWith(form.skills,id)})}
 const localOnly=form.skills.filter(id=>!projectIds.has(id))
 const missing=(values,key)=>values.map(v=><div className="notice warning" key={v}>{v} 已不可用<button className="icon" title="移除此项" onClick={()=>fields({[key]:idsWith(form[key],v)})}><X/></button></div>)
 return <>{top}{roleBar}
 <div className="card am-pane">
  <div className="between am-who"><div className="row"><Icon role={role}/><div><h2>{name} Agent</h2><small>{allRoles[role][2]}</small></div></div>
   <div className="row"><button className="am-clone" disabled={locked} onClick={()=>{from(ids.find(k=>k!==role));show('copy')}} title="复制其他角色的配置或导入导出"><Copy/>配置复用</button>{(!template||!path)&&<button className="link" disabled={saving} onClick={goRole}>去分配任务<ChevronRight/></button>}</div>
  </div>
  <div className="am-tabs">{tabs.map(([title,Svg],i)=><button key={title} aria-pressed={tab===i} onClick={()=>changeTab(i)}><Svg/>{title}{(i===1||i===2)&&<b>{i===1?form.skills.length:toolCount}</b>}</button>)}</div>
  <fieldset disabled={locked} className="am-body">
   {warnings.map((w,i)=><div key={i} className="notice warning"><TriangleAlert/>{w}</div>)}
   {tab===0?<><div className="between"><label htmlFor="agent-prompt">角色提示词</label><small>{form.prompt.length} / 6000</small></div>
    <textarea id="agent-prompt" maxLength={6000} value={form.prompt} onChange={e=>fields({prompt:e.target.value})} placeholder="说明职责、处理步骤和期望的交付格式…" />
    <div className="am-pair">
     <label>模型<select aria-label="模型" value={form.model} onChange={e=>selectModel(e.target.value)}>
      <option value="">跟随 Codex 默认模型</option>{missingModel&&<option value={form.model}>不可用 · {form.model}</option>}
      {models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
     <label>推理强度<select aria-label="推理强度" disabled={!selected?.efforts.length} value={form.effort} onChange={e=>fields({effort:e.target.value})}>
      <option value="">模型默认</option>{selected?.efforts.map(x=><option key={x} value={x}>{efforts[x]||x} {efforts[x]&&efforts[x]!==x?' · '+x:''}</option>)}</select></label>
     <label>速度<select aria-label="速度" value={tier} aria-invalid={invalidSpeed} onChange={e=>fields({serviceTier:e.target.value})}>
      {invalidSpeed&&<option disabled value={tier}>不可用 · {speedLabel(tier)}</option>}
      {speeds.filter(x=>supportsSpeed(x,speedModel)).map(x=><option key={x} value={x}>{speedLabel(x,speedModel)}</option>)}</select></label>
    </div>
    <div className="am-note"><Info/>{!invalidSpeed&&accelerated(tier)&&'加速可能消耗更多额度。'}角色提示词会随任务提交。项目规则、沙箱与工具权限始终单独检查。</div>
   </>:tab===1?<><div className="between"><label htmlFor="skill-filter">选择任务技能</label><small>已选 {form.skills.length} 项 · 上限 {skillLimit} 项</small></div>
     <div className="am-filter"><Search/><input id="skill-filter" type="search" placeholder={template?'搜索名称或说明':'搜索名称、路径或说明'} value={query} onChange={e=>search(e.target.value)}/><button aria-pressed={only} onClick={()=>filter(!only)}>仅看已选</button></div>
     {missingSkills.length>0&&<div className="notice warning am-stale-skills">
      <div><strong>{missingSkills.length} 项技能不可用</strong><button className="link" onClick={()=>fields({skills:form.skills.filter(id=>knownSkills.has(id))})}>移除失效项</button></div>
      {missing(missingSkills,'skills')}
     </div>}
     {!template&&isolated&&<div className="notice am-isolated-skills"><FolderLock/>独立目录只允许本机技能。
      {selectedProject>0?<button className="link" onClick={()=>fields({skills:localOnly})}>移除项目技能</button>:<button className="link" onClick={()=>changeTab(3)}>调整权限</button>}
     </div>}
     <div className="am-list skills-list" key={role+':'+query+':'+only}>
      {!template&&<SkillGroup project skills={projectSkills} {...skillProps}/>}
      <SkillGroup skills={localSkills} {...skillProps}/>
     </div>
     <div className="am-note"><Info/>{template?'全局模板只提供本机技能。连接项目后，可在项目配置中选择项目技能。':'仅勾选可信的项目技能。新增或移动技能后，请点击「刷新列表」重新扫描。'}</div>
   </>:tab===2?<><div className="between"><label>Unity 编辑器 · 只读查询</label>{!template&&<button type="button" className="link" onClick={openProject}><FolderOpen/>{online?'项目与连接':'连接项目'}</button>}</div>
     {isolated&&<div className="notice"><Info/>独立目录下无法使用 Unity CLI 和 MCP 服务。可前往「权限」修改。</div>}
     <label className={'am-check service pipeline'+(isolated?' disabled':'')}>
      <input type="checkbox" disabled={isolated} checked={!!form.pipeline} onChange={e=>fields({pipeline:e.target.checked})}/>
      <div><strong>Unity Pipeline（Unity CLI）</strong><span>{template?'新项目默认选项':online?'项目已匹配':'待匹配编辑器'}</span>
       <small>连接项目后，任务开始时读取编辑器状态、错误和警告计数。执行中可刷新计数、按名称查找场景对象。</small>
       <div className="am-tools"><code>unity status</code><code>unity command console status</code><code>unity command gameobject find</code></div>
      </div>
     </label>
     <div className="between"><label>MCP 服务</label><small>仅开放列出的只读工具</small></div>
     {missing(missingMcp,'mcp')}
     <div className="am-list">{mcp.map(s=>{
      const checked=form.mcp.includes(s.name),blocked=isolated||!s.tools.length
      return <label className={'am-check service'+(blocked?' disabled':'')} key={s.name}>
       <input type="checkbox" disabled={blocked&&!checked} checked={checked} onChange={()=>fields({mcp:idsWith(form.mcp,s.name)})}/>
       <div><strong>{s.label}</strong><small>{s.description}</small>
       {s.tools.length>0&&<div className="am-tools">{s.tools.map(t=><code key={t}>{t}</code>)}</div>}</div>
      </label>})}{!mcp.length&&<p>没有找到已启用的 MCP 服务。</p>}</div>
      <div className="am-note"><Info/>工作台按项目路径匹配编辑器。已选工具不可用时，任务会报告错误。</div>
   </>:<><div className="between"><label>执行权限</label><small>当前选择 · {accessNames[form.access]}</small></div>
     <div className="am-access">{options.filter(([k])=>!architect||k==='read').map(([k,C,desc])=><label key={k} className={'am-check mode'+(k==='full'?' am-full':'')+(form.access===k?' chosen':'')}><C/><div><strong>{accessNames[k]}</strong><small>{desc}</small></div><input type="radio" name="access" value={k} checked={form.access===k} disabled={architect} onChange={()=>{if(k==='isolated'&&(toolCount||selectedProject))show('isolate');else fields({access:k})}}/></label>)}</div>
     <div className="am-note"><LockKeyhole/>{architect?'内置架构师始终只读。它负责评估设计并交付方案，由程序在获批范围内实施。':'团队协作和截图复核始终只读。Git 和 Force Text 检查只限制普通写入，完全权限下仅作提醒。工具按「工具」页配置。'}</div>
   </>}
  </fieldset>
  <footer className="am-footer">
   {dirty&&tab!==3&&form.access==='full'&&current.access!=='full'&&<div className="notice am-risk"><ShieldAlert/>草稿已选择完全权限，保存前请核对「权限」页。</div>}
   {stale?<div className="notice warning"><TriangleAlert/>其他窗口已更新角色。<button className="link" onClick={()=>show('reload')}>载入最新配置</button></div>:error?<div className="notice warning" role="alert">{error}</div>
    :invalidSpeed?<div className="notice warning" role="alert">所选速度已不可用，请重新选择速度或刷新列表。{tab!==0&&<button className="link" onClick={()=>changeTab(0)}>检查速度</button>}</div>
    :invalidSkills?<div className="notice warning">{missingSkills.length?'请移除失效技能或刷新列表。':isolated&&selectedProject?'请移除项目技能或调整独立目录权限。':'技能最多选择 '+skillLimit+' 项。'}{tab!==1&&<button className="link" onClick={()=>changeTab(1)}>检查技能</button>}</div>:notice?<div className="am-success" role="status"><CheckCheck/>{notice}</div>:!valid?<div className="notice warning">请检查提示词、模型和不可用的技能或服务。</div>:null}
   <div className="between"><button className="am-reset" disabled={locked||stale} onClick={()=>show('reset')}><RotateCcw/>恢复默认</button><div className="row"><small>{dirty?'尚未保存':form.revision?'已生效 · v'+form.revision:'默认配置'}</small>{dirty&&<button disabled={locked} onClick={()=>{removeDraft(role);fail('');report('')}}>撤销</button>}
   <button className="primary" disabled={!dirty||locked||!valid||stale} onClick={()=>commit()}><Check/>{saving?'正在保存':'保存并生效'}</button></div></div>
  </footer>
 </div>
 {modal&&<Sheet title={modal==='copy'?'复用角色配置':modal==='reset'?'恢复默认配置':modal==='reload'?'载入最新配置':modal==='template'?'载入全局模板':'切换至独立目录'} onClose={()=>show('')}>
 {modal==='copy'?<><p>将其他角色的配置填入{name} Agent 草稿，保存后生效。</p><div className="am-import"><select aria-label="配置来源" value={source} onChange={e=>from(e.target.value)}>{ids.filter(k=>k!==role).map(k=><option key={k} value={k}>{allRoles[k][0]} Agent</option>)}</select>
 <button className="primary" onClick={()=>loadOther(data.profiles[source])}>填入草稿</button></div>
 <p>也可以导出当前配置或粘贴同一台电脑上的配置 JSON。只导出提示词和选项，不包含服务凭据。</p>
 <textarea className="am-raw" aria-label="配置 JSON" placeholder="粘贴配置 JSON" value={raw} onChange={e=>transfer(e.target.value)}/>
 {error&&<p className="warning">{error}</p>}<div className="right"><button onClick={()=>{const {revision,...rest}=form;transfer(JSON.stringify(rest,null,2));fail('')}}>导出到文本框</button><button className="primary" disabled={!raw.trim()} onClick={()=>{try{loadOther(JSON.parse(raw));transfer('')}catch{fail('无法读取配置，请使用本工作台导出的 JSON。')}}}>导入草稿</button></div></>:<>
 <p>{modal==='reset'?'将立即把「'+title+'」中的'+name+' Agent 恢复为内置的提示词、默认模型、速度、技能、工具与权限。'+effect+'。':modal==='reload'?'将舍弃此角色的草稿，读取其他窗口保存的版本。':modal==='template'?'将用最新的全局模板替换'+name+' Agent 尚未保存的草稿。请核对后再保存到本项目。':'将取消勾选'+[selectedProject&&selectedProject+' 项项目技能',form.pipeline&&'Unity CLI',form.mcp.length&&form.mcp.length+' 个 MCP 服务'].filter(Boolean).join('、')+'，保留本机技能。保存后生效。'}</p>
 <div className="right"><button onClick={()=>show('')}>取消</button><button className="primary" onClick={()=>{show('');if(modal==='reset')commit(true);else if(modal==='reload')refresh(true,true);else if(modal==='template')loadTemplate();else fields({access:'isolated',mcp:[],pipeline:false,skills:localOnly})}}>确认</button></div></>}
 </Sheet>}
 </>
}
