import manifest from '../plugins/unity-agent-studio/plugin.json'
export const version=manifest.version
const inBrowser=location.hostname==='127.0.0.1' && location.protocol==='http:'
const http=async (url,body,token)=>{
  const json=JSON.stringify(body)
  // Large checklists can exceed the browser's keepalive byte limit.
  const keepalive=body.action==='desk.visit'||body.action==='draft.save'&&new TextEncoder().encode(json).length<60000
  const r=await fetch(url,{method:'POST',keepalive,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:json})
  const data=await r.json()
  if(!r.ok)throw Error(data.error||'本机服务未响应')
  return data
}
async function browser(){
  const info=await (await fetch('/alive',{cache:'no-store'})).json()
  if(info.version!==version)throw Error('工作台后台版本与页面不一致，请从新版插件重新打开。')
  const ticket=location.hash.slice(1),key='unity-agent-studio'
  let token=sessionStorage.getItem(key)
  if(ticket){
    history.replaceState(null,'',location.pathname)
    token=(await http('/session',{ticket})).token
    sessionStorage.setItem(key,token)
  }
  if(!token)throw Error('请从插件或对应系统的「打开工作台」脚本启动，获取新的本机链接。')
  return (action,payload)=>http('/api',{action,payload},token)
}
async function embedded(){
  if(parent===window)throw Error('请通过工作台启动脚本或 Codex 插件打开。')
  let id=0,origin='*'
  const sent=new Map()
  const post=body=>parent.postMessage({jsonrpc:'2.0',...body},origin)
  const request=(method,params)=>new Promise((resolve,reject)=>{
    const key=++id
    const timer=setTimeout(()=>{sent.delete(key);reject(Error('面板无响应，请在本地聊天中要求用浏览器打开 Unity Agent 工作台。'))},method==='ui/initialize'?6500:35000)
    sent.set(key,m=>{clearTimeout(timer);if(m.error)reject(Error(m.error.message));else resolve(m.result)})
    post({id:key,method,params})
  })
  window.addEventListener('message',e=>{
    if(e.source!==parent||!e.data||e.data.jsonrpc!=='2.0'||(origin!=='*'&&origin!==e.origin))return
    const m=e.data
    if(m.method==='ui/resource-teardown'){post({id:m.id,result:{}});return}
    if(m.method||!sent.has(m.id))return
    if(e.origin!=='null'&&e.origin)origin=e.origin
    sent.get(m.id)(m);sent.delete(m.id)
  })
  await request('ui/initialize',{appInfo:{name:'unity-agent-studio',version:version},appCapabilities:{availableDisplayModes:['inline','fullscreen']},protocolVersion:'2026-01-26'})
  post({method:'ui/notifications/initialized'})
  return async (action,payload)=>{
    const r=await request('tools/call',{name:'studio_action',arguments:{action,payload}})
    if(r.isError||!r.structuredContent)throw Error(r.content?.[0]?.text||'客户端未返回面板数据')
    return r.structuredContent
  }
}
let ready
export async function rpc(action,payload={}){
  ready??=(inBrowser?browser:embedded)()
  const send=await ready
  return send(action,payload)
}
