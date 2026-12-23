import {randomBytes} from 'node:crypto'
import {validRoleName,customName} from './role-id.mjs'
import {createProfiles} from './profiles.mjs'

export function customAgents(db,builtins){
  db.exec(`CREATE TABLE IF NOT EXISTS project_agents(
    project TEXT NOT NULL, role TEXT NOT NULL, base TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project,role)
  )`)
  const entries=db.prepare(`SELECT a.role,a.base,a.archived,coalesce(p.revision,0) revision
    FROM project_agents a LEFT JOIN project_role_profiles p USING(project,role)
    WHERE a.project=? ORDER BY a.rowid`)
  const list=path=>path?entries.all(path).map(row=>({...row,name:customName(row.role),archived:!!row.archived})):[]
  function profiles(path){
    const roles={...builtins}
    for(const {role,base,name,archived} of list(path)){
      if(!archived)roles[role]=name+'。'+builtins[base].split('。').slice(1).join('。')
    }
    return createProfiles(db,roles,path)
  }
  function change(action,p,busy){
    if(!p.path)throw Error('请先连接项目，再管理自定义 Agent')
    const rows=list(p.path)
    let role=p.role
    db.exec('SAVEPOINT custom_agent')
    try{
      if(action==='agent.create'){
        if(Object.keys(p).some(k=>!['path','name','base'].includes(k))||
          !validRoleName(p.name)||!['design','code','test','art','review'].includes(p.base))
          throw Error('名称限 1 至 16 个中英文、数字、下划线或短横线，以文字或数字开头。请选择基础职责')
        if([...Object.values(builtins).map(v=>v.split('。')[0]),...rows.map(r=>r.name)]
          .some(name=>name.toLowerCase()===p.name.toLowerCase()))throw Error('此名称已存在，请换一个名称或恢复已归档的 Agent')
        if(rows.length>=64)throw Error('本项目已创建 64 个自定义 Agent，请恢复已有角色')
        role='custom_'+randomBytes(8).toString('hex')+'_'+p.name
        db.prepare('INSERT INTO project_agents(project,role,base) VALUES (?,?,?)').run(p.path,role,p.base)
      }else{
        const found=rows.find(r=>r.role===role)
        if(!found||typeof p.archived!=='boolean'||found.archived===p.archived||found.revision!==p.revision)
          throw Error('项目 Agent 不存在或配置已变化，请刷新列表')
        if(busy(role))throw Error('该 Agent 正在执行任务或等待派发，请先完成任务或从清单移除')
        const {changes}=db.prepare('UPDATE project_role_profiles SET revision=revision+1 WHERE project=? AND role=? AND revision=?')
          .run(p.path,role,p.revision)
        if(!changes)throw Error('配置已变化，请刷新列表')
        db.prepare('UPDATE project_agents SET archived=? WHERE project=? AND role=?').run(+p.archived,p.path,role)
      }
      const scope=profiles(p.path)
      db.exec('RELEASE custom_agent')
      return {scope,role}
    }catch(e){
      db.exec('ROLLBACK TO custom_agent; RELEASE custom_agent')
      throw e
    }
  }
  return {list,profiles,change}
}
