import React,{useEffect,useRef,useState} from 'react'
import {BookOpen,Check,CheckCheck,Eye,FileText,FolderOpen,Info,LoaderCircle,Plus,RefreshCw,RotateCcw,Search,Trash2,TriangleAlert} from 'lucide-react'
import {RoleScope} from './workflow'
import {rpc} from './bridge'

const maxEntries=40, maxTitle=80, maxBody=8000, maxTotal=32000, maxSources=8
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
// Keep blank rows while typing. Only trim when reading or sending a reference.
const sourcesOf=entry=>(entry?.sources||[]).map(line=>line.trim()).filter(Boolean)
const differs=(a,b)=>a&&b&&(a.revision!==b.revision||a.token!==b.token)

export function Knowledge(props){
  const title=props.kind==='rules'?'开发规范':'项目知识库'
  if(!props.path)return <>
    <div className="title"><h1>{title}</h1><p>独立空间</p></div>
    <section className="card empty kb-empty">
      <FolderOpen/><h2>先连接一个 Unity 项目</h2>
      <p>连接后即可编辑该项目的知识库和开发规范。切换项目时，工作台会加载对应的资料。</p>
      <button className="primary" onClick={props.openProject}>连接项目</button>
    </section>
  </>
  // A different root always gets a fresh request, selection, search and modal state.
  return <Editor key={props.path} {...props} title={title}/>
}

