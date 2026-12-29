// Keep labels readable in historical handoffs and portable knowledge files.
// A label alone is never sufficient to look up or run a project role.
const label=/^[\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9_-]{0,15}$/u
export const validRoleName=value=>typeof value==='string'&&label.test(value)
export function customName(id){
  if(typeof id!=='string'||!/^custom_[a-f0-9]{16}_/.test(id))return ''
  const name=id.slice(24)
  return validRoleName(name)?name:''
}

// Older projects can already own this name. Keep their role ID and stored
// name intact, and distinguish the custom role only at display time.
export function customLabel(id){
  const name=customName(id)
  return name==='架构师'?'架构师（项目自定义）':name
}

// Fixed read-only collaboration only loads the roles that its stages run.
export function fixedTeamRoles(includeAudio=false){
  return ['lead','design','code','art',...(includeAudio?['audio']:[]),'test','review']
}
