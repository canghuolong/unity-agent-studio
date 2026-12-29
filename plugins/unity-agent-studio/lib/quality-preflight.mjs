import {lstat,open,opendir,realpath} from 'node:fs/promises'
import {join,relative} from 'node:path'
import {inspectProject,sameEditorPath} from './project.mjs'
import {inspectEditorTests,matchesTest} from './editor-verification.mjs'
import {resolveUnity} from './platform.mjs'
import {digest} from './evidence.mjs'

const issue=(code,kind,path,message,impact,recheck)=>({code,kind,path,message,impact,recheck})
const modes={editmode:'EditMode',playmode:'PlayMode'}
const packageLock='Packages/packages-lock.json',manifest='Packages/manifest.json'
const unknown='unverified'
const missing='missing'

// Only read known configuration files under the connected project. A partial
// scan, unreadable JSON or linked directory can never prove absence.
async function local(root,path,directory=false){
  let file=root,stat
  for(const part of path.split('/')){
    if(!part||part.startsWith('.')||/[\\:\x00-\x1f]/.test(part))throw Error()
    file=join(file,part)
    stat=await lstat(file)
    if(stat.isSymbolicLink())throw Error()
  }
  if(!(directory?stat.isDirectory():stat.isFile())||relative(file,await realpath(file)))throw Error()
  if(directory)return opendir(file)
  const handle=await open(file,'r')
  try{
    const stat=await handle.stat()
    if(!stat.isFile()||stat.nlink!==1||stat.size>1024*1024)throw Error()
    return (await handle.readFile('utf8')).replace(/^\uFEFF/,'')
  }finally{await handle.close()}
}
async function json(root,path){
  const value=JSON.parse(await local(root,path))
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error()
  return value
}
async function packages(root,env,signal){
  const dependencies=async path=>{
    const map=(await json(root,path).catch(()=>null))?.dependencies
    return map&&typeof map==='object'&&!Array.isArray(map)?map:null
  }
  const declared=await dependencies(manifest)
  const resolved=await dependencies(packageLock)
  if(!declared)env.issues.push(issue('manifest_unknown',unknown,manifest,'无法读取有效的 Unity 依赖清单',
    '不能确定项目是否声明了测试依赖。','检查文件是否存在且 dependencies 为对象。'))
  for(const [key,name] of [['framework','com.unity.test-framework'],['pipeline','com.unity.pipeline']]){
    const entry=resolved?.[name]
    const impact=key==='framework'?'无法确认 Unity 能发现和运行测试。':'无法绑定编辑器测试与运行编号。'
    if(resolved&&declared&&!Object.hasOwn(resolved,name)&&!Object.hasOwn(declared,name)){
      env.issues.push(issue(key+'_missing',missing,manifest,'项目未解析 '+name,impact,'在项目中核对依赖，等待 Package Manager 解析后复查。'))
      continue
    }
    try{
      const folders=[]
      if(entry?.source==='embedded')folders.push('Packages/'+name)
      else if(entry?.version){
        const cache='Library/PackageCache'
        for await(const d of await local(root,cache,true)){
          signal.throwIfAborted()
          if(d.name===name||d.name.startsWith(name+'@'))folders.push(cache+'/'+d.name)
        }
      }
      for(const folder of folders){
        signal.throwIfAborted()
        const pkg=await json(root,folder+'/package.json')
        if(pkg.name===name&&typeof pkg.version==='string'&&/^\d+\.\d+\.\d+[-.\w]{0,48}$/.test(pkg.version)&&
          (entry.source==='embedded'||pkg.version===entry.version))env[key]=pkg.version
      }
      if(!env[key])throw Error()
      if(key==='pipeline'&&env[key]==='1.0.0')env.issues.push(issue('pipeline_run_id',unknown,packageLock,
        'Pipeline 1.0.0 的异步测试缺少运行编号',impact,'核实 test run 返回运行编号，且 test status 支持按编号查询。'))
    }catch{
      env.issues.push(issue(key+'_unknown',unknown,packageLock,'未核实 '+name+' 的实际版本',impact,
        '核对包锁定文件与已解析包的 package.json，等待导入完成后复查。'))
    }
  }
}

