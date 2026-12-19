import React, { useEffect, useRef, useState } from 'react'
import { Button, Modal, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { Choices, TextField } from './bill-controls.jsx'
import { Notice } from './notice.jsx'
import { amountMinor, financeCall, money } from './bill-view.js'
import { currencies, formatMinor } from '../../dsh-alcor-organizer/src/records.js'

const views = [{value:'files',label:'选择文件'},{value:'history',label:'导入记录'},{value:'reviews',label:'核对'}]
const providers = {wechat:'微信支付',alipay:'支付宝',bank:'银行流水',generic:'通用表格',receipt:'票据识别',unknown:'无法识别'}
const fields = {occurred_at:'交易时间',amount:'金额',entry_type:'收支方向',transaction_id:'交易单号',original_id:'原交易单号',currency:'币种',counterparty:'交易对方',name:'商品',status:'状态',channel:'支付方式',category:'分类',note:'备注',kind:'交易类型',refund_id:'退款单号',refund_time:'退款时间',refund_amount:'退款金额'}
const reasons = {duplicate:'疑似重复',receipt:'票据',refund:'退款',invalid:'异常行',conflict:'订单有变'}
const states = {pending:'待核对',duplicate:'重复',failed:'未导入',kept:'已保留',merged:'已合并',ignored:'已忽略',corrected:'已补录',imported:'已导入',linked:'已关联',unlinked:'已解除',undone:'已撤销',updated:'已更新'}
const pageSize=20
const entryText = p=>[p.name,p.counterparty,p.occurred_at?.replace('T',' ').slice(0,16),p.amount_minor && p.currency ? money(p.amount_minor,p.currency):p.amount_text].filter(Boolean).join(' · ')

function filePayload(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(Error('文件读取失败。'))
    reader.onload=()=>resolve({name:file.name,content:String(reader.result).split(',')[1]})
    reader.readAsDataURL(file)
  })
}

