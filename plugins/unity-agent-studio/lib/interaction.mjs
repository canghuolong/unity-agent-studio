// Only explicit questions and live text can cross this bridge. Approvals,
// including permission and MCP requests, stay in the runner's deny path.
export const askTool={
  type:'function',name:'studio_ask_user',deferLoading:false,
  description:'需要用户决定或补充信息才能继续时，向当前任务提问并等待真人回复。可给出简短选项或空数组。不得索取密码、令牌或任何权限。',
  inputSchema:{type:'object',additionalProperties:false,required:['question','options'],properties:{
    question:{type:'string',minLength:1,maxLength:1500},
    options:{type:'array',maxItems:6,items:{type:'string',minLength:1,maxLength:160}}
  }}
}

function itemsFor(p,dynamic,clean){
  let questions=p.questions
  if(dynamic){
    const a=p.arguments
    if(p.namespace!=null||!a||typeof a!=='object'||Object.keys(a).some(k=>!['question','options'].includes(k))||
      !Array.isArray(a.options)||a.options.length>6)return
    questions=[{id:'answer',question:a.question,options:a.options.map(label=>({label}))}]
  }
  if(!Array.isArray(questions)||!questions.length||questions.length>3)return
  const valid=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n
  const ids=new Set(),items=[]
  for(const q of questions){
    if(!q||q.isSecret||!valid(q.id,200)||ids.has(q.id)||!valid(q.question,3000))return
    ids.add(q.id)
    const choices=q.options??[]
    if(!Array.isArray(choices)||choices.length>12||choices.some(c=>!valid(c?.label,300)))return
    const options=choices.map(c=>({label:clean(c.label,300),description:clean(c.description,600)}))
    items.push({header:clean(q.header,120),question:clean(q.question,3000),options})
  }
  return {ids:[...ids],items}
}

export function interaction({askUser,onSteer,send,finish,clean,pause}){
  let threadId,turnId,closed=false,seq=10,steering
  const requests=new Map()
  const rejectMessage=()=>Error('补充消息未确认，请核对工作记录，任务结束后可继续对话。')
  function steer(text){
    if(closed||!turnId||requests.size||steering)return Promise.reject(rejectMessage())
    return new Promise((resolve,reject)=>{
      const id=++seq
      const timer=setTimeout(()=>settle({id}),15000)
      steering={id,timer,resolve,reject}
      send({id,method:'turn/steer',params:{threadId,expectedTurnId:turnId,input:[{type:'text',text,text_elements:[]}]}})
    })
  }
  function settle(m){
    if(!steering||m.id!==steering.id)return false
    const current=steering
    steering=null
    clearTimeout(current.timer)
    if(!m.error&&m.result?.turnId===turnId)current.resolve()
    else current.reject(rejectMessage())
    return true
  }
  // Several tool calls can arrive in the same turn. Display one at a time;
  // a response can only answer the exact request which opened that form.
  function pump(){
    if(closed)return
    const next=requests.values().next().value
    if(!next){pause(false);return}
    if(next.controller)return
    const {id,dynamic,items,ids}=next
    const controller=next.controller=new AbortController()
    void (async()=>{
      try{
        const values=await askUser(items,controller.signal)
        if(closed||controller.signal.aborted)return
        if(!Array.isArray(values)||values.length!==ids.length||values.some(v=>typeof v!=='string'||!v.trim()))
          throw Error('未收到有效回复')
        const result=dynamic
          ? {success:true,contentItems:[{type:'inputText',text:JSON.stringify({answer:values[0]})}]}
          : {answers:Object.fromEntries(ids.map((key,i)=>[key,{answers:[values[i]]}]))}
        requests.delete(id)
        send({id,result})
        pump()
      }catch{
        if(!closed&&!controller.signal.aborted)finish(Error('无法接收本次问题的回复，已停止。'))
      }
    })()
  }
  return {
    start(thread,turn){
      threadId=thread
      turnId=turn
      onSteer?.(steer)
    },
    receive(m){
      if(closed)return false
      if(!m.method&&m.id!=null)return settle(m)
      const p=m.params
      if(m.method==='serverRequest/resolved'&&p?.threadId===threadId){
        const old=requests.get(p.requestId)
        if(old){
          requests.delete(old.id)
          old.controller?.abort()
          pump()
        }
        return true
      }
      if(!askUser||m.id==null||!threadId||!turnId||p?.threadId!==threadId||p.turnId!==turnId)return false
      const dynamic=m.method==='item/tool/call'&&p.tool===askTool.name
      if(!dynamic&&m.method!=='item/tool/requestUserInput')return false
      const data=itemsFor(p,dynamic,clean)
      if(!data||requests.size>=12||requests.has(m.id))return false
      if(!requests.size)pause(true)
      requests.set(m.id,{id:m.id,dynamic,...data})
      pump()
      return true
    },
    close(){
      closed=true
      if(steering)settle({id:steering.id})
      for(const req of requests.values())req.controller?.abort()
      requests.clear()
      onSteer?.(null)
    }
  }
}
