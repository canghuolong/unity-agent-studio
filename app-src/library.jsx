import React,{useEffect,useRef,useState} from 'react'
import {Search,Star,Plus,X,ArrowUp,ArrowDown,ArrowUpRight,RefreshCw,LibraryBig,
  Pencil,Trash2,Blocks,UserRound,Compass,Network,FileText,ChevronRight} from 'lucide-react'
import {rpc} from './bridge'
import {gameWorkflows} from '../plugins/unity-agent-studio/lib/game-workflows.mjs'
import {buildIndex,searchIndex,recommendSkills} from './discovery.mjs'

const labels={role:'角色',specialty:'专业方向',workflow:'工作流',skill:'技能',prompt:'提示词'}
const icons={role:UserRound,specialty:Compass,workflow:Network,skill:Blocks,prompt:FileText}
const key=item=>item.kind+':'+item.id
const empty={skills:[],assignments:{},warnings:[]}

// Discover metadata only when the user opens search or planning. Reading a
// skill list can take longer than loading the local prompts and templates.
export function useLibrarySkills(data,enabled){
  const [record,setRecord]=useState(null),[refresh,reload]=useState(0)
  const path=data?.path
  const scope=JSON.stringify([path,Object.entries(data?.agents||{}).map(([id,p])=>[id,p.revision])])
  useEffect(()=>{
    if(!enabled||path==null)return
    let active=true
    rpc('library.skills',{path,refresh:refresh>0}).then(result=>{
      if(active)setRecord({scope,...result})
    },e=>{if(active)setRecord({scope,...empty,warnings:[e.message]})})
    return ()=>{active=false}
  },[enabled,scope,refresh])
  return {...(record?.scope===scope?record:empty),loading:record?.scope!==scope,
    refresh:()=>{setRecord(null);reload(n=>n+1)}}
}

export function SkillSuggestions({inventory,plan,goal,roles,manageSkill}){
  const {skills,assignments,warnings,loading}=inventory
  const suggestions=recommendSkills({goal,plan,skills,assignments})
  if(!goal.trim()||(!suggestions.length&&!warnings.length&&!loading))return null
  return <section aria-label="推荐技能" className="lib-suggestions">
    <strong><Blocks/>推荐技能</strong>
    {loading?<p>正在读取技能列表…</p>:suggestions.map(({skill,roles:targets,reason})=>
      <div className="lib-suggest" key={skill.id}>
        <span><b>{skill.label||skill.name}</b><small>{skill.source==='project'?'项目':'本机'} · {reason}</small></span>
        <div>{targets.map(k=>{
          const selected=assignments[k]?.includes(skill.id)
          return <button key={k} className={selected?'assigned':''} onClick={()=>manageSkill(k,skill.name)}>
            {roles[k]?.[0]||k} · {selected?'已配置':'未配置'}<ArrowUpRight/>
          </button>
        })}</div>
      </div>)}
    {warnings.length>0&&<p>{warnings[0]} <button className="link" onClick={inventory.refresh}>刷新技能</button></p>}
    {!!suggestions.length&&<small>点击查看角色配置，勾选并保存后才会启用。</small>}
  </section>
}

export function SearchButton({open,mac}){
  return <button className="lib-trigger" aria-label="全局搜索" title="全局搜索" onClick={open}>
    <Search/><span>搜索</span><kbd>{mac?'⌘':'Ctrl'} K</kbd>
  </button>
}