function Files({api,busy,run,onChanged,navigate}) {
  const [files,choose]=useState([]), [provider,select]=useState(''), [account,setAccount]=useState('')
  const [mapping,map]=useState({}), [receipts,set]=useState([]), [status,progress]=useState('')
  const stopped=useRef(false)
  const invalidate=()=>{set([]);progress('')}
  const preview=receipts.length===1 && receipts[0].dry_run
  const committed=receipts.some(r=>r.batch_id)
  async function process(previewOnly) {
    if (!files.length || files.length>5 || files.some(f=>!f.size||f.size>5*1024*1024) || files.reduce((n,f)=>n+f.size,0)>20*1024*1024) {
      throw Error('请选择 1 至 5 个非空文件，每个不超过 5 MB，合计不超过 20 MB。')
    }
    stopped.current=false
    set([])
    const selected=[]
    try {
      for(const [i,file] of files.entries()) {
        progress('读取 '+(i+1)+' / '+files.length)
        const row=await filePayload(file)
        if(stopped.current)return
        if(provider && /\.(csv|xlsx)$/i.test(file.name)) {
          row.provider=provider
          row.mapping=Object.fromEntries(Object.entries(mapping).filter(([,v])=>v.trim()))
        }
        if(account.trim())row.source_account=account.trim()
        selected.push(row)
      }
      const groups=previewOnly?[selected]:selected.map(file=>[file])
      for(const [i,group] of groups.entries()){
        if(stopped.current)return
        progress(previewOnly?'正在核对交易…':'导入 '+(i+1)+' / '+groups.length+' · '+group[0].name)
        const result=await financeCall(api,'import_files',{files:group,dry_run:previewOnly,partial:true},true)
        set(r=>[...r,result])
        if(!previewOnly)onChanged()
      }
    } finally {
      progress(stopped.current?'已停止后续文件，已完成的批次保留。':'')
    }
  }
  return <>
    <label className="bill-file-picker">微信、支付宝、银行流水或票据
      <input aria-label="选择账单文件" type="file" multiple disabled={busy} accept=".csv,.xlsx,.pdf,.png,.jpg,.jpeg"
        onChange={e=>{choose([...e.target.files]);invalidate()}}/>
      <small>CSV / XLSX / PDF / PNG / JPEG · 最多 5 个，票据仅本机识别，核对后记账</small>
    </label>
    <div className="bill-import-grid">
      <Choices label="来源格式" disabled={busy} empty="自动识别" options={{wechat:'微信支付',alipay:'支付宝',bank:'银行流水',generic:'通用表格'}} value={provider} onChange={v=>{select(v);map({});invalidate()}}/>
      <TextField label="来源账号别名" disabled={busy} maxLength={128} value={account} placeholder="可选，同一账号保持一致" onChange={v=>{setAccount(v);invalidate()}}/>
    </div>
    {provider && <section><h3>字段映射</h3><small>填入文件中的列名，留空时自动匹配。无方向列的通用表格按正收入、负支出。</small>
      <div className="bill-import-grid">{Object.entries(fields).map(([key,label])=><TextField key={key} disabled={busy} label={label} maxLength={128} value={mapping[key]||''} placeholder="自动匹配" onChange={v=>{map(old=>({...old,[key]:v}));invalidate()}}/>)}</div></section>}
    <div className="alcor-actions">
      <Button variant="outline" disabled={busy||!files.length} onClick={()=>run(()=>process(true))}>导入预览</Button>
      {preview&&<Button variant="primary" disabled={busy} onClick={()=>run(()=>process(false))}>确认导入</Button>}
      {committed&&<Button variant="outline" onClick={()=>navigate('history')} disabled={busy}>查看批次</Button>}
      {committed&&receipts.some(r=>r.pending>0)&&<Button variant="primary" onClick={()=>navigate('reviews')} disabled={busy}>去核对</Button>}
      {busy&&<Button variant="ghost" onClick={()=>{stopped.current=true;progress('等待当前文件完成…')}}>停止后续文件</Button>}
    </div>
    {status&&<small role="status">{status}</small>}
    {receipts.map((r,i)=><section key={i} className="bill-import-result" role="status">
      <strong>{r.dry_run?'预览 · 尚未写入':files[i]?.name}</strong>
      <div>{r.dry_run?'可导入 '+r.ready:'已导入 '+r.imported}　更新 {r.updated}　重复 {r.duplicates}　跳过 {r.skipped}　退款关联 {r.refunds}　待核对 {r.pending}</div>
      {Object.entries(r.totals_by_currency).map(([code,total])=><small key={code}>入账方向 {money(total.income,code)}　出账方向 {money(total.expense,code)}</small>)}
      {r.issues.slice(0,5).map((issue,j)=><small key={j}>{issue.file}{issue.row?' · 第 '+issue.row+' 行':''}：{issue.reason}</small>)}
      {r.issues.length+r.more_issues>5&&<small>另有 {r.issues.length+r.more_issues-5} 项，可在导入记录查看。</small>}
    </section>)}
  </>
}

