// All callbacks passed to transaction are synchronous. In particular, opening
// Unity and waiting for a test must never hold a SQLite write lock.
export function correctionStore(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS correction_plans(
      planId TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT NOT NULL, revision TEXT NOT NULL,
      basis TEXT NOT NULL, scope TEXT NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS correction_runs(
      runId TEXT PRIMARY KEY, planId TEXT NOT NULL UNIQUE, project TEXT NOT NULL, task TEXT NOT NULL,
      active INTEGER NOT NULL, phase TEXT NOT NULL, body TEXT NOT NULL, updatedAt INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS active_correction ON correction_runs(project) WHERE active=1;
    CREATE INDEX IF NOT EXISTS corrections_for_task ON correction_runs(project,task);
    CREATE TABLE IF NOT EXISTS correction_events(
      runId TEXT NOT NULL, seq INTEGER NOT NULL, project TEXT NOT NULL, task TEXT NOT NULL,
      phase TEXT NOT NULL, state TEXT NOT NULL, editorRunId TEXT, proofRef TEXT, at INTEGER NOT NULL,
      PRIMARY KEY(runId,seq));
    CREATE INDEX IF NOT EXISTS correction_events_for_task ON correction_events(project,task);`)
  const addPlan=db.prepare('INSERT INTO correction_plans VALUES(?,?,?,?,?,?,?)')
  const addRun=db.prepare('INSERT INTO correction_runs VALUES(?,?,?,?,1,?,?,?)')
  const update=db.prepare('UPDATE correction_runs SET active=?,phase=?,body=?,updatedAt=? WHERE runId=? AND active=1')
  const event=db.prepare('INSERT INTO correction_events VALUES(?,?,?,?,?,?,?,?,?)')
  const byPlan=db.prepare(`SELECT r.body FROM correction_runs r JOIN correction_plans p ON r.planId=p.planId
    WHERE r.project=? AND r.task=? AND r.planId=? AND p.revision=?`)
  const owned="project=? AND (task=? OR json_extract(body,'$.newTaskId')=?)"
  const byId=db.prepare('SELECT body FROM correction_runs WHERE '+owned+' AND runId=?')
  const latest=db.prepare('SELECT body FROM correction_runs WHERE '+owned+' ORDER BY rowid DESC LIMIT 1')
  const pending=db.prepare('SELECT body FROM correction_runs WHERE active=1')
  const occupied=db.prepare('SELECT 1 FROM correction_runs WHERE project=? AND active=1')
  const preference=db.prepare("SELECT value FROM prefs WHERE key='corrections:' || ?")
  const writePreference=db.prepare("INSERT OR REPLACE INTO prefs VALUES ('corrections:' || ?,?)")
  function settings(path){
    const row=preference.get(path)
    return row?JSON.parse(row.value):{revision:0,retest:true,repair:true}
  }
  function configure({path,feature,enabled,revision}){
    return transaction(()=>{
      const current=settings(path)
      if(revision!==current.revision)throw Error('纠错设置已变更，请刷新后重试')
      if(current[feature]===enabled)return current
      const next={...current,[feature]:enabled,revision:revision+1}
      writePreference.run(path,JSON.stringify(next))
      return next
    })
  }
  const unpack=row=>row&&JSON.parse(row.body)
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{
      const value=fn()
      db.exec('COMMIT')
      return value
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function save(r,state,proof,first=false){
    r.updatedAt=Date.now()
    r.seq++
    if(first)addRun.run(r.runId,r.planId,r.path,r.id,r.phase,JSON.stringify(r),r.updatedAt)
    else if(!update.run(+r.active,r.phase,JSON.stringify(r),r.updatedAt,r.runId).changes)throw Error('本轮已结束，请重新诊断')
    event.run(r.runId,r.seq,r.path,r.id,r.phase,state,proof?.editorRunId||r.editorRunId||null,proof?.proofRef||null,r.updatedAt)
  }
  function create(r,basis){
    addPlan.run(r.planId,r.path,r.id,r.revision,JSON.stringify(basis),JSON.stringify(r.tests),r.createdAt)
    save(r,'approved',null,true)
  }
  // The local daemon is single-owner. A new owner may present an interrupted
  // run, but never inherits its permission to run another test.
  transaction(()=>{
    for(const {body} of pending.all()){
      const r=JSON.parse(body)
      r.stoppedAt=r.phase
      r.phase='interrupted'
      r.active=false
      r.reason={code:'restart',message:'工作台服务中断。请核实编辑器状态和文件差异，重新诊断后再继续。'}
      save(r,'interrupted')
    }
  })
  return {transaction,save,create,settings,configure,
    occupied:path=>!!occupied.get(path),
    latest:({path,id})=>unpack(latest.get(path,id,id)),
    byId:({path,id,runId})=>unpack(byId.get(path,id,id,runId)),
    byPlan:({path,id,planId,revision})=>unpack(byPlan.get(path,id,planId,revision))}
}
