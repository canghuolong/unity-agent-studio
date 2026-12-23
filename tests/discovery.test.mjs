import test from 'node:test'
import assert from 'node:assert/strict'
import {recommend} from '../app-src/producer.mjs'
import {gameWorkflows} from '../plugins/unity-agent-studio/lib/game-workflows.mjs'
import {buildIndex,searchIndex,recommendSkills} from '../app-src/discovery.mjs'

const roles={code:['程序',null,'C# 架构与功能实现'],design:['策划',null,'玩法设计'],
  art:['美术',null,'视觉规范'],audio:['音效',null,'试听与导出'],localQA:['专项测试',null,'项目自定义']}
const action={id:'act',name:'action-feel',label:'Action Feel',description:'Polish controls'}
const project={...action,id:'proj',source:'project',relativePath:'.agents/skills/melee/SKILL.md'}
const feedback={id:'fx',name:'game-feel-and-juice'}
const sound={id:'sfx',name:'audio-feel'}
const skills=[action,project,feedback,sound,{id:'other',name:'spreadsheet',description:'数据导出'}]
const assignments={code:['act'],art:['fx'],audio:['sfx'],localQA:['other']}
const prompts=[{id:'p',title:'轻击',category:'战斗',body:'核对前摇与手柄震动。'}]
const custom={id:'custom',name:'手柄回归',tasks:[{role:'localQA',task:'检查外设',criterion:'无重复输入'}]}
const index=buildIndex({roles,skills,assignments,prompts,workflows:[...gameWorkflows,custom]})
const find=query=>searchIndex(index,query)

test('search spans active roles, specialties, template steps, skill sources and prompt bodies',()=>{
  assert.equal(find('程序')[0],index.find(item=>item.kind==='role'&&item.id==='code'))
  assert.equal(find('Ｃ＃ 架构')[0].title,'程序')
  assert.equal(find('战斗策划')[0].kind,'specialty')
  assert.equal(find('战斗策划')[0].role,'design')
  assert.equal(index.filter(item=>item.kind==='specialty').length,25)
  assert.equal(find('拾取反馈制作与联调')[0].kind,'workflow')
  assert.deepEqual(find('专项测试 重复输入').map(item=>item.id),['custom'])
  assert.deepEqual(find('战斗 手柄震动').map(item=>item.id),['p'])
  assert.deepEqual(find('本机技能 命中停顿 程序').map(item=>item.id),['act'])
  assert.deepEqual(find('项目技能 melee\\SKILL.md').map(item=>item.id),['proj'])
  assert.equal(find('游戏手感').some(item=>item.id==='fx'),true)
  assert.deepEqual(find('ＡＣＴＩＯＮ  feel').map(item=>item.source),['local','project'])
})

test('exact titles precede body matches, empty searches keep stable order, switching data drops stale hits',()=>{
  const items=buildIndex({prompts:[...prompts,{id:'new',title:'手柄震动',body:'按键反馈',category:'输入'}]})
  assert.deepEqual(searchIndex(items,'手柄震动').map(i=>i.id),['new','p'])
  assert.deepEqual(searchIndex(items,'   '),items)
  assert.equal(searchIndex(items,'轻击')[0],items.find(i=>i.id==='p'))
  assert.deepEqual(searchIndex(items,'命中停顿 本机技能'),[])
  assert.deepEqual(searchIndex(items,'['),[])
  assert.deepEqual(searchIndex(items,'专项测试'),[])
})

const suggest=(goal,list=skills,configured=assignments)=>recommendSkills({goal,plan:recommend({goal},true),skills:list,assignments:configured})
test('recommendations explain relevant installed skills, prioritize current assignments and honor the planned role',()=>{
  const combat=suggest('优化近战打击感')
  assert.ok(combat.some(s=>s.skill===feedback))
  assert.ok(combat.some(s=>s.skill===action&&s.roles.includes('code')&&s.reason.includes('打击感')))
  assert.ok(!combat.some(s=>s.skill===project||s.skill.id==='other'))
  const single=suggest('只调命中停顿到 80ms',skills,{})
  assert.deepEqual(single.map(s=>s.skill),[project])
  assert.deepEqual(single[0].roles,['code'])
  assert.deepEqual(suggest('只制作拾取音效').map(s=>s.skill),[sound])
  assert.deepEqual(suggest('项目排期'),[])
  assert.deepEqual(suggest('命中停顿',[]),[])
  assert.deepEqual(suggest(''),[])
})

test('recommendations skip excluded skills and do not invent capabilities or modify profiles',()=>{
  const before=structuredClone({skills,assignments})
  const result=suggest('优化近战打击感，不要制作音效，不用 action-feel')
  assert.deepEqual(result.map(s=>s.skill),[feedback])
  assert.ok(!result[0].roles.includes('audio'))
  assert.deepEqual(suggest('不要做打击感，也不用音效'),[])
  assert.deepEqual({skills,assignments},before)
})

test('limit mixed goals to four suggestions and allow an explicit project skill by name',()=>{
  const extra=['combo-design','combat-design','hitstun-recover','knockback-launch'].map(name=>({id:name,name}))
  const many=suggest('打击感、连招、受击硬直、击退与战斗设计',[...skills,...extra])
  assert.equal(many.length,4)
  const named={id:'check',name:'hud-check',label:'状态栏巡检',source:'project'}
  const result=suggest('使用 hud-check 进行检查',[named],{localQA:['check']})
  assert.equal(result[0].skill,named)
  assert.deepEqual(result[0].roles,['localQA'])
})

test('prefer direct goal matches and use the recognized scene for synonymous requests',()=>{
  const result=suggest('优化近战攻击反馈')
  assert.ok(result.some(s=>s.skill===action&&s.reason.includes('打击感')))
  assert.deepEqual(suggest('particle 效果',[{id:'a',name:'art'}],{art:['a']}),[])
  assert.deepEqual(suggest('优化近战打击感，action-feel 不用').map(s=>s.skill),[feedback])
  assert.deepEqual(suggest('优化近战打击感，音效和特效都不做').map(s=>s.skill),[action])
})

test('producer and skill suggestions share exclusions across conjunctions',()=>{
  const list=[action,{id:'motion',name:'animations'}]
  for(const goal of ['优化打击感并且别调整技能和 UI 动效','优化打击感，不考虑 UI 动效']){
    assert.deepEqual(suggest(goal,list).map(s=>s.skill),[action],goal)
  }
  const goal='制作拾取音效，暂时不做 UI 动效'
  assert.equal(recommend({goal},true).route,'audio')
  assert.deepEqual(suggest(goal).map(s=>s.skill),[sound])
})

test('a design-only knockback and recovery request can use combat design without requesting a programmer',()=>{
  const result=suggest('调节击退和硬直',[{id:'c',name:'combat-design'},{id:'k',name:'knockback-launch'}],{})
  assert.deepEqual(result.map(s=>[s.skill.id,s.roles]),[['c',['design']]])
})
