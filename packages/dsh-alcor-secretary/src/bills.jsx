import React, { useEffect, useRef, useState } from 'react'
import { Button, Input, SegmentedControl, IconPlusOutlineRegular, IconChevronRightOutlineRegular, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from './notice.jsx'
import { currencies } from '../../dsh-alcor-organizer/src/records.js'
import { Empty } from './business-pages.jsx'
import { localDate } from './presentation.js'
import { money, periodRange, periodTitle, periodStatus, billKinds, ledgerParams, financeCall, billRecord, exportRows, stepMonth, selectedAmount } from './bill-view.js'
import { Totals } from './bill-charts.jsx'
import { BatchEdit, LedgerFilters, states } from './bill-controls.jsx'
import { Analysis } from './bill-analysis.jsx'
import { basisNames,periodCards } from './bill-budget-view.js'
import { BasisSwitch,Budgets } from './bill-budget.jsx'
import { BillImport } from './bill-import.jsx'
import { BillManagement } from './bill-management.jsx'
export { BillEditor } from './bill-editor.jsx'

const pageSize=50
const views=[{value:'ledger',label:'明细'},{value:'month',label:'月账单'},{value:'year',label:'年账单'},{value:'budget',label:'预算'}]
const empty={items:[],days:[],totals:[],total:0}
const route=Symbol.for('alcor.finance.route')

export function BillsPage({api,settings,manageBills,clearFeedback,reloadKey,edit,create,download,busy,icon,remembered={},startSession}) {
  const [state,save]=useState(()=>remembered.ledger || {view:'ledger',period:localDate().slice(0,7),currency:'CNY',basis:'consumption',filters:{},offset:0,sort:'date_desc',selected:''})
  const {view,period,currency,basis,filters,offset,sort,selected}=state
  const [year,month]=period.split('-')
  const [revision,reload]=useState(0)
  const [data,setData]=useState(empty)
  const [pending,setPending]=useState(true)
  const [error,fail]=useState('')
  const [dialog,show]=useState(null)
  const [advanced,expand]=useState(false)
  const names=basisNames(basis)
  const [search,setSearch]=useState(filters.q||'')
  const [batch,batchMode]=useState(false)
  const [chosen,choose]=useState({})
  const [receipt,result]=useState(null)
  const [working,work]=useState(false)
  const page=useRef(null)
  const generation=useRef(0)
  const scroll=useRef(remembered.ledgerTop||0)
  const changed=()=>reload(n=>n+1)
  const isLedger=view==='ledger'
  const range=periodRange(year,view==='year'?'':month)
  const selectedPeriod=data.reports?.find(r=>r.id===selected&&r.currency===currency)
  const args=()=>ledgerParams({...range,...filters,sort,basis},currency)
  function update(patch,reset=true) {
    generation.current++
    result(null)
    clearFeedback?.()
    const next={...state,offset:0,...patch}
    if(reset){scroll.current=0;page.current?.scrollTo(0,0)}
    remembered.ledger=next;save(next);choose({});batchMode(false);expand(false);fail('')
    if(patch.filters)setSearch(patch.filters.q||'')
  }
  function drill(params){
    if(settings)manageBills(null)
    const next={...params}
    const code=next.currency||currency
    delete next.currency
    update({view:'ledger',currency:code,filters:next,selected:'',period:next.start?.slice(0,7)||period})
  }
  async function openById(id){
    const token=++generation.current
    try {
      const raw=await financeCall(api,'get_ledger',{id,with_projection:true})
      if(token!==generation.current)return
      if(!raw)throw Error('记录已变化，请刷新后重试。')
      edit(billRecord(raw))
    }catch(e){if(token===generation.current)fail(e.message)}
  }
  useEffect(()=>{
    const handle=()=>{
      const next=globalThis[route];if(!next)return
      delete globalThis[route]
      if(settings&&(next.kind==='entry'||next.kind==='budget'))manageBills(null)
      if(next.kind==='entry')void openById(next.id)
      else if(next.kind==='budget')update({view:'budget',selected:next.id})
      else manageBills(next)
    }
    function updated({detail}) { result(detail);changed() }
    window.addEventListener('alcor:ledger-batch',updated)
    handle();window.addEventListener('alcor:finance-ready',handle)
    return ()=>{window.removeEventListener('alcor:finance-ready',handle);window.removeEventListener('alcor:ledger-batch',updated)}
  },[api,state,settings])
  useEffect(()=>{
    if(search===(filters.q||''))return
    const timer=setTimeout(()=>update({filters:{...filters,q:search}}),280)
    return ()=>clearTimeout(timer)
  },[search,state])
  useEffect(()=>{
    if(view==='budget'){setPending(false);setData(empty);return}
    let current=true
    setPending(true);fail('')
    async function request(){
      if(isLedger)return financeCall(api,'query_ledger',{...args(),offset,limit:pageSize})
      const months=await financeCall(api,'ledger_periods',{year:Number(year),currency,basis})
      const reports=periodCards(months,year,currency,view==='year')
      const picked=reports.find(row=>row.currency===currency&&row.id===selected)
      if(!picked)return {...empty,reports}
      const [snapshot,budgets,subs]=await Promise.all([
        financeCall(api,'finance_report',{year:Number(year),...(picked.month?{month:picked.month}:{}),basis,currency}),
        picked.month&&basis==='consumption'?financeCall(api,'list_budgets',{as_of:range.end<localDate()?range.end:localDate()}):[],
        picked.month?[]:financeCall(api,'list_subscriptions')
      ])
      const subscriptions=picked.month?null:subs.filter(x=>x.currency===currency&&x.status!=='cancelled'&&x.status!=='paused').reduce((n,x)=>n+BigInt(x.yearly_minor||0),0n)
      return {...empty,reports,snapshot:{...snapshot,year:picked.year,month:picked.month},budgets:budgets.filter(b=>b.currency===currency),subscriptions}
    }
    request().then(value=>{if(current){
      if(isLedger&&offset&&offset>=value.total){update({offset:Math.max(0,Math.floor((value.total-1)/pageSize)*pageSize)});return}
      setData(value)
    }}).catch(e=>{if(current){setData(empty);fail(e.message)}})
      .finally(()=>{if(current)setPending(false)})
    return ()=>{current=false}
  },[api,state,revision,reloadKey])
  useEffect(()=>{
    if(pending)return
    const frame=requestAnimationFrame(()=>{if(page.current)page.current.scrollTop=scroll.current})
    return ()=>cancelAnimationFrame(frame)
  },[pending,data])
  const reports=(data.reports||[]).filter(row=>row.currency===currency).sort((a,b)=>(b.month||0)-(a.month||0))
  const currencyOptions=[...new Set([currency,...Object.keys(currencies),...(data.reports||[]).map(r=>r.currency)])]
  const selectedTotal=batch&&!pending?selectedAmount(data.items,chosen,currency):null
  const total=data.totals.find(row=>row.currency===currency)
  const groups=new Map()
  for(const item of data.items){
    const date=item.occurred_at.slice(0,10)
    const key=sort.startsWith('date')?date:'amount'
    if(!groups.has(key))groups.set(key,[])
    groups.get(key).push(item)
  }
  async function exportLedger(){
    const token=generation.current
    work(true);fail('')
    try{
      const params=isLedger?args():{start:data.snapshot.start,end:data.snapshot.end,currency,basis}
      const chunks=[],seen=new Set()
      let count
      do{
        const part=await financeCall(api,'query_ledger',{...params,offset:seen.size,limit:500})
        if(token!==generation.current)throw Error('筛选条件变化，导出已取消。')
        if((count!==undefined&&count!==part.total)||part.items.some(r=>seen.has(r.id))||(!part.items.length&&part.total))throw Error('流水已变化，请重试。')
        count=part.total
        chunks.push(exportRows(part.items,!seen.size))
        for(const row of part.items)seen.add(row.id)
      }while(seen.size<count)
      download(chunks.join('\r\n'),'alcor-ledger-'+year+(view==='year'?'':month)+'.csv','text/csv;charset=utf-8')
    }catch(e){fail(e.message)}finally{work(false)}
  }
  const action=async task=>{work(true);try{await task();changed()}catch(e){fail(e.message)}finally{work(false)}}
  const jump=delta=>{
    const {start,end,...rest}=filters
    update({period:stepMonth(period,delta),filters:rest})
  }
  const pages=Math.max(1,Math.ceil(data.total/pageSize))
  return <div className="alcor-bills">
    <div hidden={!!settings}>
    <div className="alcor-bill-tabs"><SegmentedControl className="alcor-view-switch" id="bill-view" label="账单视图" value={view} onChange={view=>update({view,selected:''})} options={views}/></div>
    <div className="alcor-page-content alcor-bills-content" ref={page} onScroll={e=>{if(!pending)remembered.ledgerTop=scroll.current=e.currentTarget.scrollTop}}>
      {view!=='budget'&&<div className="alcor-bill-toolbar">
        <div className="alcor-actions finance-dates">
          {selectedPeriod?<><Button variant="ghost" onClick={()=>update({selected:''})}><IconChevronLeftOutlineRegular size={16}/>返回</Button><h2>{periodTitle(selectedPeriod)}</h2></>:
            <><Button variant="ghost" aria-label={isLedger?'上个月':'上一年'} disabled={Number(year)<=1900&&(!isLedger||month==='01')} onClick={()=>jump(isLedger?-1:-12)}><IconChevronLeftOutlineRegular size={16}/></Button>
          <select aria-label="账单年份" value={year} onChange={e=>update({period:e.target.value+'-'+month,filters:{}})}>{Array.from({length:Math.max(130,Number(year)-1899)},(_,i)=>Math.max(Number(year),new Date().getFullYear()+2)-i).map(y=><option value={y} key={y}>{y}年</option>)}</select>
          {isLedger&&<select aria-label="账单月份" value={month} onChange={e=>jump(Number(e.target.value)-Number(month))}>{Array.from({length:12},(_,i)=><option value={String(i+1).padStart(2,'0')} key={i}>{i+1} 月</option>)}</select>}
              <Button variant="ghost" aria-label={isLedger?'下个月':'下一年'} onClick={()=>jump(isLedger?1:12)}><IconChevronRightOutlineRegular size={16}/></Button></>}
          <select aria-label="账单币种" value={currency} onChange={e=>update({currency:e.target.value,filters:{}})}>{currencyOptions.map(c=><option key={c}>{c}</option>)}</select>
        </div>
        <div className="alcor-actions">
          <BasisSwitch basis={basis} change={basis=>update({basis})}/>
          {selectedPeriod&&<Button variant="ghost" title="导出 CSV" disabled={working||pending||isLedger&&!data.total} onClick={exportLedger}>{working?'处理中…':'导出'}</Button>}
          <Button variant="primary" disabled={busy} icon={<IconPlusOutlineRegular size={16}/>} onClick={create}>记一笔</Button>
        </div>
      </div>}
      {isLedger&&<>
        <div className="finance-search">
          <Input value={search} aria-label="搜索账单" placeholder="搜索商品、商家、备注" onChange={e=>setSearch(e.target.value)}/>
          <div className="alcor-actions finance-commands" role="group" aria-label="账单操作">
            <select aria-label="账单排序" value={sort} onChange={e=>update({sort:e.target.value})}><option value="date_desc">最新在前</option><option value="date_asc">最早在前</option><option value="amount_desc">金额从高到低</option><option value="amount_asc">金额从低到高</option></select>
            <Button variant="ghost" aria-expanded={advanced} onClick={()=>expand(!advanced)}>{advanced?'收起筛选':'筛选'}</Button>
            <Button variant="ghost" aria-pressed={batch} onClick={()=>{batchMode(!batch);choose({})}}>{batch?'退出多选':'多选'}</Button>
            <Button variant="ghost" onClick={()=>show({import:true})}>导入</Button>
            <Button variant="ghost" title="导出 CSV" disabled={working||pending||isLedger&&!data.total} onClick={exportLedger}>{working?'处理中…':'导出'}</Button>
          </div>
        </div>
        {Object.values(filters).some(Boolean)&&<div className="finance-criteria">{filters.start||range.start} 至 {filters.end||range.end} · {Object.entries(filters).filter(([k,v])=>v&&!['start','end'].includes(k)).map(([k,v])=>billKinds[v]||states[v]||(k==='account_id'?'指定账户':k==='min'?'≥'+v:k==='max'?'≤'+v:v)).join(' · ')} <button className="finance-link" onClick={()=>update({filters:{}})}>清除筛选</button></div>}
        {advanced&&<LedgerFilters api={api} currency={currency} filters={{...range,...filters}} apply={filters=>update({filters})} clear={()=>update({filters:{}})}/>}
        {batch&&<><div className="alcor-actions"><Button size="sm" variant="ghost" onClick={()=>choose(Object.fromEntries(data.items.map(r=>[r.id,r.revision])))}>选择本页</Button>
          {selectedTotal&&<span className="finance-caption" role="status">已选 {Object.keys(chosen).length} 笔 · 流水原额 {selectedTotal}</span>}</div>
          <BatchEdit api={api} entries={Object.entries(chosen).map(([id,revision])=>({id,revision}))} cancel={()=>batchMode(false)} onSaved={r=>{result(r);batchMode(false);choose({});changed()}}/></>}
        {receipt&&<Notice role="status" actions={receipt.batch_id&&<Button variant="ghost" disabled={working} onClick={()=>action(async()=>{const r=await financeCall(api,'undo_ledger_batch',{batch_id:receipt.batch_id},true);result({updated:r.restored,conflicts:r.conflicts,undone:true})})}>撤销本次批量操作</Button>}>{receipt.undone?'已恢复':'已更新'} {receipt.updated} 笔 · 已跳过 {receipt.conflicts?.length||0} 笔{receipt.conflicts?.some(r=>r.reason==='split')?'（含拆分记录，请逐笔修改）':''}</Notice>}
      </>}
      <div id={'bill-view-'+view+'-panel'} role="tabpanel" aria-labelledby={'bill-view-'+view} aria-busy={pending}>
        {error&&<Notice tone="error" className="alcor-bill-load-error" actions={<Button variant="outline" size="sm" onClick={changed}>重试</Button>}>{error}</Notice>}
        {pending?<Notice role="status">正在读取账单…</Notice>:view==='budget'?<Budgets api={api} currency={currency} revision={reloadKey} selected={selected} key={JSON.stringify([currency,selected])} openEntry={openById}
          pageRef={page} ask={startSession} remembered={remembered} onCurrency={(currency,selected)=>update({currency,selected})}>
      <div className="alcor-bill-toolbar budget-top">
        <select aria-label="预算币种" value={currency} onChange={e=>update({currency:e.target.value,selected:''})}>{currencyOptions.map(c=><option key={c}>{c}</option>)}</select>
      </div>
        </Budgets>:isLedger?<>
          {total&&<Totals total={total} basis={basis} cards/>}
          {data.converted&&<section className="alcor-bill-card">
            <h2>折算为 {data.converted.currency} · 已覆盖 {data.converted.covered_count} 笔</h2>
            {data.converted.missing_count>0&&<Notice tone="warning">有 {data.converted.missing_count} 笔缺少对应汇率，未计入折算。</Notice>}
            {!!data.converted.covered_count&&<Totals total={data.converted.totals} basis={basis}/>}
            {data.converted.sources.map((q,i)=><small className="finance-caption" key={i}>{q.currency} · {q.rate} · {q.source} · {q.at}　</small>)}
          </section>}
          {!groups.size&&!error&&<Empty icon={icon} title={Object.values(filters).some(Boolean)?'没有符合条件的流水':'这个月还没有流水'}/>}
          {[...groups].map(([date,items])=>{
            const day=data.days.find(d=>d.date===date)?.totals.find(r=>r.currency===currency)
            return <section className="alcor-bill-day" key={date}>
              {day&&<header><h2>{new Date(date+'T12:00').toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})}</h2><div><span data-direction="expense">{names.expense} {money(day.expense_minor,currency)}</span><span data-direction="income">{names.income} {money(day.income_minor,currency)}</span></div></header>}
              <ul className="alcor-ledger-list">{items.map(r=><li key={r.id}>
                {batch&&<input type="checkbox" aria-label={'选择账单：'+r.name} checked={!!chosen[r.id]} onChange={e=>{const next={...chosen};if(e.target.checked)next[r.id]=r.revision;else delete next[r.id];choose(next)}}/>}
                <button className="alcor-bill-row" aria-label={'编辑账单：'+r.name} onClick={()=>edit(billRecord(r))}><span className="alcor-bill-row-copy"><strong>{r.name}</strong><span>{[r.category||'未分类',date==='amount'?r.occurred_at.slice(0,10):r.occurred_at.slice(11,16),r.counterparty,!['income','expense'].includes(r.kind)&&billKinds[r.kind],r.status!=='posted'&&states[r.status],r.archived&&'已归档',BigInt(r.refunded_minor||0)>0n&&'已退 '+money(r.refunded_minor,currency)].filter(Boolean).join(' · ')}</span></span>
                  <strong className="alcor-ledger-amount" data-direction={r.entry_type} data-inactive={r.status!=='posted'||undefined}>{r.entry_type==='income'?'+':'−'}{money(r.amount_minor,currency)}</strong><IconChevronRightOutlineRegular size={16}/></button>
              </li>)}</ul>
            </section>
          })}
          {!!data.total&&<div className="finance-pagination"><span>共 {data.total} 笔</span><Button disabled={!offset} variant="ghost" onClick={()=>update({offset:offset-pageSize})}>上一页</Button>{offset/pageSize+1} / {pages}<Button disabled={offset+pageSize>=data.total} variant="ghost" onClick={()=>update({offset:offset+pageSize})}>下一页</Button></div>}
        </>:selectedPeriod&&data.snapshot?<Analysis report={data.snapshot} budgets={data.budgets} subscriptions={data.subscriptions} basis={basis} drill={drill} edit={openById} ask={startSession}/>:reports.length?<div className="alcor-bill-period-list">{reports.map(item=><button className="alcor-bill-card" key={item.id} aria-label={'查看'+periodTitle(item)+'账单'} onClick={()=>update({selected:item.id,period:item.month?year+'-'+String(item.month).padStart(2,'0'):period})}>
          <div className="alcor-bill-period-heading"><h2>{periodTitle(item)}</h2><span className="alcor-bill-status">{periodStatus(item)}</span><IconChevronRightOutlineRegular size={16}/></div>
          <div className="finance-period-amounts">{['income','expense'].map(k=><span key={k}>{names[k]} <b data-direction={k}>{item[k+'_minor']==null?'—':money(item[k+'_minor'],item.currency)}</b></span>)}
            <small>{item.count} 笔流水</small></div>
        </button>)}</div>:!error&&<Empty icon={icon} title="这一年暂无账单"/>}
      </div>
    </div>
    </div>
    {dialog?.import&&<BillImport api={api} onChanged={changed} onClose={()=>show(null)}/>}
    {settings&&<BillManagement api={api} open initial={settings} onClose={()=>manageBills(null)}
      onChanged={changed} currency={currency} drill={drill} edit={raw=>{manageBills(null);void openById(raw.id)}}/>}
  </div>
}