async function definitions(root,signal){
  const rows=[],refs=[],guids=new Map(),folders=new Set()
  let budget=100000
  async function walk(dir){
    signal.throwIfAborted()
    for await(const d of await local(root,dir,true)){
      signal.throwIfAborted()
      if(--budget<0||rows.length+refs.length>512)throw Error()
      if(d.name.startsWith('.')||d.name.endsWith('~'))continue
      const path=dir+'/'+d.name
      if(d.isSymbolicLink()||path.length>1024)throw Error()
      if(d.isDirectory()){await walk(path);continue}
      if(!/\.asm(def|ref)$/i.test(d.name))continue
      if(folders.has(dir))throw Error()
      folders.add(dir)
      const def=await json(root,path)
      if(/\.asmref$/i.test(path)){refs.push({path,dir,reference:def.reference});continue}
      if(typeof def.name!=='string'||!def.name.trim()||def.name.length>256||/[\x00-\x1f]/.test(def.name)||
        rows.some(r=>r.name===def.name)||def.overrideReferences!=null&&typeof def.overrideReferences!=='boolean')throw Error()
      for(const field of ['references','includePlatforms','excludePlatforms','optionalUnityReferences','precompiledReferences','defineConstraints'])
        if(def[field]!=null&&(!Array.isArray(def[field])||def[field].some(x=>typeof x!=='string')))throw Error()
      const meta=await local(root,path+'.meta').catch(e=>{if(e.code!=='ENOENT')throw e})
      const guid=meta?.match(/^guid:\s*([a-f0-9]{32})\s*$/im)?.[1]
      if(guid){
        if(guids.has(guid.toLowerCase()))throw Error()
        guids.set(guid.toLowerCase(),def.name)
      }
      rows.push({...def,path,dir})
    }
  }
  await walk('Assets')
  const resolve=name=>name.startsWith('GUID:')?guids.get(name.slice(5).toLowerCase()):name
  for(const row of rows)row.links=(row.references||[]).map(resolve)
  for(const ref of refs)ref.name=resolve(ref.reference)
  return {rows,refs}
}

async function assemblies(root,script,tests,env,signal){
  const {rows,refs}=await definitions(root,signal)
  const source=script&&[...rows,...refs].filter(a=>script.startsWith(a.dir+'/'))
    .sort((a,b)=>b.dir.length-a.dir.length)[0]?.name
  for(const mode of new Set(tests.map(t=>t.mode))){
    const candidates=[],problems=[]
    const owners=new Set(env.cases.filter(c=>c.mode===mode&&tests.some(t=>matchesTest(t,c))).map(c=>c.assembly))
    for(const def of rows){
      const {path,name,links,includePlatforms=[],excludePlatforms=[]}=def
      if(owners.size&&!owners.has(name))continue
      const legacy=def.optionalUnityReferences?.includes('TestAssemblies')
      const nunit=legacy||def.overrideReferences&&def.precompiledReferences?.includes('nunit.framework.dll')
      if(!owners.has(name)&&!nunit&&!links.some(x=>/^Unity(Editor|Engine)\.TestRunner$/.test(x))&&!/(?:^|[./])(?:editmode|playmode|tests?)(?:[./]|$)/i.test(path))continue
      if(excludePlatforms.includes('Editor')||includePlatforms.length&&!includePlatforms.includes('Editor'))continue
      const editorOnly=includePlatforms.length===1&&includePlatforms[0]==='Editor'
      if(editorOnly!==(mode==='editmode'))continue
      const gaps=[]
      if(!nunit)gaps.push(issue('nunit_missing',missing,path,name+' 缺少 NUnit 引用','无法确认测试断言能编译。',
        '核对 TestAssemblies 或 nunit.framework.dll 引用。'))
      if(script&&!(source&&(name===source||links.includes(source)))){
        const unclear=!source||links.includes(undefined)
        gaps.push(issue(unclear?'code_reference_unknown':'code_reference_missing',unclear?unknown:missing,path,
          unclear?'未核实被测代码所属程序集或 GUID':name+' 缺少对 '+source+' 的引用','测试可能无法调用 '+script+'。',
          '核对被测脚本最近的 .asmdef、.asmref 与测试程序集的 references。'))
      }
      if(def.defineConstraints?.some(x=>x!=='UNITY_INCLUDE_TESTS')&&!env.cases.some(c=>c.assembly===name&&c.mode===mode))
        gaps.push(issue('defines_unknown',unknown,path,'未确认编译条件','该程序集可能未加载。','核对 defineConstraints 和当前平台。'))
      if(gaps.length)problems.push(...gaps)
      else candidates.push({path,name,mode})
    }
    env.assemblies.push(...candidates)
    if(!candidates.length||owners.size&&problems.length){
      if(!problems.length&&owners.size)problems.push(issue('assembly_scope_unknown',unknown,'Assets/',
        '未核实清单中 '+modes[mode]+' 用例的程序集定义','无法确认适用的测试目录。','核对 .asmdef 的名称、平台和测试包来源。'))
      if(!problems.length)problems.push(issue('assembly_missing',missing,'Assets/','未找到适用的 '+modes[mode]+' 测试程序集',
        '缺少可复用的测试目录。','核对测试目录中的 .asmdef、平台和测试引用。'))
      env.issues.push(...problems.map(x=>({...x,mode})))
    }
  }
}

