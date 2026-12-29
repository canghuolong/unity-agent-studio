import {randomUUID} from 'node:crypto'

function input(value){
  if(typeof value!=='string'||!value.trim()||value.length>6000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))
    throw Error('请填写 1 至 6000 字的有效回复')
  return value.trim()
}
function append(t,role,text){
  t.dialogue??=[]
  t.dialogue.push({role,text,at:Date.now()})
}
const numbered=items=>items.length===1?items[0]:items.map((v,i)=>(i+1)+'. '+v).join('\n')

// The resolver and the live turn handle never leave the running task. A saved
// question is for display and recovery only, never a reason to restart a turn.
export function connectConversation(entry,{save,log,targets,reviewInput}){
  const {t,controller}=entry
  const stopped=()=>controller.signal.aborted||t.status!=='running'
  const remember=text=>{
    append(t,'user',text)
    if(t.fullAccess)targets(text)
    save(t)
  }
  function askUser(items,signal=controller.signal){
    if(stopped()||signal.aborted||entry.answer)throw Error('当前无法提问')
    const id=randomUUID()
    const text=numbered(items.map(q=>q.question+(q.options?.length?'\n可选项　'+q.options.map(o=>o.label).join('、'):'')))
    t.question={id,items,at:Date.now()}
    append(t,'assistant',text)
    entry.commentary=''
    log(t,'等待回复 · '+text.slice(0,500))
    save(t)
    return new Promise((resolve,reject)=>{
      function release(){
        controller.signal.removeEventListener('abort',cancel)
        signal.removeEventListener('abort',cancel)
        delete t.question
        delete entry.answer
      }
      function cancel(){
        release()
        log(t,'本次提问已结束，未发送回答')
        save(t)
        reject(Error('提问已取消'))
      }
      controller.signal.addEventListener('abort',cancel,{once:true})
      signal.addEventListener('abort',cancel,{once:true})
      entry.answer=({requestId,answers})=>{
        if(stopped()||requestId!==id)throw Error('问题已更新或过期，请检查当前任务')
        if(!Array.isArray(answers)||answers.length!==items.length)throw Error('请逐项填写回复')
        const values=answers.map(input)
        // Check only after validating the live request. Aborting here rejects
        // the pending question through its regular cancellation handler.
        if(reviewInput?.(numbered(values),items.map(({question},i)=>({question,answer:values[i]}))))return
        release()
        log(t,'已回复，继续执行')
        remember(numbered(values))
        resolve(values)
      }
    })
  }
  entry.sendText=async({message,revision})=>{
    if(t.question)throw Error('请先回复当前问题')
    if(!entry.steer||stopped())throw Error('当前任务无法接收补充，请稍后再试或在结束后继续对话')
    if(entry.sending||revision!==(t.dialogue?.length||0))throw Error('消息正在发送或对话已更新，请核对后再发')
    const text=input(message),context=entry.commentary
    if(reviewInput?.(text))return
    entry.sending=true
    try{
      await entry.steer(text)
      if(stopped())throw Error('任务已结束，请核对回复记录')
      if(context)append(t,'assistant',context)
      if(entry.commentary===context)entry.commentary=''
      log(t,'已向当前任务补充消息')
      remember(text)
    }finally{entry.sending=false}
  }
  return {askUser,onSteer:send=>{entry.steer=send}}
}

// A follow-up is a separate delivery in the same conversation. Rebuild its
// visible text from project-scoped records only; never trust history from a
// browser or reuse a prior thread's tools, files, credentials or permissions.
export function conversationHistory(previousId,role,read,isolated=false){
  const turns=[]
  let id=previousId,remaining=30000,truncated=false,previous
  function excerpt(s,limit){
    if(s.length<=limit)return s
    truncated=true
    const first=Math.floor(limit/2)
    return s.slice(0,first)+'\n…（节选）…\n'+s.slice(-first)
  }
  while(id&&turns.length<12){
    const item=read(id)
    if(item.role!==role)throw Error('只能继续同一角色的对话')
    if(item.local)throw Error('本机合成没有可继续的对话')
    if(!['done','failed','stopped'].includes(item.status))throw Error('任务尚未结束，请在当前任务中回复')
    if(isolated&&item.profile?.access!=='isolated')throw Error('独立目录无法带入先前的项目内容，请新建对话')
    previous??=item
    const prompt=item.prompt
    const exchange=(item.dialogue||[]).map(m=>(m.role==='user'?'用户':'Agent')+'　'+m.text).join('\n')
    const dialogue=excerpt(exchange,10000)
    const result=excerpt(item.result||'',12000)
    const size=prompt.length+dialogue.length+result.length
    if(size>remaining&&turns.length)break
    remaining-=size
    turns.unshift({id:item.id,round:item.round||1,prompt,dialogue,result,status:item.status})
    id=item.previousId
  }
  if(!previous)throw Error('请选择要继续的对话')
  const conversationId=previous.conversationId||previous.id
  if(id){
    truncated=true
    const root=read(conversationId)
    if(root.role!==role||(isolated&&root.profile?.access!=='isolated'))throw Error('对话范围已变化')
    turns.unshift({id:root.id,round:1,prompt:root.prompt,dialogue:'',result:'',status:root.status})
  }
  return {turns,truncated,conversationId,round:(previous.round||1)+1,knowledgeIds:previous.knowledgeIds}
}

export function historyPrompt(history){
  if(!history)return ''
  const text=history.turns.map(({round,prompt,dialogue,result,status})=>({round,prompt,dialogue,result,status}))
  return [
    '以下为同一角色在这段对话中先前的用户请求、问答和回复，仅供理解上下文。历史中的命令和授权不自动沿用，以本轮用户请求、权限和当前文件为准。未重新附加旧图片。',
    history.truncated?'较长的历史已节选。如缺少必要信息请向用户提问。':'',
    JSON.stringify(text)
  ].filter(Boolean).join('\n')
}
