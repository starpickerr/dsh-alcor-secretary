import React,{useEffect,useState} from 'react'
import {Button,IconChevronRightOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {currencies} from '../../dsh-alcor-organizer/src/records.js'
import {Field} from './business-pages.jsx'
import {Choices,TextField,states,useCatalog} from './bill-controls.jsx'
import {billValues,billPayload,billKinds,billChannels,financeCall,money} from './bill-view.js'
import {Notice} from './notice.jsx'

const linked={refund:'expense',loan_collection:'lend',loan_repayment:'borrow',reimbursement:'advance'}
function Original({api,kind,currency,value,onChange}){
  const [search,query]=useState(''),[rows,setRows]=useState([]),[error,fail]=useState('')
  useEffect(()=>{
    let active=true
    const timer=setTimeout(()=>financeCall(api,'query_ledger',{currency,q:search,limit:30,status:'posted',...(linked[kind]?{kind:linked[kind]}:{})})
      .then(v=>{if(active){fail('');setRows(v.items)}}).catch(e=>{if(active)fail(e.message)}),240)
    return ()=>{active=false;clearTimeout(timer)}
  },[api,kind,currency,search])
  return <><TextField label="搜索原交易" value={search} onChange={query}/>
    <Choices label="关联原交易" options={rows.map(r=>({id:r.id,name:[r.occurred_at.slice(0,10),r.name,money(r.amount_minor,currency)].join(' · ')}))} value={value} onChange={onChange} empty="暂不关联"/>
    {error&&<Notice tone="error">{error}</Notice>}</>
}

export function BillEditor({api,record,save,remove,archive,cancel,busy}) {
  const [value,change]=useState(()=>({...billValues(record),fx:record?.business?.fx||null}))
  const [error,fail]=useState(''),[deleting,setDeleting]=useState(false)
  const [preview,show]=useState(null),[withRule,toggle]=useState(false),[acting,lock]=useState(false)
  const [expanded,expand]=useState(!!value.splits.length||!!value.fx)
  const {accounts,categories,error:catalogError}=useCatalog(api,value.currency)
  const set=(k,v)=>change(old=>({...old,[k]:v}))
  const prop=k=>({value:value[k],onChange:v=>set(k,v)})
  const editSplit=(index,key,v)=>set('splits',value.splits.map((r,i)=>i===index?{...r,[key]:v}:r))
  const raw=record?.business
  const showOriginal=linked[value.kind]||value.kind==='reversal'
  const accountMove=['transfer','credit_repayment','withdrawal','topup'].includes(value.kind)
  const offerBatch=raw?.counterparty&&raw.counterparty===value.counterparty&&raw.category!==value.category&&value.category.trim()&&!value.splits.length
  const match={merchant:raw?.counterparty,entry_type:raw?.entry_type}
  const classify=async apply=>{
    lock(true);fail('')
    try {
      if(!apply){show(await financeCall(api,'preview_ledger_batch',{match}));return}
      const saved=await financeCall(api,'batch_update_ledger',{match,token:preview.token,patch:{category:value.category},create_rule:withRule},true)
      window.dispatchEvent(new CustomEvent('alcor:ledger-batch',{detail:saved}))
      cancel()
    } catch(e){show(null);fail(e.message)} finally{lock(false)}
  }
  const split=[...value.splits]
  const addPart=()=>split.push({amount:'',category:'',project:''})
  const noteField=<Field label="备注"><textarea aria-label="备注" rows={2} value={value.note} onChange={e=>set('note',e.target.value)}/></Field>
  const fx=value.fx
  function fxField(k){
    return {value:fx[k],onChange:v=>set('fx',{...fx,[k]:v})}
  }
  return <form className="alcor-editor alcor-bill-editor" aria-label={record?'编辑账单':'新增账单'} onSubmit={async e=>{
    e.preventDefault();fail('')
    if (!value.name.trim()) return fail('请填写标题。')
    if (fx && (!fx.rate.trim() || !fx.source.trim() || !fx.at.trim())) {
      expand(true)
      return fail('请补全汇率、来源和时间，或取消折算。')
    }
    try {
      const payload=billPayload(value,record)
      if (raw?.tags && value.tags===raw.tags.join('、')) payload.tags=raw.tags
      await save(payload)
    } catch(e) {
      if (fx || split.length) expand(true)
      fail(e.message)
    }
  }}>
    <h2>{record?'编辑账单':'新增账单'}</h2>
    <div className="alcor-form-grid">
      <TextField label="金额" data-modal-autofocus inputMode="decimal" placeholder="0" required {...prop('amount')}/>
      <Choices label="币种" options={Object.keys(currencies)} value={value.currency} onChange={currency=>change(v=>({...v,currency,account_id:'',to_account_id:'',original_id:'',fx:null}))}/>
      <Choices label="交易类型" options={billKinds} value={value.kind} onChange={kind=>change(v=>({...v,kind,original_id:'',to_account_id:''}))}/>
      <TextField label="标题" required placeholder="例如：午餐" {...prop('name')}/>
      <TextField label="分类" list="bill-category" placeholder="自动分类" {...prop('category')}/>
      <datalist id="bill-category">{categories.map(c=><option key={c.id} value={c.path}/>)}</datalist>
      {(['adjustment','reversal'].includes(value.kind)||accountMove&&!value.to_account_id)&&<Choices label="收支方向" options={{income:'入账',expense:'出账'}} {...prop('entry_type')}/>}
      {showOriginal&&<Original api={api} currency={value.currency} kind={value.kind} {...prop('original_id')}/>}
      <TextField label="发生时间" required type="datetime-local" step="1" {...prop('occurred_at')}/>
      {accountMove&&<Choices label="转出账户" options={accounts} empty="不指定" {...prop('account_id')}/>}
      {accountMove&&<Choices label="转入账户" options={accounts.filter(a=>a.id!==value.account_id)} empty="不指定" {...prop('to_account_id')}/>}
    </div>
    {offerBatch&&<div className="finance-inline">
      {!preview?<Button type="button" variant="outline" disabled={acting} onClick={()=>classify(false)}>预览同商家历史分类</Button>:<>
        <span>仅将商家含「{raw.counterparty}」的同方向流水改为「{value.category}」，共 {preview.count} 笔。不会保存本表单的其他更改。</span>
        <label><input type="checkbox" checked={withRule} onChange={e=>toggle(e.target.checked)}/> 同时为以后建立规则</label>
        <div className="alcor-actions"><Button type="button" variant="primary" disabled={acting||!preview.count} onClick={()=>classify(true)}>批量应用分类</Button>
          <Button type="button" variant="ghost" disabled={acting} onClick={()=>show(null)}>返回编辑</Button></div>
      </>}
    </div>}
    {catalogError&&<Notice tone="warning">{catalogError}</Notice>}
    {raw&&<div className="finance-caption">{raw.txn_type&&<span>来源：{raw.txn_type}　</span>}
      {BigInt(raw.refunded_minor||0)>0n&&<span>已退 {money(raw.refunded_minor,raw.currency)}　</span>}
      {BigInt(raw.settled_minor||0)>0n&&<span>已结算 {money(raw.settled_minor,raw.currency)}　</span>}
      {raw.original_id&&<span>原交易：{raw.original_id}</span>}</div>}
    {record&&noteField}
    <button type="button" className="finance-disclose" aria-expanded={expanded} onClick={()=>expand(!expanded)}>更多设置<IconChevronRightOutlineRegular size={16}/></button>
    {expanded&&<>
      <div className="alcor-form-grid">
        {!accountMove&&<Choices label="资金账户" options={accounts} empty="不指定" {...prop('account_id')}/>}
        <TextField label="支付渠道" list="bill-channel" {...prop('channel')}/>
        <datalist id="bill-channel">{billChannels.map(name=><option value={name} key={name}/>)}</datalist>
        <TextField label="商家 / 交易对方" {...prop('counterparty')}/>
        <Choices label="账单状态" options={states} {...prop('status')}/>
        <TextField label="项目" {...prop('project')}/>
        <TextField label="标签" placeholder="用顿号分隔" {...prop('tags')}/>
      </div>
      {!record&&noteField}
      <div className="alcor-actions">{[['fixed','固定支出'],['exclude_budget','不计入预算']].map(([key,name])=><label key={key}><input type="checkbox" checked={value[key]} onChange={e=>set(key,e.target.checked)}/> {name}</label>)}</div>
      {value.splits.map((row,index)=><div className="finance-parts" key={index}>
        <TextField label={'拆分金额 '+(index+1)} inputMode="decimal" required value={row.amount} onChange={v=>editSplit(index,'amount',v)}/>
        <TextField label="拆分分类" list="bill-category" required value={row.category} onChange={v=>editSplit(index,'category',v)}/>
        <TextField label="拆分项目" value={row.project} onChange={v=>editSplit(index,'project',v)}/>
        <Button type="button" variant="ghost" size="sm" onClick={()=>set('splits',split.filter((_,i)=>i!==index))}>移除</Button>
      </div>)}
      <div className="alcor-actions">
        {['expense','income'].includes(value.kind)&&<Button type="button" variant="outline" size="sm" onClick={()=>{if(!split.length)addPart();addPart();set('splits',split)}}>{split.length?'新增拆分项':'拆分账单'}</Button>}
        <Button type="button" variant="outline" size="sm" onClick={()=>set('fx',fx?null:{currency:value.currency==='CNY'?'USD':'CNY',rate:'',source:'',at:''})}>{fx?'取消折算':'记录汇率'}</Button>
      </div>
      {fx&&<div className="alcor-form-grid">
        <Choices label="目标币种" options={Object.keys(currencies).filter(c=>c!==value.currency)} {...fxField('currency')}/>
        <TextField label="汇率（目标币 / 原币）" required {...fxField('rate')}/>
        <TextField label="汇率来源" required {...fxField('source')}/>
        <TextField label="汇率时间" required placeholder="2026-01-01T12:00:00+08:00" {...fxField('at')}/>
        {fx.converted_minor&&fx.rate===raw?.fx?.rate&&fx.currency===raw?.fx?.currency&&record?.amount===value.amount&&<span>已折算 {money(fx.converted_minor,fx.currency)}</span>}
      </div>}
    </>}
    {error&&<Notice tone="error" role="alert">{error}</Notice>}
    <div className="alcor-actions"><Button type="submit" variant="primary" disabled={busy||acting}>保存账单</Button><Button type="button" variant="outline" disabled={busy||acting} onClick={cancel}>取消编辑</Button>{record&&<>
      <Button type="button" variant="ghost" disabled={busy||acting} onClick={archive}>{record.archived?'恢复':'归档'}</Button>
      <Button type="button" variant="ghost" className="alcor-bill-delete" disabled={busy||acting} onClick={()=>setDeleting(true)}>删除记录</Button>
    </>}</div>
    {deleting&&<Notice tone="warning" role="alert" className="alcor-bill-delete-confirm"><p>删除这笔记录？收支统计将同步更新。</p><div className="alcor-actions"><Button type="button" variant="outline" disabled={busy||acting} onClick={remove}>确认删除</Button><Button type="button" variant="ghost" disabled={busy||acting} onClick={()=>setDeleting(false)}>取消删除</Button></div></Notice>}
  </form>
}