function PromptEditor({form,set,stored,categories,busy,save,cancel}){
  const changed=!!form.id&&!busy&&stored?.updated!==form.updated
  const input=(field,maxLength)=>({value:form[field],maxLength,onChange:e=>set({...form,[field]:e.target.value})})
  function submit(e){
    e.preventDefault()
    if(busy)return
    const {id,title,category,body}=form
    save({title,category,body,...(id&&!changed&&{id})})
  }
  return <form className="lib-edit" onSubmit={submit}>
    {changed&&<div className="lib-conflict" role="alert">
      {stored?<><strong>已保存的新版本 · {stored.title}</strong><p>{stored.body}</p></>:<strong>原提示词已被删除</strong>}
      <small>已保留你的编辑。可以另存，也可以取消后重新打开。</small>
    </div>}
    <div className="lib-fields">
      <label>标题<input aria-label="提示词标题" autoFocus required placeholder="例如，近战手感复核" {...input('title',60)}/></label>
      <label>分类<input aria-label="提示词分类" placeholder="可选" list="lib-categories" {...input('category',24)}/></label>
      <datalist id="lib-categories">{categories.map(c=><option value={c} key={c}/>)}</datalist>
    </div>
    <label><span className="between">提示词正文<small>{form.body.length} / 4600</small></span>
      <textarea aria-label="提示词正文" rows={8} required placeholder="写下想重复使用的目标和验收要求…" {...input('body',4600)}/></label>
    <div className="between"><small>仅在本机当前空间保存，不含角色权限。</small>
      <div className="row"><button type="button" disabled={busy} onClick={cancel}>取消</button>
        <button className="primary" disabled={busy||!form.title.trim()||!form.body.trim()}>{changed?'另存为新提示词':'保存提示词'}</button></div></div>
  </form>
}

