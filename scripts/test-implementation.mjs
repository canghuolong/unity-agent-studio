import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {verifyEditor} from '../plugins/unity-agent-studio/lib/editor-verification.mjs'
import {browserStudio,workspace,test,assert} from './studio-browser.mjs'

const prompt='当前项目需要重新整理下，2048 玩法可以删除，一点不留。保留茶肆与共享功能。'
const puzzle='Assets/Game/Modules/Puzzle2048',entry='Assets/Game/Menu.cs',shared='Assets/Game/Shared.cs'
const criterion='删除 2048 模块及入口，保留茶肆与共享功能'
const goal={kind:'implementation',original:prompt,criteria:[criterion],targets:[
  {role:'code',action:'delete',path:puzzle},
  {role:'code',action:'modify',path:entry,absent:'Puzzle2048'},
  {role:'code',action:'preserve',path:shared}
],tests:[{mode:'playmode',filter:'Tea.Menu'}]}

// Exercise the actual editor job, test parser and acceptance service. Only
// the external CLI responses and the roles are simulated.
async function setup(t,implement){
  const runs=[]
  const w=workspace(t,{
    verifyEditor:request=>verifyEditor(request,{
      identify:async()=>({pid:91,version:'6000.3.24f1'}),wait:async()=>{},
      call:async({path},group,verb,args)=>{
        assert.equal(path,w.a)
        if(group==='editor'&&verb==='status')return {projectPath:path,unityVersion:'6000.3.24f1',
          role:'main',status:'ready',playMode:'stopped',sceneDirty:false,compiling:false,domainReloadInProgress:false}
        const id='teacheck01'
        if(group==='test'&&verb==='run'){
          runs.push(args)
          return {operation:{id}}
        }
        if(group==='test'&&verb==='status'){
          if(!args.length)return {status:'no_tests'}
          assert.deepEqual(args,['--id',id])
          return {id,status:'completed',summary:{total:1,selected:1,passed:1,failed:0,skipped:0,inconclusive:0},
            results:[{fullName:'Tea.Menu',status:'Passed'}]}
        }
        assert.fail(group+' '+verb)
      }
    }),
    run:async r=>{
      if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'逐文件列出删除方案',
        tasks:[{role:'code',task:'仅提出建议，不写入文件，不操作编辑器或修改项目设置',criterion:'方案覆盖全部文件',dependsOn:[]}]})}
      if(r.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'建议通过',
        reviews:[{role:'code',decision:'pass',evidence:'程序已报告完成'}]})}
      assert.equal(r.cwd,w.a)
      if(r.prompt.endsWith('只分析茶肆范围，不修改文件')){
        assert.ok(!r.writable&&!r.fullAccess)
        return {result:'范围确认完成'}
      }
      assert.ok(r.writable&&r.fullAccess)
      if(implement){
        for(const file of ['Board.cs','Board.cs.meta'])unlinkSync(join(w.a,puzzle,file))
        rmdirSync(join(w.a,puzzle))
        unlinkSync(join(w.a,puzzle+'.meta'))
        writeFileSync(join(w.a,entry),'Register(Tea);')
      }
      return {result:'已完成'}
    }
  })
  execFileSync('git',['init','-q','-b','feat/example'],{cwd:dirname(w.a),windowsHide:true})
  mkdirSync(join(w.a,puzzle),{recursive:true})
  for(const [file,text] of [[puzzle+'/Board.cs','class Board {}'],[entry,'Register(Tea); Register(Puzzle2048);'],[shared,'class Shared {}']]){
    writeFileSync(join(w.a,file),text)
    writeFileSync(join(w.a,file+'.meta'),'fileFormatVersion: 2')
  }
  writeFileSync(join(w.a,puzzle+'.meta'),'folderAsset: yes')
  await w.open(w.a)
  const config={path:w.a,scope:'project'},profile=(await w.send('agents',config)).profiles.code
  await w.send('agent.save',{...config,role:'code',revision:profile.revision,config:{...profile,access:'full'}})
  return {...w,runs}
}

async function markAllPass(page){
  const rows=page.locator('.wf-criterion')
  await rows.first().waitFor()
  for(const row of await rows.all()){
    await row.locator('select').selectOption('pass')
    await row.locator('textarea').fill('已核对入口与共享功能')
  }
}

