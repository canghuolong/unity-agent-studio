import React from 'react'
import {tuningFields} from './tuning.mjs'

export function TuningCard({value={},onChange}){
  return <div className="tuning-fields" role="group" aria-label="参数调整">
    {tuningFields.map(([key,label,example])=>{
      const required=key==='path'||key==='target'
      return <label key={key}>
        <span>{label}{required&&<small>必填</small>}</span>
        <input aria-label={label} maxLength={240} required={required} placeholder={'例如 '+example} value={value[key]??''}
          onChange={e=>onChange({...value,[key]:e.target.value})}/>
      </label>
    })}
    <small>不确定的值可留空。数字范围可写成 40–100 ms，实际生效值需在项目中核对。</small>
  </div>
}
