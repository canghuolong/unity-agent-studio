import { accelerated } from './speeds.mjs'

// Only server names discovered locally can match this list. The UI cannot supply
// command lines, endpoints, skill paths or its own tool names.
const grants = new Map([
  ['opengame', {
    label:'OpenGame',
    description:'查询模板和技能目录。服务可能访问外部资源，不要发送项目机密。',
    tools:['openmotion_list_templates','openmotion_get_template','openmotion_list_skills','openmotion_get_skill']
  }]
])

export function policies(catalog) {
  return {...catalog,mcp:catalog.mcp.filter(m=>m.name!=='unityMCP').map(({name})=>({
    name,...(grants.get(name)||{label:name,description:'此服务没有已核准的只读工具，暂不可用。',tools:[]})
  }))}
}
export function publicCatalog(catalog) {
  // Never disclose local executable locations or the private skill resolution path.
  return {...catalog,skills:catalog.skills.map(({id,name,label,description,source,relativePath,mode})=>({
    id,name,label,description,...(source==='project'&&{source,relativePath,mode})
  }))}
}
export const emptyCatalog=()=>({models:[],skills:[],mcp:[],warnings:[]})
export const needsCatalog=profile=>!!(profile?.model||accelerated(profile?.serviceTier)||profile?.skills?.length||profile?.mcp?.length)
export function snapshot(profile,writable,projectAttached,fullAccess=false) {
  return {
    revision:profile.revision,pipeline:profile.pipeline,
    model:profile.model,effort:profile.effort,serviceTier:profile.serviceTier,
    ...(profile.fastMultiplier && {fastMultiplier:profile.fastMultiplier}),
    skills:profile.skills.map(s=>s.name),mcp:profile.mcp.map(m=>m.name),
    access:fullAccess?'full':!projectAttached?'isolated':writable?'write':'read'
  }
}
