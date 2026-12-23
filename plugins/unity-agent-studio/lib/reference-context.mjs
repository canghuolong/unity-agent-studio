// Only explicit provenance or contrast can exclude a hit. "Old", "A/B" and
// a bare comparison do not rule out a dependency. Active use takes precedence.
const comparison=/历史(?:版本)?(?:对比|对照|参考)|旧版(?:对照|对比)|(?:仅|只)(?:保留)?(?:供|用作|用于|作为|作|为)?(?:历史|版本)?(?:对照|对比|参考)|\bhistorical (?:comparison|reference)\b|\b(?:reference|comparison) only\b/i
const source=/来源原件|原始来源|精修来源|\b(?:original source|source original)\b/i
const retired=/已停用|已弃用|不再(?:使用|推荐|绑定|引用|接入|播放|加载)/g
const active=/绑定|推荐|接入|加载|播放|使用|实际引用|仍引用|仍用|现用|当前配置|运行时|最终(?:文件|版本|交付)|测试对象|实测|复验|clip\s*[:=]|\b(?:bind|binding|bound|use[ds]?|load|play|runtime|current|active|test target)\b/i
const contradicts=/并非|不是|不只|不止|不仅|\bnot\b/i
const boundary=/[。！？!?；;|()（）]|\.(?=\s|$)/

function marker(text,inherited){
  if(contradicts.test(text))return
  const use=text.replace(retired,'')
  if(active.test(use))return
  if(source.test(text))return 'source'
  if(use!==text||comparison.test(text))return 'comparison'
  return inherited
}

// Scope a heading to its list only. Never carry it into another paragraph,
// code block or material. Preserve line numbers without splitting large files.
export function* referenceLines({where,body,report}){
  const code=/\.(?:cs|js|lua|ts|uxml)$/i.test(where)
  let line=0,fence='',list
  for(const [,text] of body.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)){
    line++
    if(!text)continue
    if(!report&&!code){
      const delimiter=text.match(/^\s*(`{3,}|~{3,})/)?.[1]
      if(delimiter){
        if(!fence)fence=delimiter
        else if(delimiter.startsWith(fence))fence=''
        list=undefined
        continue
      }
      if(!fence&&!/^\s*(?:[-*+]|\d+[.)])\s+/.test(text)){
        list=/^\s*#|[:：]\s*$/.test(text)?marker(text):undefined
      }
    }
    if(!text.includes('.')&&text.length<64)continue
    // NUnit, code and configuration are direct evidence. Only a standalone
    // comment may describe historical material in a block of source code.
    const literal=report||(code||fence)&&!/^\s*(?:\/\/|--\s)/.test(text)
    yield {text,line,literal,list}
  }
}

// Classify one occurrence, never a whole filename or line. Limit lookaround
// even for generated single-line files. A table label applies to one cell.
export function referenceContext({text,literal,list},start,end){
  const left=text.slice(Math.max(0,start-160),start)
  if(/\bTooltip\s*\([^)]*$/i.test(left))return {area:' · Tooltip',binding:true}
  const segment=left.split(boundary).at(-1)
  const before=segment.split(/[,，]/).at(-1)
  const area=/推荐|绑定|\bPickup Clip\b/i.test(before)?' · 接入说明':''
  if(literal)return {area}
  const right=text.slice(end,end+160)
  const after=right.split(boundary,1)[0].split(/[,，]/,1)[0]
  const label=left.split('|').at(-2)||''
  // A note describing this filename can follow it in parentheses. A note
  // containing a different filename or digest has its own separate scope.
  const note=right.match(/^[`*\s]*[（(]([^()（）]+)[）)]/)?.[1]||''
  const annotation=/\.[a-z]|[a-f0-9]{64}/i.test(note)?'':note
  const heading=segment!==before&&/[:：]/.test(segment)?segment.split(/[:：]/,1)[0]:''
  const context=marker([label,heading,before,after,annotation].join(' '),list)
  return context?{area:'',context}:{area}
}
