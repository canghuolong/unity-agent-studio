export const tuningFields=[
  ['path','参数路径','Player.hitStop'],
  ['current','当前值','60 ms'],
  ['target','目标值','80 ms'],
  ['range','允许范围','40–100 ms'],
  ['reason','调整理由','强化重击反馈'],
  ['rollback','回退值','60 ms']
]

// Free-form values (enums, curves, vectors) need project-specific checks.
const quantity=/([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z%％°\p{Script=Han}]*)/u.source
const scalar=new RegExp('^'+quantity+'$','u')
const interval=new RegExp('^'+quantity+'\\s*[-~～至–—]\\s*'+quantity+'$','u')
const duration=new Map([['ms',1],['毫秒',1],['s',1000],['秒',1000]])
function rangeError(target,range){
  const bounds=interval.exec(range),goal=scalar.exec(target)
  if(!bounds||!goal)return ''
  const [a,b,unit]=[bounds[2],bounds[4],goal[2]].map(u=>u.replace('％','%'))
  if(!unit&&a&&b&&a!==b)return '允许范围两端单位不同，请注明目标值单位。'
  const units=[a||b||unit,b||a||unit,unit||a||b]
  const times=units.every(u=>duration.has(u))
  if(!times&&new Set(units).size>1)return '请统一目标值与允许范围的单位。'
  const [low,high,value]=[bounds[1],bounds[3],goal[1]].map((n,i)=>Number(n)*(times?duration.get(units[i]):1))
  if(![low,high,value].every(Number.isFinite))return '目标值或允许范围过大，请核对数值。'
  // Converting seconds to milliseconds may round an exact endpoint.
  const less=(x,y)=>x<y&&(!times||y-x>Number.EPSILON*Math.max(Math.abs(x),Math.abs(y)))
  if(less(high,low))return '允许范围的下限不能高于上限。'
  return less(value,low)||less(high,value)?'目标值超出允许范围，请核对数值与单位。':''
}

export function tuningSpec(value={}){
  const fields=Object.fromEntries(tuningFields.map(([key])=>[key,String(value[key]??'').replace(/[\x00-\x1f\x7f\u2028\u2029]+/g,' ').trim()]))
  const {path,target,range}=fields
  const text=tuningFields.filter(([key])=>fields[key]).map(([key,label])=>label+' '+fields[key]).join('，')+
    '。先核对原值、单位、范围和回退方案，缺失信息标为待确认。'
  const error=!path?'请填写参数路径。':!target?'请填写目标值。':
    text.length>240?'参数说明合计超过 240 字，请精简后再试。':rangeError(target,range)
  return {text,error,criteria:[
    '核对参数实际读取位置、原值、目标值与生效范围，标明验证依据。',
    '在相同场景与输入下对比调整前后的可见行为，区分预期与实测。',
    '检查边界值与关联行为，记录回退步骤、回归结果和未验证项。'
  ]}
}
