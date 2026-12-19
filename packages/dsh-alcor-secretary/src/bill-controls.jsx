import React, { useEffect, useState } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import {currencies} from '../../dsh-alcor-organizer/src/records.js'
import { Field } from './business-pages.jsx'
import { billKinds, billChannels, financeCall, labels, ledgerParams } from './bill-view.js'
import { Notice } from './notice.jsx'

export function Choices({ label, value, options, onChange, empty, ...attrs }) {
  const choices = Array.isArray(options) ? options.map(o=>typeof o==='string'?[o,o]:[o.id,o.name]) : Object.entries(options)
  return <Field label={label}><select aria-label={label} value={value || ''} onChange={e=>onChange(e.target.value)} {...attrs}>
    {empty && <option value="">{empty}</option>}
    {value && !choices.some(([id])=>id===value) && <option value={value}>{value}</option>}
    {choices.map(([id,text])=><option key={id} value={id}>{text}</option>)}
  </select></Field>
}

export const states={posted:'已记账',pending:'待处理',reversed:'已冲正'}
export function useCatalog(api,currency) {
  const [data,setData]=useState({accounts:[],categories:[]})
  useEffect(()=>{
    let active=true
    Promise.all([financeCall(api,'list_accounts',{currency}),financeCall(api,'list_categories',{include_hidden:false})])
      .then(([accounts,categories])=>{if(active)setData({accounts,categories})})
      .catch(e=>{if(active)setData({accounts:[],categories:[],error:e.message})})
    return ()=>{active=false}
  },[api,currency])
  return data
}

export function TextField({label,value,onChange,...props}) {
  return <Field label={label}><Input value={value ?? ''} onChange={e=>onChange(e.target.value)} {...props}/></Field>
}

export function LedgerFilters({api,currency,filters,apply,clear}) {
  const [data,set]=useState(filters)
  const [error,fail]=useState('')
  const catalog=useCatalog(api,currency)
  const props=k=>({value:data[k],onChange:v=>set(old=>({...old,[k]:v}))})
  return <form className="finance-inline" onSubmit={event=>{event.preventDefault();try{ledgerParams(data,currency);apply(data)}catch(e){fail(e.message)}}}>
    <div className="finance-fields">
      <TextField label="开始日期" type="date" {...props('start')}/>
      <TextField label="结束日期" type="date" {...props('end')}/>
      <Choices label="交易类型" empty="全部类型" options={billKinds} {...props('kind')}/>
      <Choices label="交易状态" empty="全部状态" options={states} {...props('status')}/>
      <TextField label="分类" list="ledger-filter-cats" {...props('category')}/>
      <datalist id="ledger-filter-cats">{catalog.categories.map(c=><option value={c.path} key={c.id}/>)}</datalist>
      <TextField label="标签" {...props('tag')}/>
      <TextField label="项目" {...props('project')}/>
      <Choices label="资金账户" options={catalog.accounts} empty="全部账户" {...props('account_id')}/>
      <TextField label="商家" {...props('counterparty')}/>
      <TextField label="支付渠道" list="ledger-filter-payment" {...props('channel')}/>
      <datalist id="ledger-filter-payment">{billChannels.map(c=><option value={c} key={c}/>)}</datalist>
      <Choices label="按已存汇率折算" options={Object.keys(currencies).filter(k=>k!==currency)} empty="不折算" {...props('convert_to')}/>
      <TextField label="最低金额"  inputMode="decimal" {...props('min')}/>
      <TextField label="最高金额" inputMode="decimal" {...props('max')}/>
    </div>
    {(error || catalog.error) && <Notice tone="error" role="alert">{error || catalog.error}</Notice>}
    <div className="alcor-actions"><Button variant="primary" type="submit">应用筛选</Button><Button variant="ghost" type="button" onClick={clear}>重置</Button></div>
  </form>
}

export function BatchEdit({api,entries,onSaved,cancel}) {
  const [category,setCategory]=useState(''), [tags,setTags]=useState(''), [project,setProject]=useState('')
  const [mode,setMode]=useState('add_tags'), [remember,setRemember]=useState(false)
  const [pending,setPending]=useState(false), [error,setError]=useState('')
  const patch={...(category.trim()&&{category:category.trim()}),...(tags.trim()&&{[mode]:labels(tags)}),...(project.trim()&&{project:project.trim()})}
  return <form className="finance-inline" onSubmit={async e=>{
    e.preventDefault()
    if(pending||!Object.keys(patch).length)return
    setPending(true)
    try { onSaved(await financeCall(api,'batch_update_ledger',{entries,patch,remember:!!category.trim()&&remember},true)) }
    catch(e){setError(e.message)}finally{setPending(false)}
  }}>
    <div className="finance-fields">
      <TextField label="修改分类" value={category} onChange={setCategory}/>
      <Choices label="标签操作" value={mode} onChange={setMode} options={{add_tags:'添加',remove_tags:'移除',tags:'替换'}}/>
      <TextField label="标签" value={tags} onChange={setTags} placeholder="多个用顿号分隔"/>
      <TextField label="修改项目" value={project} onChange={setProject}/>
    </div>
    {category.trim()&&<label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>记住这些商家的分类</label>}
    {error&&<Notice tone="error">{error}</Notice>}
    <div className="alcor-actions"><Button variant="primary" type="submit" disabled={pending||!entries.length||!Object.keys(patch).length}>应用至 {entries.length} 笔</Button><Button variant="ghost" type="button" disabled={pending} onClick={cancel}>取消</Button></div>
  </form>
}
