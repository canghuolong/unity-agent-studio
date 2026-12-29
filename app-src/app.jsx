import React,{useState as use,useEffect as effect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {BrainCircuit,Gamepad2,CodeXml,Palette,FlaskConical,ScanSearch,Box,FolderOpen,ChevronDown,ChevronRight,ArrowUp,Plus,Square,PanelLeft,Layers3,Clock3,GitBranch,WifiOff,RefreshCw,Check,ClipboardList,Terminal,FileCode2,ShieldCheck,X,ArrowRight,UsersRound,ArrowUpRight,Unplug,FolderGit2,MonitorPlay,Copy,LoaderCircle,Sun,Moon,TriangleAlert,CircleCheck,LockKeyhole,ShieldAlert,FolderCog,Network,Info,ChevronLeft,CheckCheck} from 'lucide-react'
import {Navigation,Sections,Shortcuts,Directory,DeskInbox,NewTask,todoCount} from './desk'
import {Producer,ProducerEntry,useProducerDraft} from './producer'
import {Library,SearchButton,useLibrarySkills} from './library'
import {Star,LibraryBig} from 'lucide-react'
import {rpc,version} from './bridge'
import {ReviewPanel,verdictNames,OutcomeLine,FileChanges} from './review'
import {GoalSetup,GoalSummary,goalIssue,kindLabels} from './goal'
import {checkTargetPath,draftGoal,explicitReadOnly,inferKind,knowledgeIntent,outputFor} from '../plugins/unity-agent-studio/lib/goals.mjs'
import {architectureImpact} from '../plugins/unity-agent-studio/lib/architecture-impact.mjs'
import {Editions} from './rework'
import {TaskSetup,InboxPage,Propose} from './workflow'
import {AudioLines} from 'lucide-react'
import {SoundLab,AudioResults} from './sound'
import {Knowledge} from './knowledge'
import {Projects,Records,shortName} from './projects'
import {Settings2,Layers,Workflow} from 'lucide-react'
import {Agents,accessNames} from './agents'
import {speedLabel} from '../plugins/unity-agent-studio/lib/speeds.mjs'
import {ParallelBar,FileWarnings} from './parallel'
import {MemoryPage,MemoryTrace} from './memory'
import {Workflows} from './workflows'
import {PlanEditor,DispatchProgress,DeliveryManifest} from './dispatch'
import {ChatMode,ChatHistory,LiveReply} from './conversation'
import {ProjectRoles,catalogFor} from './custom-agents'
const builtin={
  lead:['主控',BrainCircuit,'拆解需求，调度团队，整合交付','#7255d9','拆解角色技能系统的开发任务，列出依赖和验收标准。'],
  design:['策划',Gamepad2,'玩法设计、数值与规则','#d48628','设计一个能在战斗中打断的蓄力技能，列出数值和边界条件。'],
  architect:['架构师',Workflow,'只读评估模块边界、公共接口与数据兼容性','#6756b7','分析背包与仓库共用物品数据的方案，说明写入职责、接口变化和旧存档迁移风险。'],
  code:['程序',CodeXml,'C# 架构与功能实现','#386fdb','设计一套角色技能系统，支持主动技能、被动技能和冷却管理。'],
  art:['美术',Palette,'视觉规范与资源规划','#d35888','整理技能图标的视觉规范和 Unity 导入设置。'],
  audio:['音效',AudioLines,'音效设计、合成、试听与导出','#168d97','制作一组清脆、轻巧的拾取音效，给出两个 WAV 变体。'],
  test:['测试',FlaskConical,'边界用例与回归验证','#159476','针对技能冷却、打断和连发，列出可执行的测试用例。'],
  review:['审查',ScanSearch,'代码质量与风险检查','#3788a7','审查当前项目脚本的资源释放、空引用和性能风险。']
}
const builtinIds=Object.keys(builtin)
const statusOf=t=>t?.awaitingReply||t?.question?'waiting':t?.status
const labels={review:'待审核',waiting:'等待回复',running:'运行中',done:'运行已结束',stopped:'已停止',failed:'失败',queued:'等待中',idle:'空闲'}
const tabs=['工作记录','文件变更','执行结果']
const busy=t=>t&&['running','queued'].includes(t.status)
const time=(ts,date=false)=>new Date(ts).toLocaleString('zh-CN',{month:date?'2-digit':undefined,day:date?'2-digit':undefined,hour:'2-digit',minute:'2-digit',second:date?undefined:'2-digit',hour12:false})
const cls=(...v)=>v.filter(Boolean).join(' ')
// A read-only plan may fill in missing targets and tests. Validate supplied
// inputs here, then run the complete implementation checks at approval.
function planIssue(goal){
 try{
  draftGoal({prompt:goal.original,goal})
  for(const target of goal.targets)if(target.path)checkTargetPath(target.path,target.action==='preserve')
  return ''
 }catch(e){return e.message}
}
function Icon({role,size=20}){const roles=React.useContext(ProjectRoles),I=(roles[role]||builtin.review)[1];return <span className="avatar" style={{'--accent':(roles[role]||builtin.review)[3]}}><I size={size}/></span>}
function Status({value='idle',dot=false}){return <span className={cls('status',value,dot&&'dot')} title={labels[value]}><i/>{!dot&&labels[value]}</span>}
function Logo(){return <svg viewBox="0 0 48 48" width="34" height="34"><rect width="48" height="48" rx="13" fill="#6854d8"/><g fill="white"><path d="m24 6 16 9-6 3.5-10-5.7-10 5.7L8 15z"/><path d="m8 19 6 3.5v7l7 4V41L8 33.5zM40 19l-6 3.5v7l-7 4V41l13-7.5z"/><path d="m24 18 6 3.5V28l-6 3.5-6-3.5v-6.5z"/></g></svg>}
function Sample(){
 const tasks=[{id:'code',role:'code',status:'running',created:Date.now()-480000,
  prompt:'实现角色技能系统',
  steps:['分析现有架构','设计技能接口','编写技能逻辑','编写单元测试'].map((step,n)=>({step,status:n<2?'completed':n===2?'inProgress':'pending'})),
  logs:['已读取角色控制器与战斗模块','已设计主动、被动技能的通用接口','正在实现技能冷却与释放条件检查'].map((text,n)=>({at:Date.now()-(6-2*n)*60000,text})),
  diff:'diff --git a/Assets/Scripts/Skills/ISkill.cs b/Assets/Scripts/Skills/ISkill.cs\n+public interface ISkill\n+{\n+    bool CanCast { get; }\n+    void Cast();\n+}',
  result:''}]
 return {tasks,path:'',project:{name:'Arcadia · 示例'},codex:{available:true},unity:{online:false}}
}
const sample=Sample()
function projectName(project){
 const parts=project?.path?.split(/[\\/]/)
 return /^unity$/i.test(project?.name)&&parts?.length>2?parts.slice(-2).join('/'):project?.name||parts?.at(-1)
}
function Sheet({title,onClose,children}){
 effect(()=>{const fn=e=>{if(e.key==='Escape')onClose()};window.addEventListener('keydown',fn);return()=>window.removeEventListener('keydown',fn)},[])
 return <div className="overlay" onMouseDown={e=>e.target===e.currentTarget&&onClose()}><section className="sheet" role="dialog" aria-modal="true" aria-label={title}><div className="between"><h2>{title}</h2><button className="icon" title="关闭" onClick={onClose}><X/></button></div>{children}</section></div>
}
function Progress({t}){
 const count=t.steps.filter(s=>s.status==='completed').length
 return <div className="progress"><div className="between"><h3>工作进度</h3><span className="muted">{t.steps.length?count+' / '+t.steps.length+' 已完成':labels[statusOf(t)]}</span></div>
 {t.steps.length?<><div className="track"><div style={{width:100*count/t.steps.length+'%'}}/></div>
 <div className="steps">{t.steps.map((s,i)=><div key={i} className={cls('step',s.status,busy(t)&&'active')}><i>{s.status==='completed'&&<Check size={12}/>}</i>{s.step}</div>)}</div></>:<div className="hint">{t.question?'请在下方回答问题，Agent 收到回复后会继续。':busy(t)?'等待 Agent 返回计划，可在下方查看工作记录。':'这项任务没有单独的步骤计划。'}</div>}</div>
}
function Details({t,tab,setTab,stop,go,all,sim,data,Sheet,changed,retry,quote,launch}){
 const roles=React.useContext(ProjectRoles)
 const [copied,setCopied]=use(false),[proposing,propose]=use(false),[submitted,mark]=use(false)
 const finished=!sim&&t.status==='done'
 const [opened,remember]=use(false),[checked,observe]=use('')
 const output=useRef(null)
 function openReview(){
  setTab(3)
  if(tab===3)output.current?.scrollIntoView({block:'start'})
 }
 effect(()=>{if(tab===3)remember(true)},[tab])
 const sub=t.members||all.filter(x=>x.parent===t.id)
 const content=tab===1?t.diff:tab===2?t.result||t.error:null
 const disk=t.assessment?.changes
 return <>
 {t.peer&&<button className="link" onClick={()=>go(t.peer.role,t.peer.id)}>查看{roles[t.peer.role][0]}独立复核<ArrowUpRight/></button>}
 {t.parent&&<button className="link" onClick={()=>go('lead',t.parent)}><ChevronLeft/>{t.dispatched?'返回主控派发':'查看团队任务'}</button>}
 <section className="card task">
 <div className="between"><span className="eyebrow">当前任务{t.round?' · 第 '+t.round+' 轮':''}</span><div className="row"><Status value={statusOf(t)}/>{finished&&<button className="option on" onClick={openReview}><CheckCheck/>{verdictNames[checked]||(t.verdict==='accepted'?'上次验收通过':verdictNames[t.verdict]||'待验收')}</button>}{busy(t)&&!sim&&<button className="stop" onClick={stop}><Square size={11} fill="currentColor"/>停止{(t.parent&&!t.dispatched)||t.dispatch?.approvedAt?'整组':''}</button>}</div></div>
 <h2 className="prompt">{t.prompt}</h2><div className="meta"><Clock3/>{time(t.created,true)}<em/> {sim?'示例任务':t.local?'本机合成':t.dispatch?'主控任务派发':t.team?'团队协作':t.fullAccess?'完全权限':t.writable?'允许写入':'只读任务'}{t.archived?' · 已归档':''}</div>
 {t.context&&<div className="am-snapshot">项目资料 v{t.context.revision} · {t.context.enabled} 条知识 · {t.context.hasRules?'已加载开发规范':'暂无开发规范'}</div>}
 {t.profile&&<div className="am-snapshot">配置 v{t.profile.revision} · {t.profile.model||'默认模型'}{t.profile.effort?' / '+t.profile.effort:''}
 {t.profile.serviceTier!==undefined&&' · 速度 '+speedLabel(t.profile.serviceTier,t.profile)} · {t.profile.skills.length} Skills · {t.profile.pipeline&&'Unity CLI · '}{t.profile.mcp.length} MCP · {t.fullAccess?'完全权限':t.writable?'已授权写入':accessNames[t.profile.access]}</div>}
 <OutcomeLine task={t}/>
 {!t.dispatch&&t.architectureRisk&&<div className="notice warning am-architecture" role="status">
   <strong>检测到架构风险，相关实施已暂停</strong>
   <div>{t.architectureRisk.reason}</div>
   {t.architectureReview?.summary&&<div>主控复评 · {t.architectureReview.summary}</div>}
   {t.architectureReview?.id&&<button className="link" onClick={()=>go('lead',t.architectureReview.id)}>查看主控复评<ArrowUpRight/></button>}
 </div>}
 {t.architecture?.reason&&t.architecture.decision!=='pass'&&<div className="notice warning am-architecture" role="status">
   <strong>{t.architecture.decision==='blocked'?'架构方案有阻塞':'架构评估依据不足'}</strong>
   <div>{t.architecture.reason}</div>
 </div>}
 {t.correctionSource&&!sim&&<button className="link" onClick={()=>go('lead',t.correctionSource.id,false,'tab3')}>
   查看原版纠错记录<ArrowUpRight/></button>}
 <MemoryTrace task={t} go={go}/>
 {t.question&&<button className="link chat-jump" onClick={()=>{const el=document.getElementById('chat-reply');el?.scrollIntoView({block:'nearest'});el?.querySelector('textarea')?.focus()}}>回答问题<ArrowUpRight size={15}/></button>}
 <FileWarnings task={t} roles={roles}/>
 {t.dispatch?<DispatchProgress task={t} all={all} go={go} Icon={Icon} data={sim?null:data} Sheet={Sheet}/>:!t.local&&<><Progress t={t}/><DeliveryManifest task={t}/></>}
 {!sim&&t.dispatch?.approvedAt&&['stopped','failed'].includes(t.status)&&
   <Editions shortcut={launch} task={t} data={data} go={go} Sheet={Sheet}/>}
 {t.status==='done'&&!sim&&t.path&&<div className="wf-promote">{submitted
   ?<button className="link" onClick={()=>go('inbox')}><Check/>已加入待审核 · 查看</button>
   :<button className="link" onClick={()=>propose(true)}><Plus/>提为知识候选</button>}</div>}
 {proposing&&<Propose t={t} Sheet={Sheet} close={()=>propose(false)} finish={()=>{propose(false);mark(true)}}/>}
 {!t.dispatch&&sub.length>0&&<div className="children">{sub.map(s=><button className="pill" key={s.id} onClick={()=>go(s.role,s.id)}><Status value={statusOf(s)} dot/>{roles[s.role][0]}<ArrowUpRight/></button>)}</div>}
 </section>
 {tab!==3&&!!t.audio?.length&&<AudioResults t={t} go={go} Sheet={Sheet} key={t.id}/>}
 <section ref={output} className="card output"><div className="tabs">{(finished?[...tabs,'任务验收']:tabs).map((name,i)=><button className={cls(i===tab&&'selected')} key={name} onClick={i===3?openReview:()=>setTab(i)}>{name}{i===1&&(disk?disk.length>0:t.diff)&&<b/>}</button>)}{content&&<button className="icon" title="复制内容" onClick={async()=>{try{await navigator.clipboard.writeText(content);setCopied(true);setTimeout(()=>setCopied(false),1800)}catch{window.getSelection()?.selectAllChildren(document.querySelector('.output pre'))}}}>{copied?<Check/>:<Copy/>}</button>}</div>
 {finished&&<div hidden={tab!==3}>{(opened||tab===3)&&<ReviewPanel launch={launch} data={sim?null:data} go={go} task={t} output={output} visible={tab===3} observe={observe} Sheet={Sheet} changed={changed} retry={retry}/>}</div>}
 {tab===1&&disk&&<div className="rv-assessment dp-disk">
   <strong>{t.assessment.outcome}</strong>
   <FileChanges changes={disk}/>
   {content&&<small>下方为 Agent 返回的补丁，仅供参考。实际变化以目标文件的磁盘核对结果为准。</small>}
 </div>}
 {tab===2&&t.assessment&&finished&&<small className="dp-history-note">运行结束时的记录 · 当前结论请查看任务验收</small>}
 {tab===3&&finished?null:tab===0?<div className="logs">{t.logs.slice().reverse().map((line,i)=><div key={i}><time>{time(line.at)}</time><i/><div className="chat-line">{line.text}
   {!sim&&!t.local&&!t.question&&(!busy(t)||t.canSteer)&&!line.text.startsWith('等待回复 · ')&&(line.commentary||/[?？]$/.test(line.text.trim()))&&
    <button className="link chat-quote" aria-label="引用工作记录并回复" onClick={()=>quote(line.text)}>回复</button>}
   </div></div>)}</div>:content?<pre>{tab===1?content.split('\n').map((s,i)=><div key={i} className={s.startsWith('+')?'add':s.startsWith('-')?'del':''}>{s||' '}</div>):content}</pre>:tab===1&&disk?null:<div className="empty">{tab===1?<><FileCode2/>这项任务暂无文件差异</>:<><Terminal/>{busy(t)?'执行结束后在这里查看结果':'没有返回执行结果'}</>}</div>}
 </section></>
}
function Project({data,close,update,updateSettings}){
 const [path,setPath]=use(data.path),[wait,setWait]=use(false),[error,fail]=use(''),[items,setItems]=use([])
 const [saving,setSaving]=use(false),[saved,markSaved]=use(null)
 const p=data.project,settings=saving?{...data.correctionSettings,...saving}:data.correctionSettings
 async function configure(feature,enabled){
  setSaving({[feature]:enabled});fail('');markSaved(null)
  try{
   const next=await rpc('correction.configure',{path:data.path,feature,enabled,revision:settings.revision})
   updateSettings(data.path,next)
   markSaved(next.revision)
  }catch(e){fail(e.message)}finally{setSaving(false)}
 }
 async function change(next){
  setWait(true);fail('')
  try{update(await rpc('project',{path:next,from:data.path}));close()}catch(e){fail(e.message)}finally{setWait(false)}
 }
 async function discover(){setWait(true);fail('');try{const r=await rpc('discover');setItems(r.paths);if(!r.paths.length)fail('Unity CLI 未发现已就绪且可唯一匹配的主编辑器。也可直接粘贴本机项目根目录，离线查看项目。')}catch(e){fail(e.message)}finally{setWait(false)}}
 return <Sheet title="项目与连接" onClose={close}>
 <div className="health"><div><Terminal/>Codex {data.codex.version} · {data.platform==='darwin'?(data.arch==='arm64'?'macOS ARM64':'macOS x64'):data.platform==='win32'?'Windows '+data.arch:data.platform}<span>{data.codex.available?'本机就绪':'未就绪'}</span></div><div><Box/>Unity Pipeline · CLI<span>{data.unity.matched?'已匹配':data.unity.online?'在线':'未连接'}</span></div>
 <p>{data.unity.detail}</p>{data.codex.detail&&<p>{data.codex.detail}</p>}</div>
 <div className="between"><h3>Unity 项目根目录</h3><button className="link" disabled={wait} onClick={discover}>{wait?<RefreshCw className="spin"/>:<ScanSearch/>}检测编辑器</button></div>
 <input autoFocus value={path} placeholder={data.platform==='darwin'?'例如 ~/Games/MyUnityProject':'例如 D:\\Games\\MyUnityProject'} onChange={e=>setPath(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&path.trim()&&!wait)change(path)}}/>
 {data.projects.some(r=>r.path!==data.path&&!items.includes(r.path))&&<div className="ws-recent"><small>最近项目</small>{data.projects.filter(r=>r.path!==data.path&&!items.includes(r.path)).slice(0,5).map(r=><button key={r.path} disabled={wait} onClick={()=>change(r.path)} title={r.path}><FolderOpen/><span>{shortName(r.path)}<small>{r.path}</small></span><ArrowRight/></button>)}</div>}
 {items.map(i=><button className="link path" key={i} onClick={()=>setPath(i)}>{i}</button>)}
 <p>选择包含 Assets 和 ProjectSettings 的目录。Unity CLI 按完整路径匹配编辑器，不会自动打开项目或切换分支。</p>
 {p&&<div className="health"><strong>{projectName(p)} · Unity {p.version}</strong><div><GitBranch/>{p.git.branch||'无分支'}<span>{p.forceText?'Force Text':'未确认 Force Text'}</span></div><p>{p.git.reason||'当前分支干净，已通过项目写入检查。普通写入需逐次确认。'}</p></div>}
 {data.path&&settings&&<fieldset className="qc-settings" disabled={wait||!!saving}>
   <legend>当前项目的质量控制</legend>
   <div role="status"><span>{saving?'正在保存…':saved===settings.revision?'已保存':''}</span></div>
   <small title={data.path}>{shortName(data.path)} · 每轮仍需确认一次</small>
   <div className="qc-options">
     <label><input type="checkbox" checked={settings.retest} onChange={e=>configure('retest',e.target.checked)}/>自动补测</label>
     <label><input type="checkbox" checked={settings.repair} onChange={e=>configure('repair',e.target.checked)}/>自动纠错（含补写测试）</label>
   </div>
   <small>关闭会停止对应轮次，保留已写文件和历史证据。手动验证仍可用。Unity 中已启动的测试可能继续运行。</small>
 </fieldset>}
 {error&&<p role="alert" className="warning">{error}</p>}
 <div className="right">{data.path&&<button disabled={wait} onClick={()=>change('')}>断开项目</button>}<button className="primary" disabled={!path.trim()||wait} onClick={()=>change(path)}>{wait?'检测中…':'连接项目'}</button></div></Sheet>
}