const blank=body=>({title:'',category:'',body})
export function Library({path,project,roles,go,close,initial,producer,inventory,manageSkill,resume,keepEdit}){
  const dialog=useRef(),input=useRef(),list=useRef()
  const [tab,filter]=useState(initial==='favorites'?'favorites':initial==='library'?'all':'prompt')
  const [query,search]=useState(''),[category,group]=useState(''),[limit,more]=useState(40)
  const [catalog,load]=useState(null),[templates,show]=useState(gameWorkflows)
  const [error,fail]=useState(''),[busy,lock]=useState(false),[reload,retry]=useState(0)
  const [edit,setEdit]=useState(resume||(initial==='saveGoal'?blank(producer.value?.goal||''):null))
  function change(next){setEdit(next);keepEdit(next)}
  const [confirm,ask]=useState(null),[templateError,issue]=useState('')
  const {skills,assignments,loading,warnings}=inventory
  const {prompts=[],favorites=[]}=catalog||{}
  const goal=producer.value?.goal||''
  const categories=[...new Set(prompts.map(p=>p.category).filter(Boolean))]
  const items=buildIndex({roles,workflows:templates,skills,prompts,assignments})
  const byId=new Map(items.map(i=>[key(i),i]))
  const starred=new Set(favorites.map(key))
  const pinned=favorites.map(p=>byId.get(key(p))||{...p,title:labels[p.kind]+'暂不可用',description:p.id,missing:true})
  const groupItems=tab==='favorites'?pinned:tab==='all'?items:items.filter(i=>i.kind===tab&&(!category||i.category===category))
  const results=searchIndex(groupItems,query)
  useEffect(()=>{
    const el=dialog.current
    el.showModal()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    let active=true
    rpc('library.list',{path}).then(result=>{if(active)load(result)},e=>{if(active)fail(e.message)})
    if(path)rpc('workflow.list',{path}).then(result=>{if(active)show([...result.items,...result.examples])},e=>{if(active)issue(e.message)})
    return ()=>{active=false}
  },[path,reload])
  useEffect(()=>{
    more(40)
    if(list.current)list.current.scrollTop=0
  },[tab,query,category])
  useEffect(()=>{
    if(!edit&&!confirm)input.current?.focus()
  },[!!edit,confirm])
  function dismiss(){
    if(busy)return
    if(confirm)ask(null)
    else if(edit)ask({action:'cancel'})
    else close()
  }
  function choose(kind){
    filter(kind);group('');search('');input.current?.focus()
  }
  async function mutate(action,fields){
    if(!catalog||busy)return
    lock(true);fail('')
    try{
      const result=await rpc('library.'+action,{path,revision:catalog.revision,...fields})
      load(result);ask(null)
      if(action==='save'){change(null);choose('prompt')}
      if(action==='delete'&&category&&!result.prompts.some(p=>p.category===category))group('')
    }catch(e){fail(e.message);ask(null)}finally{lock(false)}
  }
  function prefill(patch){
    producer.update({...producer.value,...patch})
    go('producer')
  }
  function open(item){
    if(item.missing||busy)return
    if(item.kind==='role')go('create',item.id)
    if(item.kind==='skill')manageSkill(item.roles?.[0]||'lead',item.name)
    if(item.kind==='workflow'){
      if(path)go('workflows',item.id)
      else prefill({scene:item.id,mode:'standard',specialty:''})
    }
    if(item.kind==='specialty')prefill({mode:'quick',scene:'',specialty:item.id})
    if(item.kind==='prompt'){
      if(goal.trim()&&goal!==item.body)ask({action:'reuse',item})
      else prefill({goal:item.body})
    }
  }
  function row(item,index){
    const {kind,id,title,description,missing}=item
    const Mark=icons[kind],pinned=starred.has(key(item))
    const order=tab==='favorites'&&!query.trim()
    const action={role:'新任务',specialty:'制作人',workflow:path?'查看模板':'预览',skill:'配置',prompt:'填入目标'}[kind]
    const detail=kind==='skill'?[item.source==='project'?'项目':'本机',item.name!==title&&item.name,item.relativePath].filter(Boolean).join(' · '):item.category
    const blocked=!!(producer.waiting||producer.clearing)&&['prompt','specialty',...(!path?['workflow']:[])].includes(kind)
    return <li key={key(item)}>
      <button className="lib-result" aria-label={'打开 '+title} disabled={busy||missing||blocked} onClick={()=>open(item)}
        title={description} onKeyDown={e=>{
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault()
            const rows=list.current.querySelectorAll('.lib-result')
            if(e.key==='ArrowUp'&&!index)input.current.focus()
            else rows[index+(e.key==='ArrowDown'?1:-1)]?.focus()
          }
        }}>
        <span className={'lib-mark lib-'+kind}><Mark/></span>
        <span className="lib-info"><span><strong>{title}</strong><small>{labels[kind]}{detail?' · '+detail:''}</small></span>
          <small>{description}</small></span>
        {!missing&&<span className="lib-action">{action}<ChevronRight/></span>}
      </button>
      {order&&<div className="lib-controls">
        {index>0&&<button className="icon" aria-label={'上移 '+title} title="上移" disabled={busy} onClick={()=>mutate('move',{kind,id,delta:-1})}><ArrowUp/></button>}
        {index<favorites.length-1&&<button className="icon" aria-label={'下移 '+title} title="下移" disabled={busy} onClick={()=>mutate('move',{kind,id,delta:1})}><ArrowDown/></button>}
      </div>}
      {kind==='prompt'&&!missing&&<div className="lib-controls">
        <button className="icon" title="编辑提示词" aria-label={'编辑 '+title} disabled={busy}
          onClick={()=>setEdit(prompts.find(p=>p.id===id))}><Pencil/></button>
        <button className="icon" title="删除提示词" aria-label={'删除 '+title} disabled={busy}
          onClick={()=>ask({action:'delete',item})}><Trash2/></button>
      </div>}
      <button className="icon lib-star" aria-label={(pinned?'取消收藏 ':'收藏 ')+title} aria-pressed={pinned} title={pinned?'取消收藏':'收藏'}
        disabled={!catalog||busy} onClick={()=>mutate('favorite',{kind,id,enabled:!pinned})}><Star/></button>
    </li>
  }
  const refresh=()=>{fail('');issue('');load(null);retry(n=>n+1);inventory.refresh()}
  return <dialog className="lib-dialog" aria-label="全局搜索" ref={dialog} onCancel={e=>{e.preventDefault();dismiss()}}
    onClick={e=>{if(e.target===dialog.current)dismiss()}}>
    <div className="lib-panel">
      <div className="lib-top">
        {edit?<h2><LibraryBig/>{edit.id?'编辑提示词':'新建提示词'}</h2>:confirm?<h2>{confirm.action==='delete'?'删除提示词':'填入制作人'}</h2>:
          <><Search/><input ref={input} type="search" aria-label="搜索角色、专业方向、工作流、技能和提示词"
            placeholder="搜角色、方向、工作流、技能或提示词" value={query} onChange={e=>search(e.target.value)}
            onKeyDown={e=>{
              if(e.nativeEvent.isComposing)return
              if(e.key==='ArrowDown'){e.preventDefault();list.current?.querySelector('.lib-result:not(:disabled)')?.focus()}
              if(e.key==='Enter')list.current?.querySelector('.lib-result:not(:disabled)')?.click()
            }}/></>}
        <button className="icon" aria-label="关闭搜索" disabled={busy} onClick={dismiss}><X/></button>
      </div>
      {error&&<div className="lib-error" role="alert">{error} <button className="link" onClick={refresh}>刷新列表</button></div>}
      {edit&&<div hidden={!!confirm}><PromptEditor form={edit} set={change} stored={prompts.find(p=>p.id===edit.id)} categories={categories} busy={busy||!catalog}
        save={form=>mutate('save',form)} cancel={()=>{change(null);fail('')}}/></div>}
      {confirm?<section className="lib-confirm">
        {confirm.action==='cancel'?<><p>放弃尚未保存的提示词编辑？</p><div className="right">
          <button onClick={()=>ask(null)}>继续编辑</button><button className="stop" onClick={()=>{keepEdit(null);close()}}>放弃编辑</button></div></>:
        confirm.action==='delete'?<><p>删除「{confirm.item.title}」及相应收藏？已创建的任务和草稿会保留。</p>
          <div className="right"><button disabled={busy} onClick={dismiss}>取消</button>
            <button className="stop" disabled={busy} onClick={()=>mutate('delete',{id:confirm.item.id})}>确认删除</button></div></>:
        <><strong>当前目标</strong><p>{goal}</p><strong>{confirm.item.title}</strong><p>{confirm.item.body}</p>
          <div className="right"><button onClick={dismiss}>取消</button><button className="outline" onClick={()=>prefill({goal:confirm.item.body})}>替换目标</button>
            <button className="primary" disabled={goal.length+confirm.item.body.length+1>4600}
              onClick={()=>prefill({goal:goal+'\n'+confirm.item.body})}>追加到目标</button></div></>}
      </section>:!edit&&<>
        <div className="lib-tabs" role="group" aria-label="搜索范围">
          {Object.entries({all:'全部',favorites:'收藏',...labels}).map(([kind,label])=>
            <button key={kind} aria-pressed={tab===kind} onClick={()=>{filter(kind);group('')}}>{kind==='favorites'&&<Star/>}{label}</button>)}
        </div>
        {tab==='prompt'&&<div className="lib-categories between">
          <select aria-label="按分类筛选" value={category} onChange={e=>group(e.target.value)}>
            <option value="">全部分类</option>{categories.map(c=><option key={c}>{c}</option>)}</select>
          <button className="link" disabled={!catalog||busy} onClick={()=>setEdit({...blank(''),category})}><Plus/>新建提示词</button>
        </div>}
        <div className="lib-scroll" ref={list}>
          {results.length?<ul>{results.slice(0,limit).map(row)}</ul>:
            <div className="empty"><Search/><p>{!catalog&&!error?'正在读取…':query.trim()?'没有匹配项，试试其他关键词。':
              tab==='favorites'?'还没有收藏。点击结果右侧的星标，保存常用条目。':
              tab==='prompt'?'把常用目标存成提示词，下次可以直接填入制作人。':
              loading?'正在读取技能列表…':'此分类暂无内容。'}</p></div>}
          {results.length>limit&&<button className="link lib-more" onClick={()=>more(n=>n+40)}>显示更多</button>}
        </div>
        {(templateError||warnings.length>0)&&<small className="lib-error">{templateError||warnings[0]}</small>}
        <div className="lib-footer">
          <small>{project||'独立空间'}</small><small aria-live="polite">{results.length} 项{loading?' · 正在读取技能…':''}</small>
          <button className="icon" title="刷新列表" aria-label="刷新列表" disabled={busy} onClick={refresh}><RefreshCw/></button>
        </div>
      </>}
    </div>
  </dialog>
}