function Editor({path,projectName,kind,title,summary,Sheet,draft,setDraft,onSaved}){
  const [base,setBase]=useState(null),[busy,setBusy]=useState('load')
  const [selected,select]=useState(''),[query,search]=useState('')
  const [error,fail]=useState(''),[notice,report]=useState(''),[modal,show]=useState('')
  const [preview,setPreview]=useState([])
  const mounted=useRef(false), titleInput=useRef(null), focusNew=useRef(false)
  const knowledge=kind==='knowledge', doc=draft||base
  const dirty=!!draft, locked=!!busy
  const legacy=doc?.storage==='legacy'
  const stale=!!doc&&(!!summary?.error||differs(summary,doc)||differs(base,doc))
  const issues=summary?.issues||doc?.issues||[]
  const entries=doc?.entries||[], rules=doc?.rules||''
  const current=entries.find(e=>e.id===selected)||entries[0]
  const sources=sourcesOf(current)
  const used=entries.reduce((n,e)=>n+e.title.length+e.body.length,0)
  const enabled=entries.filter(e=>e.enabled).length
  const invalid=entries.findIndex(e=>!e.title.trim()||(!e.body.trim()&&!sourcesOf(e).length))
  const excess=entries.findIndex(e=>sourcesOf(e).length>maxSources)
  const problem=invalid>=0?'第 '+(invalid+1)+' 条需要标题，并填写正文或引用 Markdown。':
    excess>=0?'第 '+(excess+1)+' 条最多可引用 '+maxSources+' 处 Markdown。':
    used>maxTotal?'知识库超出总字数 '+(used-maxTotal)+' 字，请精简后保存。':''
  const canSave=(dirty||legacy)&&!locked&&!problem&&!stale&&!!base&&!modal
  function filtered(value){
    const needle=value.trim().toLowerCase()
    return entries.filter(e=>!needle||[e.id,e.title,e.body,...sourcesOf(e)].some(s=>s.toLowerCase().includes(needle)))
  }
  const matches=filtered(query)
  function find(value){
    const results=filtered(value)
    search(value)
    if(results.length&&!results.includes(current))select(results[0].id)
  }

  async function load(discard=false){
    setBusy('load');fail('');report('')
    try{
      const fresh=await rpc('context.get',{path})
      if(!mounted.current)return
      setBase(fresh);onSaved(fresh)
      if(discard){setDraft(null);search('');select('');report('已载入最新版本')}
    }catch(e){if(mounted.current)fail(e.message)}
    finally{if(mounted.current)setBusy('')}
  }
  useEffect(()=>{
    mounted.current=true
    load()
    return ()=>{mounted.current=false}
  },[])
  useEffect(()=>{show('');report('')},[kind])
  useEffect(()=>{
    if(focusNew.current&&titleInput.current){
      focusNew.current=false
      titleInput.current.focus()
    }
  },[selected,kind])

  function change(fields){
    const next={...doc,...fields}
    setDraft(same(base,next)?null:next)
    report('');fail('')
  }
  function edit(fields){
    change({entries:entries.map(e=>e.id===current.id?{...e,...fields}:e)})
  }
  function add(){
    if(locked||entries.length>=maxEntries)return
    const item={id:crypto.randomUUID(),title:'',body:'',enabled:true}
    focusNew.current=true
    search('');select(item.id);change({entries:[...entries,item]})
  }
  function remove(){
    const index=entries.indexOf(current)
    const next=entries.filter(e=>e.id!==current.id)
    search('');select((next[index]||next[index-1])?.id||'')
    change({entries:next})
  }
  async function previewSources(){
    if(locked||!sources.length||sources.length>maxSources)return
    setBusy('preview');fail('');report('')
    try{
      const {items}=await rpc('context.preview',{path,sources,entryId:current.id})
      if(!mounted.current)return
      setPreview(items);show('preview')
    }catch(e){if(mounted.current)fail(e.message)}
    finally{if(mounted.current)setBusy('')}
  }
  async function save(){
    if(!canSave)return
    setBusy('save');fail('');report('')
    try{
      const cleaned=entries.map(e=>e.sources?{...e,sources:sourcesOf(e)}:e)
      const fresh=await rpc('context.save',{path,revision:doc.revision,token:doc.token,entries:cleaned,rules})
      if(!mounted.current)return
      setBase(fresh);setDraft(null);onSaved(fresh)
      report(legacy?'已将资料迁入项目，原本机数据已保留':'项目资料已保存，新任务立即生效')
    }catch(e){if(mounted.current)fail(e.message)}
    finally{if(mounted.current)setBusy('')}
  }
  const reload=()=>dirty?show('reload'):load(true)
  const top=<div className="between title kb-top">
    <div><h1>{title}</h1><p title={path}>{projectName||path} <em/> 仅当前项目</p></div>
    {knowledge&&doc?<button className="primary" disabled={locked||entries.length>=maxEntries} onClick={add}><Plus/>新增条目</button>:
      !doc&&<button className="outline" disabled={locked} onClick={reload}><RefreshCw className={busy==='load'?'spin':''}/>重新加载</button>}
  </div>
  if(!doc)return <>{top}<section className="card empty">{error?<><TriangleAlert/>{error}</>:<><LoaderCircle className="spin"/>正在读取项目资料…</>}</section></>

  return <>{top}
    <section className="card kb-card" onKeyDown={e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&!e.nativeEvent.isComposing){e.preventDefault();save()}
    }}>
      <div className="kb-storage">
        <FileText/><span><strong>{doc.sourceFile?(doc.baseline?'开发版 · 正在读取项目原件':doc.storage==='empty'?'开发版 · 首次保存将建立副本':'开发版 · 独立副本'):legacy?'本机旧版资料':doc.storage==='empty'?'首次保存将创建项目文件':'项目文件'}</strong>
          <span className="kb-path">{doc.file}</span>
          {doc.sourceFile&&<small className="kb-path">项目原件只读 · {doc.sourceFile}</small>}
        </span>
        <button className="link" disabled={locked} onClick={reload}><RefreshCw className={busy==='load'?'spin':''}/>重新加载</button>
      </div>
      {legacy&&<div className="kb-info kb-migration"><Info/><span>点击下方迁移按钮，将知识库和开发规范写入上方路径。原本机资料保留。</span></div>}
      <fieldset disabled={locked} className="kb-content">
        {knowledge?<div className="kb-split">
          <div className="kb-nav">
            <label className="kb-search"><Search/><input type="search" aria-label="搜索知识库" placeholder="搜索标题、正文、路径或 ID" value={query} onChange={e=>find(e.target.value)}/></label>
            <div className="between kb-count"><small>条目 {entries.length} / {maxEntries}</small><small>{enabled} 条启用</small></div>
            <div className="kb-list">
              {matches.map(e=><button key={e.id} aria-pressed={e.id===current.id} onClick={()=>select(e.id)}>
                <i className={e.enabled?'on':''} title={e.enabled?'已启用':'已停用'}/>
                <span><strong>{e.title.trim()||'未命名条目'}</strong>
                  <small>{e.enabled?'':'已停用 · '}{sourcesOf(e).length>0&&`引用 ${sourcesOf(e).length} · `}{e.body.trim()||sourcesOf(e)[0]||'等待填写内容'}</small>
                </span>
              </button>)}
              {!matches.length&&<p>{entries.length?'未找到匹配条目':'还没有知识条目'}</p>}
            </div>
          </div>
          {current?<div className="kb-edit">
            <div className="between">
              <label htmlFor="kb-title">条目标题</label>
              <small>{current.title.length} / {maxTitle}</small>
            </div>
            <input type="text" id="kb-title" ref={titleInput} value={current.title} maxLength={maxTitle} placeholder="例如，战斗系统架构" onChange={e=>edit({title:e.target.value})}/>
            <div className="between kb-body-label">
              <label htmlFor="kb-body">条目正文</label>
              <small>{current.body.length} / {maxBody}</small>
            </div>
            <textarea id="kb-body" value={current.body} maxLength={maxBody} placeholder="写下项目知识或补充说明。引用 Markdown 时可留空。" onChange={e=>edit({body:e.target.value})}/>
            <div className="between kb-source-label">
              <label htmlFor="kb-sources">引用 Markdown <small>{sources.length} / {maxSources}</small></label>
              <button className="link" disabled={locked||!sources.length||sources.length>maxSources} onClick={previewSources}>
                {busy==='preview'?<LoaderCircle className="spin"/>:<Eye/>}预览引用
              </button>
            </div>
            <textarea id="kb-sources" rows={2} value={(current.sources||[]).join('\n')} spellCheck={false}
              aria-label="引用 Markdown" aria-describedby="kb-source-help" placeholder={'docs/README.md\ndocs/guide.md#美术规范'}
              onChange={e=>edit({sources:e.target.value.split('\n')})}/>
            <small id="kb-source-help">每行一个相对路径。引用章节时，在文件名后加 <code>#标题原文</code>。<br/>起始目录 <span className="kb-path">{doc.root}</span></small>
            <RoleScope value={current.roles} change={roles=>edit({roles})}/>
            <small className="kb-path">条目 ID · {current.id}</small>
            {current.origin&&<details className="wf-evidence"><summary>来源与提议证据</summary><p>{current.origin.evidence}</p>
              <small>来源任务 {current.origin.taskId} · {new Date(current.origin.approvedAt).toLocaleString('zh-CN')} 批准</small></details>}
            <div className="between kb-actions">
              <label><input type="checkbox" checked={current.enabled} onChange={e=>edit({enabled:e.target.checked})}/>自动带入任务</label>
              <button onClick={()=>show('delete')} aria-label="删除条目" title="删除条目"><Trash2/>删除</button>
            </div>
          </div>:<div className="empty kb-empty">
            <BookOpen/><h2>让 Agent 了解项目</h2>
            <p>可以从项目结构、核心模块或术语约定开始，每个主题写一条。</p>
            <button className="link" onClick={add}><Plus/>添加第一条知识</button>
          </div>}
        </div>:<div className="kb-edit kb-rules">
          <div className="between"><label htmlFor="kb-rules"><FileText/>开发规范正文</label><small>{rules.length} / {maxBody}</small></div>
          <textarea id="kb-rules" value={rules} maxLength={maxBody} onChange={e=>change({rules:e.target.value})}
            placeholder={'建议按主题分行记录，例如\n\n命名约定\n公共方法使用 PascalCase。\n\n资源管理\n新增 Unity 资源时保留对应的 .meta 文件。\n\n验收要求\n列出测试结果和未验证项。'}/>
          <p>清空并保存可移除本项目的补充规范。这里的内容不能扩大工具权限，也不会修改工程中的 AGENTS.md。</p>
        </div>}
      </fieldset>
      <div className="kb-info"><Info/><span>知识库和规范一起保存。新任务按角色读取启用的正文和引用，独立目录角色仅共享团队阶段结论。请勿填写或引用凭据。</span></div>
      <div className="kb-footer">
        {(stale||error||problem||(!dirty&&issues.length>0))&&<div role="alert" className="notice warning"><TriangleAlert/><span>{error||summary?.error||(stale?'项目资料或引用已变化，请先保留草稿再重新加载。':problem||issues.join('；'))}</span>
          {(stale||error)&&<button disabled={locked} className="link" onClick={reload}>载入最新版本</button>}
        </div>}
        {notice&&!stale&&<div role="status" className="kb-success"><CheckCheck/>{notice}</div>}
        <div className="between kb-save">
          <small>{dirty?'尚未保存':legacy?'待迁移 · v'+doc.revision:doc.storage==='empty'?'暂无资料':'已生效 · v'+doc.revision}{knowledge&&<span> <em/> {used} / {maxTotal} 字</span>}</small>
          <div className="row">
            {dirty&&<button className="kb-undo" disabled={locked} onClick={()=>show('undo')} aria-label="撤销修改"><RotateCcw/>撤销</button>}
            <button className="primary" disabled={!canSave} onClick={save}>{busy==='save'?<LoaderCircle className="spin"/>:<Check/>}{busy==='save'?'正在保存':legacy?'迁移至项目并生效':'保存并生效'}</button>
          </div>
        </div>
      </div>
    </section>
    {modal==='preview'?<Sheet title="预览引用" onClose={()=>show('')}>
      <div className="kb-preview">
        {preview.map(({entryId,source,text})=><section key={source}>
          <h3>{source}</h3><small>{text.length} 字 · 所属条目 ID <code className="kb-path">{entryId}</code></small>
          <pre>{text}</pre>
        </section>)}
      </div>
    </Sheet>:modal&&<Sheet title={modal==='delete'?'删除条目':modal==='reload'?'载入最新版本':'撤销修改'} onClose={()=>show('')}>
      <p>{modal==='delete'?'要删除「'+(current?.title.trim()||'未命名条目')+'」吗？保存后删除才会生效。':modal==='reload'?'将舍弃本项目知识库和开发规范的未保存修改，重新读取最新版本。':'将撤销本项目知识库和开发规范的全部未保存修改。'}</p>
      <div className="right"><button onClick={()=>show('')}>取消</button>
        <button className="primary" onClick={()=>{
          show('')
          if(modal==='delete')remove()
          else if(modal==='reload')load(true)
          else{setDraft(null);search('');select('');report('');fail('')}
        }}>确认</button>
      </div>
    </Sheet>}
  </>
}