export function projectBaseline({path,version,forceText,git}){
  return digest(JSON.stringify([path,version,forceText,git?.repo,git?.branch,git?.head,git?.writable,git?.dirty,git?.files]))
}

export async function preflightQuality({path,tests,script,checkBothModes=false,signal=AbortSignal.timeout(27000)},services={}){
  const env={issues:[],assemblies:[],cases:[],discovered:false,branch:'',version:'',framework:'',pipeline:''}
  const project=await (services.inspect||inspectProject)(path,{offline:true}).catch(()=>null)
  if(!project?.path||!sameEditorPath(project.path,path)||!/^6000\.\d+\.\d+[a-z0-9.-]*$/i.test(project.version)){
    env.issues.push(issue('project_unknown',unknown,'ProjectSettings/ProjectVersion.txt','未核实当前 Unity 6 项目或版本',
      '不能将测试和交付关联。','重新连接相同路径的 Unity 6 工程。'))
    return env
  }
  env.version=project.version
  env.baseline=projectBaseline(project)
  env.head=project.git?.head||''
  env.branch=project.git?.branch||''
  if(!project.git?.writable||!project.forceText)env.issues.push({...issue('write_guard','policy','Git / ProjectSettings/EditorSettings.asset',
    project.git?.reason||'未核实 Git 或 Force Text','保留现有交付，暂缓修改文件。','核对工作区、分支和 Force Text 后再诊断。'),writeOnly:true})
  await packages(path,env,signal)
  const active={code:'tests_running',kind:'busy',message:'工作台已有验证在运行',recheck:'等待本次验证结束。'}
  let stop
  if(services.busy?.())stop=active
  else if(!services.editor&&!resolveUnity())stop={code:'cli_missing',kind:missing,message:'未找到 Unity CLI',recheck:'核对 Unity CLI 安装位置或 UNITY_CLI_HOME。'}
  else if(!env.issues.some(x=>x.kind===missing)){
    const listModes=checkBothModes?Object.keys(modes):tests.map(t=>t.mode)
    const result=await inspectEditorTests({path,version:project.version,modes:listModes,signal,pending:services.pending},services.editor)
    stop=result.issue
    env.discovered=!!result.cases
    env.pid=result.pid
    env.cases=result.cases||[]
  }
  try{await assemblies(path,script,tests,env,signal)}
  catch{env.issues.push(issue('assembly_unknown',unknown,'Assets/','程序集扫描不完整','不能推断缺少测试程序集。',
    '检查 .asmdef、.asmref、链接和扫描范围后重试。'))}
  if(services.busy?.()){
    stop=active
    env.discovered=false
    env.cases=[]
  }
  if(stop)env.issues.push({path:'Unity Editor',impact:'暂不能确认当前测试范围。',...stop})
  return env
}