function App(){
 const [live,setLive]=use(null),[demo,setDemo]=use(false),[page,setPage]=use('home'),[id,select]=use(null),[item,setItem]=use(null),[tab,setTab]=use(0)
 const [modal,show]=use(''),[error,fail]=use(''),[drawer,toggle]=use(false),[dark,theme]=use(false),[sending,wait]=use(false)
 const [routes,choose]=use({}),[landing,land]=use(''),[filter,setFilter]=use({kind:'',offset:0})
 const [savingParallel,setSavingParallel]=use(false)
 const [restricted,restrict]=use({})
 const [destinations,remember]=use({}),[replyDrafts,holdReply]=use({})
 const [planning,plan]=use(false),[planDrafts,keepPlans]=use({})
 const [taskSetup,setSetup]=use({}),[includeAudio,addAudio]=use(false),[soundChoices,selectSound]=use({})
 const [inputs,edit]=use({}),[team,group]=use(false),[grant,allow]=use(null),[spinning,spin]=use(false)
 const input=useRef(), main=useRef(), epoch=useRef(0), busyPoll=useRef(false), approval=useRef()
 const [managed,setManaged]=use('lead'),[globalMode,setGlobal]=use(false)
 const [agentDrafts,holdAgents]=use({}),[docDrafts,holdDocs]=use({})
 const [promptEdits,keepPrompt]=use({}),[navigation,reopen]=use(0)
 const data=demo?sample:live,roles=catalogFor(builtin,data?.customAgents)
 const ids=Object.keys(roles),currentPath=live?.path||'',global=!currentPath||globalMode
 const visible=ids.filter(id=>builtinIds.includes(id)||data?.agents?.[id])
 const creating=page==='create'
 const route=routes[currentPath]||'lead'
 const role=ids.includes(page)?page:creating&&ids.includes(route)?route:'lead'
 const archived=(ids.includes(page)||creating)&&!visible.includes(role)
 const bucket=global?'global':currentPath
 const roster=global?builtin:Object.fromEntries(visible.map(k=>[k,roles[k]]))
 const editing=Object.hasOwn(roster,managed)?managed:'lead'
 function applyRoster({agents,customAgents},next){
   epoch.current++
   setLive(old=>old?.path===currentPath?{...old,agents,customAgents}:old)
   setManaged(next);allow(null)
 }
 const drafts=agentDrafts[bucket]||{},docDraft=docDrafts[currentPath]||null
 const setDrafts=fn=>holdAgents(all=>({...all,[bucket]:typeof fn==='function'?fn(all[bucket]||{}):fn}))
 const setDocDraft=doc=>holdDocs(all=>({...all,[currentPath]:doc}))
 function editPlan(value){
   keepPlans(prev=>{
     const next={...prev}
     if(value)next[reviewKey]=value
     else delete next[reviewKey]
     return next
   })
 }
 const unsaved=Object.values(promptEdits).some(Boolean)||Object.keys(planDrafts).length>0||Object.values(agentDrafts).some(group=>Object.keys(group).length)||Object.values(docDrafts).some(Boolean)
 effect(()=>{
   if(!unsaved)return
   const protect=e=>{e.preventDefault();e.returnValue=''}
   window.addEventListener('beforeunload',protect)
   return()=>window.removeEventListener('beforeunload',protect)
 },[unsaved])
 function manage(k,templates=false){setDemo(false);setManaged(k);setGlobal(templates);go('agents')}
 function applyAgents(agents){
   epoch.current++
   setLive(old=>old?.path!==currentPath?old:global?{...old,templates:agents,...(!currentPath&&{agents})}:{...old,agents})
   allow(null)
 }
 function applyDocs(doc){
   epoch.current++
   const context={revision:doc.revision,token:doc.token,storage:doc.storage,issues:doc.issues,
     count:doc.entries.length,enabled:doc.entries.filter(x=>x.enabled).length,hasRules:!!doc.rules.trim()}
   setLive(old=>old?.path===currentPath?{...old,context}:old)
 }
 const tasks=data?.tasks||[], current=tasks.find(t=>t.id===id&&t.role===role)||tasks.find(t=>t.role===role&&(role!=='lead'||!t.parent))||tasks.find(t=>t.role===role)
 const focus=ids.includes(page)?(id||current?.id):null
 const currentFocus=useRef(null)
 currentFocus.current=focus
 const detail=demo?sample.tasks[0]:item?.id===focus?item:null
 const reviewKey=JSON.stringify([currentPath,focus])
 const active=tasks.filter(t=>busy(t)&&(!t.parent||t.dispatched&&t.status==='running'))
 const reviewing=detail?.dispatch?.phase==='review'
 const coordinating=detail?.dispatch?.phase==='executing'
 const roleKey=JSON.stringify([currentPath,role])
 const selectable=!!detail&&!demo&&!reviewing&&!busy(detail)&&!detail.local
 const destination=destinations[roleKey]
 const followId=selectable&&destination?.id===detail.id&&destination.follow?detail.id:''
 const taskKey=(target,kind='')=>JSON.stringify([currentPath,target,kind])
 const freshKey=taskKey(role,creating&&(planning||team)?route:'')
 const inputKey=followId?JSON.stringify([currentPath,role,followId]):freshKey
 const makeSound=soundChoices[inputKey]??(followId?(detail.renderAudio??!!detail.audio?.length):true)
 const setSound=(value,key=inputKey)=>selectSound(old=>({...old,[key]:value}))
 // Only a deliberate read-only restriction follows the unsent draft.
 // Switching the project or recipient never copies a write grant.
 function keepReadOnly(enabled){
   restrict(old=>{
     const next={...old}
     if(enabled)next[inputKey]=true
     else delete next[inputKey]
     return next
   })
 }
 const settingsFor=(group,audio,key=inputKey)=>JSON.stringify([key,group,audio])
 const settingsKey=settingsFor(planning?'plan':team,includeAudio)
 const producer=useProducerDraft(demo?null:live?.path)
 const libraryOpen=['library','favorites','prompts','saveGoal'].includes(modal)
 const inventory=useLibrarySkills(data,!demo&&(libraryOpen||page==='producer'))
 function manageSkill(k,query){
   setManaged(visible.includes(k)?k:'lead');setGlobal(false);go('agents',query)
 }
 effect(()=>{
   if(!live||demo||modal)return
   const search=e=>{
     if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.isComposing&&e.key.toLowerCase()==='k'&&!document.querySelector('[role="dialog"],dialog[open]')){
       e.preventDefault();toggle(false);show('library')
     }
   }
   window.addEventListener('keydown',search)
   return ()=>window.removeEventListener('keydown',search)
 },[!!live,demo,modal])
 function prepareTask({route:target,prompt,criteria,kind,original}){
   const isPlan=target==='plan'
   const key=taskKey(isPlan?'lead':target,isPlan?'plan':'')
   const setup=settingsFor(isPlan?'plan':false,false,key)
   const previous=taskSetup[setup]
   // Applying an empty form still records its knowledge revision. Protect real
   // edits (including an explicitly empty knowledge selection), not metadata.
   if(inputs[key]?.trim()||previous?.criteria?.length||previous?.goal||previous?.visual||previous?.learn||
      previous?.verifyEntries||previous?.knowledgeIds!==undefined||
      previous?.useMemory!==undefined&&previous.useMemory!==!!data.memorySettings?.recall)return false
   edit(old=>({...old,[key]:prompt}))
   setSetup(old=>({...old,[setup]:{criteria,lines:criteria.join('\n'),goal:{kind,original,criteria,targets:[],tests:[]}}}))
   // Starting from a recommendation must never opt in to full access.
   restrict(old=>({...old,[key]:true}))
   go('create',target)
   return true
 }
 const runOptions=taskSetup[settingsKey]||(followId&&detail.knowledgeIds?{knowledgeIds:detail.knowledgeIds}:{})
 const setOptions=options=>setSetup(prev=>({...prev,[settingsKey]:options}))
 function syncMemory(memorySettings){
   if(memorySettings){
     epoch.current++
     setLive(old=>old?.path===currentPath?{...old,memorySettings}:old)
   }
   void poll()
 }
 const countInbox=n=>setLive(old=>old?.path===currentPath?{...old,candidateCount:n}:old)
 const noteKey=JSON.stringify([currentPath,focus,'note'])
 const recovered=followId&&!Object.hasOwn(inputs,inputKey)?replyDrafts[noteKey]?.[0]||'':''
 const draft=inputs[inputKey]??recovered,text=s=>edit(x=>({...x,[inputKey]:s}))
 function quote(line){
  const prefix='关于「'+line.trim()+'」\n'
  const live=busy(detail)
  const key=JSON.stringify([currentPath,role,detail.id])
  const old=live?replyDrafts[noteKey]?.[0]||'':inputs[key]??replyDrafts[noteKey]?.[0]??''
  const value=old.startsWith(prefix)?old:prefix+old
  if(value.length>6000){fail('引用后超过 6000 字，请先精简草稿。');return}
  if(live)holdReply(all=>({...all,[noteKey]:{0:value}}))
  else{
    changeMode(true)
    edit(all=>({...all,[key]:value}))
  }
  requestAnimationFrame(()=>{
    const el=live?document.getElementById('reply-0'):input.current
    el?.focus();el?.setSelectionRange(value.length,value.length)
  })
 }
 const setProject=d=>{epoch.current++;setLive(d);select(null);setItem(null);setGlobal(false);setFilter({kind:'',offset:0});go('home')}
 function changeMode(follow){
  if(!selectable||!!followId===follow)return
  remember(old=>({...old,[roleKey]:{id:detail.id,follow}}))
  select(detail.id);fail('');allow(null);plan(false);group(false);addAudio(false)
 }
 function savePins({pins}){
   epoch.current++
   setLive(prev=>prev?.path===currentPath?{...prev,desk:{...prev.desk,pins}}:prev)
 }
 function clearTaskLinks(ids){
   const affected=new Set(ids)
   remember(prev=>Object.fromEntries(Object.entries(prev).filter(([,v])=>!affected.has(v.id))))
   setItem(prev=>affected.has(prev?.id)?null:prev)
 }
 async function tasksChanged({ids,operation}){
   const seq=++epoch.current
   if(operation==='delete'||operation==='archive')clearTaskLinks(ids)
   try{
     const next=await rpc('state')
     if(seq===epoch.current)setLive(prev=>prev?.path===next.path?next:prev)
   }catch(e){fail('任务操作已完成，刷新工作台失败。'+e.message)}
 }
 function selectRoute(key){
   choose(old=>({...old,[currentPath]:key}))
   plan(key==='plan');group(key==='team');addAudio(false);allow(null);fail('')
   requestAnimationFrame(()=>input.current?.focus())
 }
 function go(p,newID=null,fresh=false,intent=''){
  if(libraryOpen&&['agents','workflows','producer'].includes(p))reopen(n=>n+1)
  if(ids.includes(p)&&!demo){
    const key=JSON.stringify([currentPath,p])
    const target=newID||tasks.find(t=>t.role===p&&t.awaitingReply)?.id||tasks.find(t=>t.role===p&&busy(t)&&(!t.parent||t.dispatched))?.id||(p==='lead'&&!fresh&&data.pendingPlans?.[0]?.id)
    if(target||fresh)remember(old=>({...old,[key]:{id:target||null,follow:!!target}}))
    newID=target||(!fresh&&destinations[key]?.id)||null
  }
  land(intent);setPage(p);select(p==='create'?null:newID);setTab(0);toggle(false);show('');fail('');allow(null);plan(false);group(false);addAudio(false)
  if(p==='create')selectRoute(newID||(['plan','team',...visible].includes(route)?route:'lead'))
  main.current?.scrollTo(0,0)
 }
 async function poll(){
  if(busyPoll.current||demo)return
  busyPoll.current=true;const seq=epoch.current
  try{
    const state=await rpc('state')
    if(seq!==epoch.current)return
    if(live&&state.path!==live.path){setProject(state);return}
    setLive(state)
    if(focus){
      const next=await rpc('detail',{id:focus,path:state.path})
      if(seq===epoch.current)setItem(next)
    }
  }catch(e){
    if(seq!==epoch.current)return
    if(focus&&e.message==='当前项目没有这项任务'){
      clearTaskLinks([focus])
      if(currentFocus.current!==focus)return
      go('history')
      fail('任务已不存在，已返回任务记录。')
    }else fail(e.message)
  }finally{busyPoll.current=false}
 }
 effect(()=>{
  if(demo)return
  poll()
  const timer=setInterval(()=>{if(!document.hidden)poll()},active.length||!live||focus&&!detail?1200:8500)
  const fn=()=>{if(!document.hidden)poll()};document.addEventListener('visibilitychange',fn)
  return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',fn)}
 },[demo,focus,live?.path,!!detail,!!active.length])
 effect(()=>{
  if(!focus||!detail)return
  if(/^tab[0-3]$/.test(landing))setTab(Number(landing.at(-1)))
  else if(detail.status==='done')setTab(['review','compare','source','draft'].includes(landing)?3:detail.result?2:0)
  if(landing==='reply'&&detail.question)document.getElementById('reply-0')?.focus()
 },[focus,detail?.status,landing,detail?.question?.id])
 effect(()=>{
  if(!detail||demo)return
  const timer=setTimeout(()=>rpc('desk.visit',{path:detail.path,id:detail.id,tab}).catch(e=>fail(e.message)),0)
  return ()=>clearTimeout(timer)
 },[detail?.id,tab,demo])
 effect(()=>{
  if(demo||page!=='home')return
  const update=()=>poll()
  window.addEventListener('studio-drafts',update)
  return ()=>window.removeEventListener('studio-drafts',update)
 },[demo,page,currentPath])
 effect(()=>{if(coordinating||reviewing)main.current?.scrollTo(0,0)},[focus,coordinating,reviewing])
 async function refresh(){
  spin(true);fail('')
  try{const next=await rpc('refresh');if(next.path!==live.path)setProject(next);else setLive(next)}catch(e){fail(e.message)}finally{spin(false)}
 }
 async function refreshChat(){
  const key=focus
  const next=await rpc('detail',{id:key,path:currentPath})
  setItem(old=>old?.id===key?next:old)
  await poll()
 }
 async function changeParallel(enabled){
  if(savingParallel||demo)return
  setSavingParallel(true);fail('')
  try{
    const result=await rpc('parallel.set',{path:currentPath,enabled})
    epoch.current++
    setLive(old=>old?.path===currentPath?{...old,parallelFullAccess:result.parallelFullAccess}:old)
  }catch(e){fail(e.message)}finally{setSavingParallel(false)}
 }
 async function submit(confirmed=false){
  if(!draft.trim()||sending||savingParallel||demo||archived)return
  if(goalProblem){show('');fail(goalProblem);return}
  if(confirmed&&approval.current!==approvalKey){show('');fail('任务、角色权限或项目已变化，请重新核对后发送。');return}
  if(write&&!canWrite){show('');return}
  if(!confirmed&&((write&&!fullAccess)||team||runOptions.visual)){approval.current=approvalKey;show('confirm');return}
  approval.current=null
  wait(true);fail('');show('')
  try{
   const {criteria,verifyEntries,knowledgeIds,learn,visual,independent}=runOptions
   const r=await rpc('start',{path:data.path,continueFrom:followId||undefined,retryFrom:runOptions.retryFrom,goal,criteria:goal?.criteria??criteria,verifyEntries,knowledgeIds,useMemory:runOptions.useMemory??!!data.memorySettings?.recall,plan:planning,learn:!planning&&!routeToLead&&learn,visual:visual?.base64,independent,confirmImage:!!visual&&confirmed,includeAudio:team&&includeAudio,renderAudio:makeSound,contextRevision:runOptions.contextRevision??data.context?.revision,contextToken:runOptions.contextToken??data.context?.token,role,prompt:draft,team,writable:write,fullAccess,revisions:data.agents?Object.fromEntries(Object.entries(data.agents).map(([k,v])=>[k,v.revision])):undefined,branch:write?data.project?.git?.branch:undefined})
   epoch.current++;text('');setOptions({});setSound(undefined);keepReadOnly(false);go(r.architectureRouted?'lead':role,r.id)
  }catch(e){fail(e.message)}finally{wait(false)}
 }
 async function stop(){
  show('')
  try{await rpc('stop',{id:detail.id});setTab(0);await poll()}catch(e){fail(e.message)}
 }
 function simulate(on){setDemo(on);go(on?'code':'home')}
 if(!data)return <div className="boot"><Logo/><h2>Unity Agent 工作台</h2>{error?<><p>{error}</p><button onClick={()=>location.reload()}>重新连接</button></>:<div className="row muted"><LoaderCircle className="spin"/>正在连接本机服务…</div>}</div>
 const project=data.project,settings=data.agents?.[role],eligible=settings?.access==='write'
 const knowledgeIssue=data.context?.error||data.context?.issues?.[0]
 const single=!demo&&!team&&!planning&&!runOptions.visual
 const inferred=inferKind(draft)
 const requested=runOptions.goal?.kind||inferred
 const architectImplementation=role==='architect'&&(inferred==='implementation'||requested==='implementation')
 const priorGoal=followId&&!detail.dispatched&&(detail.goal?.kind==='implementation'?detail.goal:detail.resumeGoal)
 const knowledgeTask=single&&(knowledgeIntent(draft)||outputFor(runOptions.goal,role)||
   requested==='implementation'&&outputFor(priorGoal,role))
 const configuredFull=single&&!knowledgeTask&&settings?.access==='full'
 const advisory=explicitReadOnly(draft)||requested==='verification'||runOptions.goal?.kind==='report'
 const requestedFull=configuredFull&&(grant===null?(!restricted[inputKey]&&!advisory&&(!followId||!!detail.fullAccess)):grant)
 const requestedWrite=requestedFull||(single&&!knowledgeTask&&eligible&&grant===true)
 const continuing=priorGoal&&!explicitReadOnly(draft)&&(requestedWrite||planning||requested==='implementation')?priorGoal:null
 const savedGoal=continuing||runOptions.goal
 const goal=single||planning?{
   kind:requested,targets:[],tests:[],...savedGoal,...(role==='architect'&&{kind:'report'}),
   original:continuing?.original||draft.trim(),
   criteria:continuing?[...new Set([...continuing.criteria,...runOptions.criteria||[]])]:runOptions.criteria??savedGoal?.criteria??[]
 }:undefined
 const pendingRisk=followId&&(detail.architectureRisk||detail.resumeRisk||
   detail.architecturePaused&&{reason:'原任务已暂停，需重新评估'})||runOptions.retryRisk
 const impact=single&&draft.trim()&&role!=='architect'&&(goal.kind==='implementation'||requestedWrite)&&
   (pendingRisk?{level:'required',reason:pendingRisk.reason}:architectureImpact({prompt:draft,goal,writable:requestedWrite}))
 const routeToLead=impact?.level==='required'||impact?.level==='review'
 const fullAccess=!routeToLead&&requestedFull
 const write=!routeToLead&&requestedWrite
 const canWrite=fullAccess||(single&&eligible&&project?.git?.writable&&project?.forceText)
 const goalProblem=single&&draft.trim()?architectImplementation?'架构师只读，实施任务请改派主控。':knowledgeTask&&!project?'知识交付需要连接项目。':routeToLead?planIssue(goal):goalIssue(goal,[{role,kind:goal.kind,task:draft,criterion:goal.criteria.join(' '),
   renderAudio:makeSound,access:fullAccess?'full':write?'write':settings?.access==='isolated'?'isolated':'read'}]):''
 const approvalKey=JSON.stringify([data.path,role,followId,settings?.revision,project?.git?.branch,fullAccess,write,team,planning,includeAudio,makeSound,!!runOptions.visual,runOptions.useMemory??data.memorySettings?.recall,draft,goal])
 const openProject=()=>{if(!demo){toggle(false);show('project')}}
 const heading=({home:'工作台',producer:'智能制作人',create:'新任务',projects:'项目管理',knowledge:'项目知识库',workflows:'工作流模板',memory:'项目记忆',inbox:'知识审核',rules:'开发规范',agents:'Agent 管理',history:'任务记录',git:'项目变更'})[page]||'Unity '+roles[role][0]+' Agent'
 const recent=tasks.filter(t=>!t.parent&&!busy(t)&&t.status!=='review'&&(t.status!=='done'||(t.verdict&&t.verdict!=='pending')))
 const pins=(data.desk?.pins||[]).filter(k=>visible.includes(k))
 const scope=currentPath&&settings?.access!=='isolated'?data.path:data.scratch||'独立目录'
 const mode=routeToLead?'主控只读':fullAccess?'完全权限':write?'项目写入':settings?.access==='isolated'?'独立目录':'只读'
 const underway=active.filter(t=>!t.awaitingReply)
 const running=underway.filter(t=>t.dispatchPhase!=='executing')
 function move(next){setDemo(false);if(next==='agents')manage(managed);else go(next)}
 function updateVerdict(verdict){
   setItem(prev=>prev?.id===focus?{...prev,verdict}:prev)
   setLive(prev=>prev?.path===currentPath?{...prev,tasks:prev.tasks.map(x=>x.id===focus?{...x,verdict}:x)}:prev)
   void poll()
 }
 function retryTask(record){
   const criteria=detail.goal?.criteria?.length?detail.goal.criteria:detail.dispatch?.criteria||record.criteria.filter(c=>!c.entryId).map(c=>c.label)
   const reason=record.items.map((item,i)=>item.status!=='pass'?record.criteria[i].label+' · '+item.evidence:'').filter(Boolean)
   if(inputs[freshKey]?.trim()){fail('新对话还有未发送的内容，请先保留或清空草稿。');input.current?.focus();return}
   const nextTeam=!!detail.team,nextAudio=nextTeam&&!!detail.includeAudio
   const options={criteria,lines:criteria.join('\n'),goal:detail.goal,verifyEntries:record.criteria.some(c=>c.entryId)}
   if(detail.architectureRisk||detail.architecturePaused||detail.resumeRisk){
     options.retryFrom=detail.id
     options.retryRisk=detail.architectureRisk||detail.resumeRisk||{reason:'原任务已暂停，需重新评估'}
   }
   // A retry should never attach more project knowledge than the reviewed run.
   if(record.revision!==undefined)options.knowledgeIds=record.knowledge.map(e=>e.id)
   changeMode(false)
   setSetup(prev=>({...prev,[settingsFor(detail.dispatch?'plan':nextTeam,nextAudio,freshKey)]:options}))
   plan(!!detail.dispatch);group(nextTeam);addAudio(nextAudio);allow(false)
   if(detail.role==='audio')setSound(!!detail.audio?.length,freshKey)
   const request=[detail.prompt,reason.length?'复验要求':null,...reason].filter(Boolean).join('\n')
   edit(old=>({...old,[freshKey]:request.slice(0,6000)}))
   fail([request.length>6000?'内容超过 6000 字，仅带入前 6000 字。请对照退回记录补充。':'',
     record.files.some(f=>f.supplied)?'截图不会自动再次发送，需要读图时请在「知识与验收」中重新选择。':''].join(''))
   setTab(2);input.current?.focus()
 }
 const TaskList=({items,checkbox})=><div className={cls('card list',checkbox&&'task-records')}>{items.map(t=><React.Fragment key={t.id}>
   {checkbox?.(t)}<button onClick={()=>go(t.role,t.id)}>
   <Icon role={t.role} size={16}/><div><strong>{t.prompt}</strong>
     <small>{roles[t.role][0]} Agent · {time(t.created,true)}{t.parent?' · 子任务':t.dispatchPhase?' · 主控派发':t.team?' · 团队协作':''}
       {t.fullAccess&&' · 完全权限'}{t.round&&' · 第 '+t.round+' 轮'}{t.hasConflicts&&<span className="parallel-badge"> · 文件冲突提醒</span>}
       {t.status==='done'&&(!t.outcome||t.verdict==='skipped')&&' · '+(t.verdict==='accepted'?'上次验收通过':verdictNames[t.verdict]||'待验收')}
     </small><OutcomeLine task={t}/>
   </div><Status value={statusOf(t)}/><ChevronRight/></button></React.Fragment>)}
   {!items.length&&<div className="empty"><ClipboardList/>当前项目暂无任务</div>}</div>
 const warning=(data.parallelRuns||[]).find(run=>run.conflicts.length)
 const Composer=<div className="composer">
  {selectable&&<ChatMode task={detail} following={!!followId} change={changeMode}/>}
  {recovered&&<div className="notice am-advice" role="status">任务已结束，未发送的补充已保留为追问草稿。</div>}
  {!demo&&<ParallelBar data={data} roles={roles} active={active} role={role} draft={draft}
   request={{selected:runOptions.independent?['art','review']:[routeToLead?'lead':role],team,writable:write,fullAccess}}
   saving={savingParallel} sending={sending} change={changeParallel}/>}
  {planning&&<div className="dp-info">主控先只读拆解，生成清单供你审核。点击「一键派发」后，成员才会按各自权限执行。</div>}
  {routeToLead&&<div className="dp-info" role="status">{impact.reason}。发送后由主控只读拆解，{impact.level==='required'?'安排架构师先设计':'判断是否需要架构师'}。审核清单和权限后才会实施。</div>}
  {priorGoal&&!continuing&&single&&!explicitReadOnly(draft)&&<div className="dp-info">
    本轮单独验收。继续原实施任务时请核对范围并重新确认权限。
    <button className="link" onClick={()=>{setOptions({...runOptions,goal:priorGoal});show('goal')}}>沿用实施要求</button>
  </div>}
  {goalProblem&&<p role="alert" className="warning">{goalProblem} {architectImplementation?<button className="link" onClick={()=>{
    if(!prepareTask({route:'plan',prompt:draft,original:draft,criteria:goal.criteria,kind:'implementation'}))fail('主控拆解已有未发送的草稿，请先保留或清空草稿。')
  }} title="仅复制当前文字和验收标准，保留原稿。发送前请核对范围和权限。">填入主控草稿</button>:<button className="link" onClick={()=>show('goal')}>核对交付要求</button>}</p>}
  {fullAccess&&!data.fullAccessUsed&&<div className="notice am-risk am-advice" role="status"><ShieldAlert/><div>
   <strong>{project?'本项目':'独立空间'}首次使用完全权限</strong> · 发送后直接执行，可读写工作目录外的文件、运行命令并联网。只在首次使用时提醒。
   {project?.git?.reason&&<div>{project.git.reason}。请保留已有改动并遵守项目规则。</div>}
  </div></div>}
  {write&&!canWrite&&<div className="notice am-risk am-advice" role="status"><ShieldAlert/><span>项目写入暂不可用。{project?.git?.reason||'请检查工作区和 Force Text'}。可切换为只读。</span><button className="link" disabled={spinning} onClick={refresh}>重新检查</button></div>}
  <textarea ref={input} placeholder={planning?'描述整体目标、交付物和限制…':followId?'继续和'+roles[role][0]+' Agent 对话…':'给'+roles[role][0]+' Agent 分配任务…'} maxLength={6000} value={draft} disabled={sending} rows={2} onChange={e=>text(e.target.value)}
   onKeyDown={e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();submit()}}}/>
  <div className="between"><div className="row choices"><span className={cls('subtle',fullAccess&&'am-risk')} title={fullAccess?[data.path||data.scratch,project?.git?.reason].filter(Boolean).join('\n'):undefined}>{fullAccess?<ShieldAlert/>:<LockKeyhole/>}{mode}</span>
   {!creating&&role==='lead'&&<button className={cls('option',planning&&'on')} aria-pressed={planning} onClick={()=>{allow(false);plan(!planning);group(false);addAudio(false)}} title="先审清单，再按权限派发，最后主控汇总"><Network/>主控任务派发</button>}
   {!creating&&role==='lead'&&!followId&&<button className={cls('option',team&&'on')} onClick={()=>{allow(false);plan(false);group(!team);addAudio(false)}} title="5 个阶段，默认 7 次 Codex，可选音效"><UsersRound/>{team?'团队协作 · '+(includeAudio?8:7)+' 次':'团队协作'}{team&&<Check/>}</button>}
   {team&&<button className={cls('option',includeAudio&&'on')} aria-pressed={includeAudio} onClick={()=>addAudio(!includeAudio)}><AudioLines/>含音效{includeAudio&&<Check/>}</button>}
   {role==='audio'&&<button className={cls('option',makeSound&&'on')} aria-pressed={makeSound} onClick={()=>setSound(!makeSound)} title="控制本次是否启用工作台合成器，文件访问以权限标记为准"><AudioLines/>{makeSound?'生成 WAV':write?'不合成 WAV':'仅咨询'}</button>}
   <button aria-label="知识与验收" className={cls('option',Object.keys(runOptions).length&&'on')} onClick={()=>show('setup')}><ClipboardList/>知识与验收{currentPath&&settings?.access!=='isolated'&&!runOptions.independent&&(runOptions.useMemory??data.memorySettings?.recall)&&' · 记忆'}{runOptions.criteria?.length>0&&' · '+runOptions.criteria.length}{runOptions.learn&&<Check/>}{runOptions.visual&&(runOptions.independent?' · 双人审图':' · 已选图')}</button>
   {goal&&<button aria-label="交付要求" className={cls('option',(savedGoal||goal.kind==='implementation')&&'on')} disabled={sending} onClick={()=>show('goal')}>
     <FileCode2/>交付要求 · {kindLabels[goal.kind]}{goal.kind==='implementation'&&(goal.outputs?.length?' · '+goal.outputs.length+' 个非文件目标':' · '+goal.targets.length+' 个目标 / '+goal.tests.length+' 项必测')}</button>}
   {configuredFull&&!routeToLead&&<button className="option" onClick={()=>{keepReadOnly(fullAccess);allow(!fullAccess);fail('')}}>{fullAccess?'仅本次只读':'恢复完全权限'}</button>}
   {eligible&&single&&!knowledgeTask&&!routeToLead&&<button className={cls('option',write&&'on')} onClick={()=>canWrite?allow(!write):openProject()} title={canWrite?'本次允许修改项目文件':project?.git?.reason||'请先连接 Unity 项目'}><FileCode2/>{write?'取消写入':canWrite?'允许写入':project?'查看写入条件':'连接项目'}</button>}
   </div><button className="primary send" title={data.platform==='darwin'?'⌘ + Enter':'Ctrl + Enter'} disabled={!draft.trim()||!!goalProblem||sending||savingParallel||!data.codex.available||!!data.issue||(write&&!canWrite)} onClick={()=>submit()}>{sending?'提交中':planning?'生成派发清单':routeToLead?'交给主控拆解':'发送'}<ArrowUp size={16}/></button></div>
 </div>
 return <ProjectRoles.Provider value={roles}><div className={cls('app',dark&&'dark',drawer&&'expanded')}>
 {drawer&&<div className="mask" onClick={()=>toggle(false)}/>}
 <aside>
  <div className="brand"><Logo/><strong>Agent 工作台<small>UNITY STUDIO · {version}</small></strong></div>
  <button className="project" title={data.path||undefined} onClick={openProject} disabled={demo}><FolderOpen/><span>{projectName(project)||(data.path?'项目不可用':'独立空间')}</span><ChevronDown size={15}/></button>
  <Navigation data={data} page={page} move={move} active={running.length} hasDraft={!!docDraft}/>
  {!demo&&<Shortcuts {...{roles,pins,Icon,manage}} current={creating||ids.includes(page)?role:''} create={k=>go('create',k)}
    open={()=>{toggle(false);show('directory')}}
    indicators={k=><Status dot value={statusOf(tasks.find(t=>t.role===k&&t.awaitingReply)||tasks.find(t=>t.role===k&&busy(t)))}/>}/>}
  <div className="foot"><button onClick={openProject} disabled={demo}><FolderCog/>项目与连接</button>
    <div className="connection"><i className={data.codex.available?'green':''}/>Codex {data.codex.available?'本机就绪':'未就绪'}</div>
  </div>
 </aside>
 <div className="workspace">
  <header className={ids.includes(page)?'desk-role-head':''}><button className="icon menu" title="切换侧栏" onClick={()=>toggle(!drawer)}><PanelLeft/></button><div className="row crumb"><Layers3/>{heading}{ids.includes(page)&&<Status value={statusOf(detail||current)}/>}</div>
   {!demo&&<div className="desk-context">
     <button className="desk-switch" title={data.path||'切换项目'} aria-label="切换项目" onClick={openProject}><FolderOpen/><span>{projectName(project)||'独立空间'}</span><ChevronDown/></button>
     {(creating||ids.includes(page))&&!archived&&<span className={'desk-access'+((busy(detail)?detail.fullAccess:fullAccess&&!reviewing&&!coordinating)?' am-risk':'')} title={scope}>
       {fullAccess?<ShieldAlert/>:<LockKeyhole/>}{busy(detail)?detail.fullAccess?'完全权限':detail.writable?'项目写入':'只读':reviewing||coordinating?'主控只读':mode}
     </span>}
     {page!=='home'&&todoCount(data)>0&&<button className="desk-back" onClick={()=>go('home')}>待办 {todoCount(data)}</button>}
   </div>}
   <div className="tools">{demo?<button className="primary" onClick={()=>simulate(false)}>退出示例</button>:<>
    <SearchButton open={()=>show('library')} mac={data.platform==='darwin'}/>
    {ids.includes(page)&&!archived&&<button className="icon" title={'编辑当前 Agent'} onClick={()=>manage(role)}><Settings2/></button>}
    <button className="connection" title={data.unity.detail} onClick={openProject}><i className={data.unity.matched?'green':''}/>Unity CLI {data.unity.matched?'已连接':data.unity.online&&!data.path&&data.unity.count?data.unity.count+' 个编辑器':data.unity.online?'待匹配':'未连接'}</button>
    <button className="icon" disabled={spinning} title="刷新连接和 Git 状态" onClick={refresh}><RefreshCw className={spinning?'spin':''}/></button></>}
    <button className="icon" title="切换主题" onClick={()=>theme(!dark)}>{dark?<Sun/>:<Moon/>}</button></div>
  </header>
  <main ref={main}><div className="inner">
   {demo&&<div className="notice"><Info/>交互示例 · 使用虚构进度和文件，未调用 Unity CLI 或启动任务。</div>}
   {!demo&&currentPath&&knowledgeIssue&&(page==='home'||creating||ids.includes(page))&&<div role="alert" className="notice warning kb-alert">
     <TriangleAlert/><span>{knowledgeIssue}</span><button className="link" onClick={()=>go('knowledge')}>检查知识库</button>
   </div>}
   {(error||data.issue||!data.codex.available)&&<div className="notice warning"><TriangleAlert/>{error||data.issue||data.codex.detail||'请检查 Codex 登录状态'}<button className="icon" title="关闭" onClick={()=>fail('')}><X/></button></div>}
   {!demo&&<Sections data={data} page={page} go={go}/>}
   {page==='agents'&&<><div className="desk-config"><button className="link" onClick={()=>manage(managed,true)}><Layers/>全局 Agent 模板</button>
     <button className="link" onClick={openProject}><FolderCog/>项目与连接</button>
     <button className="link" onClick={()=>simulate(true)}><MonitorPlay/>查看示例</button></div>
    <details className="card desk-policy">
      <summary>并行设置</summary>
      <ParallelBar data={data} active={active} live saving={savingParallel} sending={sending} change={changeParallel}/>
      <p>仅适用于当前{currentPath?'项目':'独立空间'}。不同角色可同时以完全权限或只读方式执行。可能改动同一文件时会提醒，普通写入仍需独占工作区。</p>
    </details></>}
   {page==='projects'?<Projects key={currentPath} data={data} openProject={openProject} update={setProject} go={go} manage={manage} hasDraft={!!docDraft}/>
   :page==='memory'?<MemoryPage key={JSON.stringify([currentPath,id])} {...{data,roles,go,openProject,Sheet}} source={id} sync={syncMemory}/>
   :page==='workflows'?<Workflows key={JSON.stringify([currentPath,navigation])} initial={id} {...{data,Icon,go,openProject}}/>
   :page==='producer'?producer.waiting||<Producer key={JSON.stringify([currentPath,navigation])} {...producer} {...{data,go,Icon,inventory,roles,manageSkill}} library={show} prepare={prepareTask}/>
   :page==='knowledge'||page==='rules'||page==='inbox'?<>
    {page==='inbox'?<InboxPage initialId={id} path={currentPath} key={currentPath} Sheet={Sheet} go={go} dirty={!!docDraft} apply={applyDocs} count={countInbox}/>:<Knowledge path={currentPath} projectName={shortName(currentPath)} kind={page} summary={data.context} openProject={openProject} Sheet={Sheet} draft={docDraft} setDraft={setDocDraft} onSaved={applyDocs}/>}
   </>:page==='agents'?<Agents key={JSON.stringify([currentPath,bucket,visible,navigation])} skillQuery={id} items={data.customAgents||[]} applyRoster={applyRoster} path={currentPath} projectName={shortName(currentPath)} global={global} setGlobal={setGlobal}
    role={editing} allRoles={roster} Icon={Icon} Sheet={Sheet} selectRole={setManaged} meta={global?data.templates:data.agents} apply={applyAgents} drafts={drafts} setDrafts={setDrafts} goRole={()=>go('create',editing)} online={data.unity.matched} openProject={openProject}/>:page==='home'?<>
    {warning&&<div className="notice am-risk parallel-warning" role="status"><TriangleAlert/>
      <span>文件冲突提醒 · {roles[warning.role][0]}和{roles[warning.conflicts[0].role][0]} Agent 可能同时修改 {warning.conflicts[0].path}</span>
      <button className="link" onClick={()=>go(warning.role)}>查看任务</button>
    </div>}
    {producer.waiting||<ProducerEntry {...producer} open={()=>go('producer')}/>}
    <DeskInbox key={currentPath} {...{data,roles,go,filter,setFilter,time,Sheet,tasksChanged}}/>
    {!currentPath&&<button className="ws-connect" onClick={openProject}><FolderOpen/><span>连接项目</span><small>载入独立的 Agent 配置、资料与历史</small><ChevronRight/></button>}
    {underway.length>0&&<><div className="between section-title"><h3>进行中</h3><small>{running.length} 项执行中</small></div><TaskList items={underway}/></>}
    <div className="between section-title"><h3>常用操作</h3>
      <button className="link" onClick={()=>go('history')}>全部任务<ChevronRight/></button></div>
    <div className="desk-quick">
      <button className="card" onClick={()=>go('create','plan')}><Network/>主控拆解</button>
      {pins.map(k=><button className="card desk-mobile-pin" key={k} onClick={()=>go('create',k)}><Icon role={k} size={17}/>{roles[k][0]} Agent<ArrowUpRight/></button>)}
      <button className="card" onClick={()=>show('directory')}><UsersRound/>更多角色</button>
      <button className="card" onClick={()=>show('favorites')}><Star/>我的收藏</button>
      <button className="card" onClick={()=>show('prompts')}><LibraryBig/>{promptEdits[currentPath]?'继续编辑提示词':'提示词库'}</button>
      <button className="card" onClick={()=>show('sound')}><AudioLines/>本机合成</button>
      {currentPath&&<button className="card" onClick={()=>go('workflows')}><Layers/>从模板开始</button>}
    </div>
    {recent.length>0&&<><div className="between section-title"><h3>最近处理</h3></div><TaskList items={recent.slice(0,4)}/></>}
   </>:creating?<NewTask {...{roles,visible,role,route,Icon,go}} folder={scope} disabled={sending} select={selectRoute}>
     {archived?<p className="warning">此角色已归档，请重新选择。</p>:<>
       {Composer}
       <div className="examples">
        <button onClick={()=>go('producer')}><BrainCircuit/>智能制作人</button>
        {!draft&&<button onClick={()=>{text(roles[role][4]);input.current?.focus()}}><Plus/>填入示例</button>}
        {role==='audio'&&<button onClick={()=>show('sound')}><AudioLines/>本机合成</button>}
        {currentPath&&<button onClick={()=>go('workflows')}><Network/>从模板开始</button>}
        <button onClick={()=>manage(role)}><Settings2/>角色配置</button>
       </div>
       <small>新对话 · 不带入旧消息 · {data.platform==='darwin'?'⌘':'Ctrl'} + Enter 发送</small>
     </>}
   </NewTask>:page==='history'?<Records key={currentPath} {...{data,roles,TaskList,go,Sheet,tasksChanged}}/>:page==='git'?<>
    <div className="between title"><div><h1>项目变更</h1><p>{projectName(project)||'独立空间'}</p></div><button className="outline" onClick={openProject}><FolderOpen/>{project?'切换项目':'连接项目'}</button></div>
    {project?<section className="card task"><h3><GitBranch/>{project.git.branch||'无分支'}</h3><p>{project.git.reason||'工作区干净'} · {project.forceText?'Force Text':'未确认 Force Text'}</p>
    {project.git.files.length>0&&<pre>{project.git.files.join('\n')}</pre>}</section>:<div className="card empty"><FolderGit2/>连接 Unity 项目后可查看 Git 状态</div>}
    <div className="between section-title"><h3>允许写入的任务</h3></div><TaskList items={tasks.filter(t=>t.writable)}/>
   </>:<>
    {reviewing?<PlanEditor Sheet={Sheet} key={detail.id} task={detail} data={data} draft={planDrafts[reviewKey]} edit={editPlan}
      refresh={refreshChat} parallel={{active,saving:savingParallel,change:changeParallel}} Icon={Icon}/>:detail?<Details launch={landing} key={detail.id} data={data} quote={quote} changed={updateVerdict} retry={retryTask} Sheet={Sheet} t={detail} tab={tab} setTab={setTab} stop={()=>show('stop')} go={go} all={tasks} sim={demo}/>:focus?<div className="empty">正在读取任务…</div>:role==='audio'?<SoundLab key={currentPath} path={currentPath} go={go}/>:<div className="intro"><Icon role={role} size={28}/><h1>{roles[role][0]} Agent</h1><p>{roles[role][2]}</p>
    <button className="suggest" onClick={()=>{text(roles[role][4]);input.current?.focus()}}>{roles[role][4]}<ArrowUpRight/></button>
    {role==='code'&&<button className="link" onClick={()=>simulate(true)}><MonitorPlay/>预览技能系统开发示例</button>}</div>}
    {!demo&&detail&&!detail.local&&<ChatHistory key={'history'+detail.id} task={detail} roleName={roles[role][0]} go={go}/>}
    {!demo&&coordinating&&<div className="card dp-confirm"><ParallelBar data={data} active={active} live
      saving={savingParallel} sending={sending} change={changeParallel}/><small>点击成员的「查看任务」可以回复问题、补充要求或停止单个任务。</small></div>}
    {archived&&<div className="card ca-archived">此 Agent 已归档，历史任务仍可查阅。<button className="link" onClick={()=>manage('lead')}>前往管理</button></div>}
    {!demo&&!archived&&!reviewing&&!coordinating&&detail?.status!=='queued'&&(!focus||detail)&&<div className="bottom">
      {role==='audio'&&detail&&<button className="link" onClick={()=>show('sound')}><AudioLines/>本机合成</button>}
      {settings&&<button className="am-current" onClick={()=>manage(role)}><Settings2/>{settings.model||'默认模型'} · {settings.skills} Skills · {settings.pipeline&&'Unity CLI · '}{settings.mcp.length} MCP · 配置为{accessNames[settings.access]}</button>}
      {busy(detail)?<LiveReply task={detail} roleName={roles[role][0]} drafts={replyDrafts} changeDraft={holdReply}
         refresh={refreshChat} key={detail.id+':'+(detail.question?.id||'note')}>
        <ParallelBar data={data} roles={roles} active={active} role={role} draft="" live
          saving={savingParallel} sending={sending} change={changeParallel}/>
      </LiveReply>:Composer}
      <small>{busy(detail)?'回复保留当前权限':followId?'仅续接本角色的文字记录 · 本轮单独验收':'新对话 · 不带入旧消息'} · {project&&settings?.access!=='isolated'?projectName(project):'独立空间'} · {data.platform==='darwin'?'⌘':'Ctrl'} + Enter 发送</small>
    </div>}
   </>}
  </div></main>
 </div>
 {libraryOpen&&<Library key={currentPath} path={currentPath} project={projectName(project)} initial={modal}
   resume={promptEdits[currentPath]} keepEdit={edit=>keepPrompt(prev=>({...prev,[currentPath]:edit}))}
   roles={Object.fromEntries(visible.map(k=>[k,roles[k]]))} {...{go,producer,inventory,manageSkill}} close={()=>show('')}/>}
 {modal==='directory'&&<Sheet title="全部角色" onClose={()=>show('')}><Directory {...{data,roles,visible,pins,Icon,go,manage}} save={savePins}/></Sheet>}
 {modal==='goal'&&goal&&<GoalSetup initial={goal} roles={planning?visible.filter(k=>k!=='lead'):[role]} {...{planning,Sheet}}
  continuing={continuing} close={()=>show('')} apply={updated=>{
    setOptions({...runOptions,goal:continuing?runOptions.goal:updated,criteria:updated.criteria,lines:updated.criteria.join('\n')})
    show('');fail('')
  }}/>}
 {modal==='setup'&&<TaskSetup prompt={draft} data={data} role={role} planning={planning} following={!!followId} team={team} includeAudio={includeAudio} options={runOptions}
  close={()=>show('')} Sheet={Sheet} apply={value=>{if(value.visual)allow(false);setOptions({...value,goal:runOptions.goal});show('')}}/>}
 {modal==='sound'&&<Sheet title="新建音效" onClose={()=>show('')}><SoundLab path={currentPath} go={go}/></Sheet>}
 {modal==='project'&&<Project key={currentPath} data={data} close={()=>show('')} update={setProject}
   updateSettings={(path,correctionSettings)=>setLive(old=>old?.path===path&&old.correctionSettings.revision<=correctionSettings.revision?
    {...old,correctionSettings}:old)}/>}
 {modal==='confirm'&&<Sheet title={runOptions.visual?'确认发送截图':team?'启动团队协作':'允许本次任务写入项目'} onClose={()=>show('')}>
  {runOptions.visual?<div className="wf-visual">
    <img className="wf-approval" src={'data:'+runOptions.visual.mime+';base64,'+runOptions.visual.base64} alt="确认发送的截图"/>
    <p>{runOptions.independent?'向美术和审查分别发送同一张图与共同适用的知识，发起 2 次只读 Codex 请求。两项任务独立运行，请分别查看或停止。':
      '将预览图交给'+roles[role][0]+' Agent，发起 1 次只读 Codex 请求。'}截图会随模型请求发送并保存在本机验收记录中，请确认没有敏感信息。</p>
  </div>:<p>{team?'主控拆解后，'+(includeAudio?'策划、美术与音效并行':'策划与美术并行')+'、程序设计、测试与审查并行，最后由主控汇总。将发起最多 '+(includeAudio?8:7)+' 次只读 Codex 请求，消耗当前账户额度。':'Codex 可在工作区写入文件。工作台会在执行前复查分支、工作区和 Force Text。不会自动创建分支或提交。'}</p>}
  <div className="health">{data.path||'独立空间'}{write&&project&&<div><GitBranch/>{project.git.branch}</div>}</div>
  {goal&&<GoalSummary goal={goal}/>}
  <div className="right"><button onClick={()=>show('')}>取消</button><button className="primary" onClick={()=>submit(true)}>确认执行</button></div>
 </Sheet>}
 {modal==='stop'&&detail&&<Sheet title="停止任务" onClose={()=>show('')}><p>{detail.dispatched?'只停止当前成员任务。依赖这项交付的任务将不再执行，已写入的文件不会回滚。':detail.team||detail.parent||detail.dispatch?.approvedAt?'主控与所有未完成的子任务将一起停止，已经写入的文件不会回滚。':'停止后会保留任务记录，不会自动回滚已经写入的文件。'}</p><div className="right"><button onClick={()=>show('')}>继续运行</button><button className="stop" onClick={stop}>停止任务</button></div></Sheet>}
 </div></ProjectRoles.Provider>
}
createRoot(document.getElementById('root')).render(<App/>)
