import {build} from 'esbuild'
import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
const here=dirname(fileURLToPath(import.meta.url))
const nodeModules=process.env.STUDIO_BUILD_MODULES || join(here,'node_modules')
const {outputFiles}=await build({entryPoints:[join(here,'app.jsx')],nodePaths:[nodeModules],bundle:true,write:false,minify:true,legalComments:'none',target:'es2022',define:{'process.env.NODE_ENV':'"production"'}})
const css=(await Promise.all(['style.css','agents.css','knowledge.css','projects.css','workflow.css','conversation.css','dispatch.css','review-media.css','rework.css','delivery.css','editor-verification.css','workflows.css','memory.css','workbench.css','producer.css','tuning.css','library.css','task-actions.css'].map(file=>readFile(join(here,file),'utf8')))).join('\n')
const folder=join(here,'../plugins/unity-agent-studio/ui')
const js=outputFiles[0].text.replace(/<\/script/gi,'<\\/script')
const html='<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,"><title>Unity Agent 工作台</title><style>'+css+'</style></head><body><div id="root"></div><script>'+js+'</script></body></html>'
await writeFile(join(folder,'index.html'),html)
const licenses=await Promise.all(['react','react-dom','scheduler','lucide-react'].map(async name=>name+'\n'+await readFile(join(nodeModules,name,'LICENSE'),'utf8')))
await writeFile(join(folder,'LICENSES.txt'),licenses.join('\n\n'))
console.log('Built',html.length)
