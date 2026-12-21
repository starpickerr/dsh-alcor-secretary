import React,{useEffect,useState} from 'react'
import {Button,IconChevronRightOutlineRegular,IconCloseOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {Amount,Sentence,SplitFields,useQuote} from './bill-entry-fields.jsx'
import {currencyOptions,entryPayload,splitStatus} from './bill-entry.js'
import {Choices,TextField,states,useCatalog} from './bill-controls.jsx'
import {billValues,billKinds,billChannels,financeCall,money} from './bill-view.js'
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

export function BillEditor({api,record,seed,save,remove,archive,cancel,busy}) {
  const [original]=useState(()=>({...billValues(record),...seed,fx:record?.business?.fx||null}))
  const [value,change]=useState(original)
  const [mailSource,source]=useState(null)
  useEffect(()=>{
    if(!record?.id||!globalThis.__ALCOR_MAIL__)return
    let active=true
    financeCall(api,'mail_invoice_source',{ledger_id:record.id}).then(result=>{if(active)source(result)}).catch(()=>{})
    return ()=>{active=false}
  },[record?.id,api])
  const quote=useQuote(api,value,record&&original)
  const [error,fail]=useState(''),[deleting,setDeleting]=useState(false)
  const [preview,show]=useState(null),[withRule,toggle]=useState(false),[acting,lock]=useState(false)
  const [expanded,expand]=useState(!!value.splits.length)
  const {accounts,categories,error:catalogError}=useCatalog(api,value.currency)
  const set=(k,v)=>change(old=>({...old,[k]:v}))
  const prop=k=>({value:value[k],onChange:v=>set(k,v)})
  const split=value.splits.length>0
  const allocation=splitStatus(split?value:{...value,splits:[value]})
  const changeCurrency=(old,currency)=>currency===old.currency?old:{...old,currency,account_id:'',to_account_id:'',original_id:''}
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
  return <form className="alcor-editor alcor-bill-editor" aria-label={record?'编辑账单':'记一笔'} onSubmit={async e=>{
    e.preventDefault();fail('')
    if (busy||acting||quote.pending) return
    if (split&&!allocation.valid) {expand(true);return fail('请核对拆分分类和金额。')}
    try { await save(entryPayload({...value,fx:quote.fx},record)) }
    catch(e){fail(e.message)}
  }}>
    <header className="bill-card-bar">
      <h2>{record?'编辑账单':'记一笔'}</h2>
      <Button type="button" variant="ghost" aria-label="关闭" disabled={busy||acting} onClick={cancel}><IconCloseOutlineRegular size={18}/></Button>
    </header>
    <div className="bill-entry-scroll">
      {mailSource&&<button type="button" className="finance-link" disabled={busy||acting}
        onClick={()=>window.dispatchEvent(new CustomEvent('alcor:mail-source',{detail:mailSource}))}>返回来源邮件</button>}
      {!record&&!split&&<Sentence apply={fields=>change(old=>({...changeCurrency(old,fields.currency),...fields,original_id:'',to_account_id:''}))}/>}
      <Amount value={value} set={set} quote={quote}/>
      <div className="alcor-form-grid">
        <Choices label="交易类型" options={billKinds} value={value.kind} onChange={kind=>{
          if(split&&!['expense','income'].includes(kind)){expand(true);fail('请先将拆分账单恢复为单项。');return}
          fail('');change(v=>({...v,kind,original_id:'',to_account_id:''}))
        }}/>
        <TextField label="交易名称" placeholder={value.category||billKinds[value.kind]} {...prop('name')}/>
        {split?<TextField label="分类" value={'已拆分 · '+value.splits.length+' 项'} readOnly/>:
          <TextField label="分类" list="bill-category" placeholder="自动分类" {...prop('category')}/>}
        <datalist id="bill-category">{categories.map(c=><option key={c.id} value={c.path}/>)}</datalist>
        <TextField label="时间" required type="datetime-local" step="1" {...prop('occurred_at')}/>
        <Choices label="币种" options={currencyOptions} value={value.currency} onChange={currency=>change(v=>changeCurrency(v,currency))}/>
        <TextField label="备注" placeholder="选填" {...prop('note')}/>
        {accountMove&&<Choices label="转出账户" options={accounts} empty="不指定" {...prop('account_id')}/>}
        {accountMove&&<Choices label="转入账户" options={accounts.filter(a=>a.id!==value.account_id)} empty="不指定" {...prop('to_account_id')}/>}
        {(['adjustment','reversal'].includes(value.kind)||accountMove&&!value.to_account_id)&&<Choices label="收支方向" options={{income:'入账',expense:'出账'}} {...prop('entry_type')}/>}
        {showOriginal&&<Original api={api} currency={value.currency} kind={value.kind} {...prop('original_id')}/>}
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
      <button type="button" className="finance-disclose" aria-expanded={expanded} onClick={()=>expand(!expanded)}>更多设置<IconChevronRightOutlineRegular size={16}/></button>
      {expanded&&<>
        <div className="alcor-form-grid">
          <Choices label="支付方式" options={billChannels} empty="未指定" {...prop('channel')}/>
          <TextField label="商家" placeholder="选填" {...prop('counterparty')}/>
          <TextField label="标签" placeholder="用顿号分隔" {...prop('tags')}/>
          {(record||!['expense','income'].includes(value.kind))&&<Choices label="账单状态" options={states} {...prop('status')}/>}
        </div>
        {value.kind==='expense'&&<div className="alcor-actions bill-flags">{[['fixed','固定支出'],['exclude_budget','不计入预算']].map(([key,name])=><label key={key}><input type="checkbox" checked={value[key]} onChange={e=>set(key,e.target.checked)}/> {name}</label>)}</div>}
        {['expense','income'].includes(value.kind)&&<SplitFields value={value} change={change} status={allocation}/>}
      </>}
      {error&&<Notice tone="error" role="alert">{error}</Notice>}
    </div>
    <footer className="alcor-actions bill-entry-actions">
      {record&&<><Button type="button" variant="ghost" disabled={busy||acting} onClick={archive}>{record.archived?'恢复':'归档'}</Button>
        <Button type="button" variant="ghost" className="alcor-bill-delete" disabled={busy||acting} onClick={()=>setDeleting(true)}>删除记录</Button></>}
      <Button type="button" variant="outline" disabled={busy||acting} onClick={cancel}>取消</Button>
      <Button type="submit" variant="primary" disabled={busy||acting||quote.pending||split&&!allocation.valid}>保存账单</Button>
    </footer>
    {deleting&&<Notice tone="warning" role="alert" className="alcor-bill-delete-confirm"><p>删除这笔记录？收支统计将同步更新。</p><div className="alcor-actions"><Button type="button" variant="outline" disabled={busy||acting} onClick={remove}>确认删除</Button><Button type="button" variant="ghost" disabled={busy||acting} onClick={()=>setDeleting(false)}>取消删除</Button></div></Notice>}
  </form>
}