function Resolve({api,row,submit,busy}) {
  const [choices,setChoices]=useState([]), [target,select]=useState(''), [search,query]=useState('')
  const [error,fail]=useState(''), [loading,wait]=useState(false)
  const p=row.payload
  const [edit,setEdit]=useState({name:p.name||'',counterparty:p.counterparty||'',occurred_at:p.occurred_at?.slice(0,19)||'',
    currency:p.currency||'',entry_type:p.entry_type||'',amount:p.amount_text|| (p.amount_minor?formatMinor(BigInt(p.amount_minor),p.currency):'')})
  const bind=key=>({value:edit[key],onChange:v=>setEdit(d=>({...d,[key]:v}))})
  const pending=row.state==='pending', duplicate=row.kind==='duplicate', refund=row.kind==='refund'
  const needsTarget=duplicate && (pending||row.state==='kept') || refund && (pending||row.state==='unlinked')
  useEffect(()=>{
    if(!needsTarget)return
    let live=true
    wait(true);select('');fail('')
    const timer=setTimeout(async()=>{
      try{
        const rows=duplicate?await Promise.all(row.candidates.map(id=>financeCall(api,'get_ledger',{id}))):
          (await financeCall(api,'query_ledger',{q:search,kind:'expense',status:'posted',currency:p.currency,limit:50})).items
        if(live)setChoices(rows.filter(Boolean))
      }catch(e){if(live)fail(e.message)}finally{if(live)wait(false)}
    },200)
    return ()=>{live=false;clearTimeout(timer)}
  },[api,row,search,needsTarget])
  function correct(e){
    e.preventDefault();fail('')
    try {
      const {amount,...payload}=edit
      if(!payload.currency||!payload.entry_type||!payload.name.trim()||!payload.occurred_at)throw Error('请补齐交易信息。')
      payload.amount_minor=amountMinor(amount,payload.currency)
      payload.occurred_at=new Date(payload.occurred_at).toISOString()
      submit('correct',{payload})
    }catch(e){fail(e.message)}
  }
  return <div className="bill-import-resolve">
    {needsTarget&&<>
      {refund&&<TextField label="搜索原交易" value={search} onChange={query} placeholder="输入商品或商家"/>}
      <Choices label={refund?'原交易':'保留的流水'} value={target} onChange={select} disabled={busy||loading}
        empty={loading?'查询中…':'选择流水'} options={choices.map(r=>({id:r.id,name:entryText(r)}))}/>
      <div className="alcor-actions"><Button variant="primary" disabled={busy||!target||loading} onClick={()=>submit(refund?'link':'merge',{target_id:target})}>{refund?'关联退款':'合并并冲销导入项'}</Button>
      {duplicate&&pending&&<Button variant="outline" disabled={busy} onClick={()=>submit('keep')}>保留两笔</Button>}</div>
    </>}
    {pending&&['invalid','receipt'].includes(row.kind)&&<form onSubmit={correct}>
      <div className="bill-import-grid">
        <TextField label="名称" {...bind('name')} required/><TextField label="商家" {...bind('counterparty')}/>
        <TextField label="金额" {...bind('amount')} inputMode="decimal" required/><Choices label="币种" empty="请选择" options={Object.keys(currencies)} {...bind('currency')}/>
        <TextField label="交易时间" type="datetime-local" step="1" {...bind('occurred_at')} required/><Choices label="收支方向" empty="请选择" options={{expense:'支出',income:'收入'}} {...bind('entry_type')}/>
      </div><Button type="submit" disabled={busy} variant="primary">核对并入账</Button>
    </form>}
    <div className="alcor-actions">
      {pending&&<Button variant="ghost" disabled={busy} onClick={()=>submit('ignore')}>忽略此项</Button>}
      {refund&&row.state==='linked'&&<Button variant="outline" disabled={busy} onClick={()=>submit('unlink')}>解除退款关联</Button>}
      {['ignored','kept','merged','unlinked'].includes(row.state)&&<Button variant="outline" disabled={busy} onClick={()=>submit('restore')}>{row.state==='merged'?'恢复原流水':'恢复待核对'}</Button>}
    </div>
    {error&&<Notice tone="error" role="alert">{error}</Notice>}
  </div>
}