test('implementation blocks a report-only dispatch, requires a matching PlayMode run, then accepts the corrected work',async t=>{
  const w=await setup(t,true)
  const task=await w.run({role:'lead',plan:true,prompt,goal,criteria:[criterion]})
  await browserStudio(t,w,async({page,button,shot})=>{
    await page.locator('.desk-open').filter({hasText:'2048'}).first().click()
    const approve=button('一键派发')
    await approve.waitFor()
    assert.ok(await approve.isDisabled(),'full 权限的纯建议任务不应派发')
    assert.match(await page.locator('.dp-panel [role="alert"]').first().innerText(),/程序.*(实施|写入|方案)/)
    assert.equal(w.calls.length,1)
    await shot('implementation-blocked')
    if(await button('编辑清单').isVisible())await button('编辑清单').click()
    assert.equal(await page.getByLabel('程序本次权限').inputValue(),'full')
    await page.getByLabel('程序职责').selectOption('implementation')
    await page.getByLabel('程序任务内容').fill('实际删除 2048 玩法及配套 .meta，清理入口，保留茶肆和共享文件')
    await page.getByLabel('程序验收标准').fill(criterion)
    await approve.click()
    await button('任务验收').click()
    await markAllPass(page)
    assert.equal(existsSync(join(w.a,puzzle)),false)
    assert.equal(readFileSync(join(w.a,entry),'utf8'),'Register(Tea);')
    assert.equal(readFileSync(join(w.a,shared),'utf8'),'class Shared {}')
    const review=page.getByRole('region',{name:'开发验收'})
    assert.match(await review.innerText(),/已变更.*待验证/)
    assert.ok(await button('确认验收').isDisabled(),'主控建议和人工全选通过仍缺少实测')
    assert.equal(w.runs.length,0)
    await shot('implementation-awaiting-tests',review)
    await page.locator('.ev-panel summary').click()
    await button('填入 PlayMode · Tea.Menu').click()
    assert.equal(await page.getByLabel('验证方式').inputValue(),'playmode')
    assert.equal(await page.getByLabel('测试名筛选').inputValue(),'Tea.Menu')
    assert.equal(w.runs.length,0)
    await button('运行 PlayMode 测试').click()
    await page.locator('.wf-file').getByText(/NUnit 通过 1/).waitFor()
    assert.deepEqual(w.runs,[['--mode','playmode','--async-tests','true','--filter','Tea.Menu']])
    await markAllPass(page)
    await button('确认验收').click()
    await page.locator('.wf-state.accepted').waitFor()
    assert.doesNotMatch(await page.locator('.wf-review').innerText(),/仍需 Unity 实测/)
    await page.locator('.wf-review').evaluate(el=>el.scrollIntoView({block:'start'}))
    await shot('implementation-accepted')
    await page.setViewportSize({width:390,height:844})
    await shot('implementation-narrow',review)
    assert.ok(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    await page.setViewportSize({width:1460,height:960})
    const [download]=await Promise.all([page.waitForEvent('download'),button('导出报告').click()])
    const markdown=readFileSync(await download.path(),'utf8')
    for(const term of [prompt,'验收通过','teacheck01','Tea.Menu','Board.cs.meta'])assert.ok(markdown.includes(term),term)
    if(process.env.STUDIO_TEST_SHOTS)await download.saveAs(join(process.env.STUDIO_TEST_SHOTS,'implementation-simulated.md'))
    assert.equal((await w.send('acceptance.get',{path:w.a,id:task.id})).verdict,'accepted')
    await button('任务',page.locator('nav')).click()
    const row=page.locator('.card.list button').filter({hasText:prompt})
    await row.filter({hasText:/验收通过/}).waitFor()
    writeFileSync(join(w.a,entry),'Register(Tea); Register(Puzzle2048);')
    await page.getByTitle('刷新任务记录').click()
    await row.filter({hasText:/需复验/}).waitFor()
    await shot('implementation-stale')
  })
})

test('implementation with an empty disk diff cannot be accepted even after manual pass on every item',async t=>{
  const w=await setup(t,false)
  const task=await w.run({role:'code',writable:true,fullAccess:true,branch:'feat/example',
    revisions:{code:(await w.send('state')).agents.code.revision},prompt,goal,criteria:[criterion]})
  await browserStudio(t,w,async({page,button,shot})=>{
    await page.locator('.desk-open').filter({hasText:'2048'}).first().click()
    await markAllPass(page)
    assert.ok(await button('确认验收').isDisabled(),'自称完成但目标文件零变更不应允许确认')
    assert.match(await page.locator('.wf-review').innerText(),/未实施.*目标文件变更 0 个/)
    assert.ok(existsSync(join(w.a,puzzle,'Board.cs')))
    assert.notEqual((await w.send('acceptance.get',{path:w.a,id:task.id})).verdict,'accepted')
    await shot('implementation-unchanged',page.getByRole('region',{name:'开发验收'}))
    await button('任务',page.locator('nav')).click()
    await page.locator('.card.list button').filter({hasText:prompt}).filter({hasText:/未实施/}).waitFor()
  })
})

test('single-role composer keeps implementation scope, preservation and required tests through execution',async t=>{
  const w=await setup(t,true)
  await browserStudio(t,w,async({page,button,shot})=>{
    await button('程序 Agent',page.locator('aside')).click()
    await page.locator('.composer textarea').fill('只出删除方案，不修改文件')
    await button('恢复完全权限').waitFor()
    assert.ok(await button('发送').isEnabled(),'明确仅需方案时按只读交付')
    await page.locator('.composer textarea').fill(prompt)
    assert.ok(await button('发送').isDisabled(),'未明确目标和必测项时，不能发送实施任务')
    await button('交付要求').click()
    const sheet=page.getByRole('dialog')
    assert.equal(await sheet.getByLabel('交付类型').inputValue(),'implementation')
    await sheet.getByLabel('整体验收标准').fill(criterion)
    for(const [i,target] of goal.targets.entries()){
      await button('添加目标',sheet).click()
      await sheet.getByLabel('变更方式 '+(i+1)).selectOption(target.action)
      await sheet.getByLabel('目标路径 '+(i+1)).fill(target.path)
      if(target.absent)await sheet.getByLabel('清除文本 '+(i+1)).fill(target.absent)
    }
    await button('添加必测项',sheet).click()
    await sheet.getByLabel('测试模式 1').selectOption('playmode')
    await sheet.getByLabel('筛选范围 1').fill('Tea.Menu')
    await shot('implementation-composer',sheet)
    await button('应用交付要求',sheet).click()
    await button('发送').click()
    await button('任务验收').click()
    const record=page.getByRole('region',{name:'开发验收'})
    await record.waitFor()
    assert.match(await record.innerText(),/已变更.*待验证/)
    const [task]=(await w.send('state')).tasks
    const detail=await w.send('detail',{id:task.id})
    assert.deepEqual(detail.goal.targets,goal.targets)
    assert.deepEqual(detail.goal.tests,goal.tests)
    assert.deepEqual(detail.goal.criteria,goal.criteria)
    assert.equal(detail.goal.original,prompt)
    assert.equal(existsSync(join(w.a,puzzle)),false)
    assert.equal(w.runs.length,0)
    await button('文件变更').click()
    const output=page.locator('.output')
    assert.match(await output.innerText(),/本轮实际变化/)
    await output.getByText(/本轮实际变化/).filter({visible:true}).first().click()
    assert.match(await output.innerText(),/Board\.cs\.meta/)
    await shot('implementation-files',output)
    await button('执行结果').click()
    assert.match(await output.innerText(),/运行结束时的记录/)
    await page.locator('.composer textarea').fill('只分析茶肆范围，不修改文件')
    await button('发送').click()
    await output.getByText('范围确认完成',{exact:true}).waitFor()
    await page.locator('.composer textarea').fill('继续实施')
    await button('恢复完全权限').waitFor()
    assert.ok(await button('发送').isDisabled(),'继续实施不能复用旧的完全权限')
    await button('交付要求').click()
    const scope=await sheet.innerText()
    assert.match(scope,/继续实施会保留原始要求/)
    assert.ok(scope.includes(prompt)&&scope.includes('Tea.Menu'))
    await shot('implementation-resume',sheet)
  })
})
