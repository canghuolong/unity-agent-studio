// Keep labels readable in historical handoffs and portable knowledge files.
// A label alone is never sufficient to look up or run a project role.
const label=/^[\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9_-]{0,15}$/u
export const validRoleName=value=>typeof value==='string'&&label.test(value)
export function customName(id){
  if(typeof id!=='string'||!/^custom_[a-f0-9]{16}_/.test(id))return ''
  const name=id.slice(24)
  return validRoleName(name)?name:''
}