function Receipts({api,history,busy,run,onChanged}) {
  const [batch,open]=useState(''), [data,set]=useState(null), [offset,page]=useState(0), [all,toggle]=useState(false)
  const [expanded,expand]=useState(''),[undo,confirm]=useState(null),[generation,reload]=useState(0)
  const [error,fail]=useState(''), [message,notify]=useState('')
  useEffect(()=>{
    let live=true
    set(null);fail('');expand('');confirm(null)
    const action=history?batch?'import_detail':'import_history':'list_import_reviews'
    const params=history?batch?{batch_id:batch}:{}:{state:all?'all':'pending'}
    financeCall(api,action,{...params,limit:pageSize,offset}).then(r=>{if(live)set(r)}).catch(e=>{if(live)fail(e.message)})
    return ()=>{live=false}
  },[api,batch,history,offset,all,generation])
  const refresh=()=>{reload(n=>n+1);onChanged()}
  const changeBatch=id=>{set(null);expand('');confirm(null);open(id);page(0);notify('')}
  async function revert(){
    const result=await financeCall(api,'undo_import',{batch_id:batch,dry_run:!undo},true)
    if(!undo)return confirm(result)
    notify('已冲销 '+result.undone+' 笔，保护 '+result.protected+' 笔。')
    refresh()
  }
  return <>
    <div className="alcor-actions">
      {batch&&<Button variant="ghost" disabled={busy} onClick={()=>changeBatch('')}>返回批次</Button>}
      {!history&&<Button variant="outline" disabled={busy} onClick={()=>{toggle(!all);page(0)}}>{all?'仅待核对':'显示全部核对记录'}</Button>}
      <Button variant="ghost" disabled={busy} onClick={()=>reload(n=>n+1)}>刷新</Button>
      {!!data&&<small>{data.total} 项</small>}
    </div>
    {error?<Notice tone="error" role="alert">{error}</Notice>:!data?<small role="status">读取中…</small>:<>
      {batch&&<div className="bill-import-result">
        <strong>{data.files.map(f=>f.name).join('、')}</strong>
        <small>原始 {data.raw_count}　导入 {data.imported}　重复 {data.duplicates}　跳过 {data.skipped}　关联退款 {data.refunds}</small>
        {data.status!=='undone'&&<div className="alcor-actions">
          {undo&&<span>将冲销 {undo.undone} 笔，保护 {undo.protected} 笔。保留原流水。</span>}
          <Button variant="outline" disabled={busy} onClick={()=>run(revert)}>{undo?'确认撤销':'撤销本批次'}</Button>
          {undo&&<Button variant="ghost" disabled={busy} onClick={()=>confirm(null)}>取消</Button>}
        </div>}
      </div>}
      {message&&<Notice role="status">{message}</Notice>}
      {!data.items.length&&<small>{history?'暂无导入记录':'没有需要核对的流水'}</small>}
      {data.items.map(r=>history&&!batch?<button className="bill-import-row" type="button" key={r.batch_id} onClick={()=>changeBatch(r.batch_id)}>
        <strong>{r.files.map(f=>f.name).join('、')}</strong><small>{new Date(r.created_at).toLocaleString()} · {r.files.map(f=>providers[f.provider]).join('、')}</small>
        <span>导入 {r.imported}　重复 {r.duplicates}　待核对 {r.pending}　{({undone:'已撤销',partial_undo:'部分撤销'})[r.status]}</span>
      </button>:<section className="bill-import-row" key={r.review_id}>
        <div><strong>{reasons[r.kind]||'流水'} · {states[r.state]||r.state}</strong>　{entryText(r.payload)}</div>
        <small>{r.file}{r.row?' · 第 '+r.row+' 行':''}　{r.reason}</small>
        {!['duplicate','failed','undone','imported','updated','corrected'].includes(r.state)&&<Button variant="outline" size="sm" disabled={busy} onClick={()=>expand(expanded===r.review_id?'':r.review_id)}>{expanded===r.review_id?'收起':'处理'}</Button>}
        {expanded===r.review_id&&<Resolve api={api} row={r} busy={busy} submit={(action,args)=>run(async()=>{
          await financeCall(api,'review_import',{review_id:r.review_id,action,...args},true)
          notify('已处理。');refresh()
        })}/>}
      </section>)}
      {data.total>pageSize&&<div className="alcor-actions"><Button disabled={busy||offset===0} variant="ghost" onClick={()=>page(offset-pageSize)}>上一页</Button><Button disabled={busy||offset+pageSize>=data.total} variant="ghost" onClick={()=>page(offset+pageSize)}>下一页</Button></div>}
    </>}
  </>
}

export function BillImport({api,onChanged,onClose}) {
  const [view,navigate]=useState('files'),[busy,wait]=useState(false),[error,fail]=useState('')
  const lock=useRef(false)
  async function run(task){
    if(lock.current)return
    lock.current=true;wait(true);fail('')
    try{await task()}catch(e){fail(e.message)}finally{wait(false);lock.current=false}
  }
  return <Modal open title="账单导入" className="alcor-editor-dialog bill-import-modal" closeLabel="关闭" onClose={()=>{if(!lock.current)onClose()}}>
    <div className="bill-import">
      <SegmentedControl label="账单导入操作" id="bill-import" options={views} value={view} onChange={v=>{if(!lock.current){fail('');navigate(v)}}}/>
      {error&&<Notice role="alert" tone="error">{error}</Notice>}
      {view==='files'?<Files {...{api,onChanged,busy,run,navigate}}/>:<Receipts key={view} history={view==='history'} {...{api,onChanged,busy,run}}/>}
    </div>
  </Modal>
}
