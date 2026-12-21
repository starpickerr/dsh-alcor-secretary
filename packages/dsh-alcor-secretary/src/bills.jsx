import React, { useEffect, useRef, useState } from 'react'
import { Button, Input, SegmentedControl, Menu, MenuItemButton, IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconChevronRightOutlineRegular, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from './notice.jsx'
import { currencies } from '../../dsh-alcor-organizer/src/records.js'
import { Empty } from './business-pages.jsx'
import { addDays, localDate } from './presentation.js'
import { money, periodRange, billKinds, ledgerParams, financeCall, billRecord, exportRows, stepMonth, selectedAmount } from './bill-view.js'
import { Totals } from './bill-charts.jsx'
import { BatchEdit, LedgerFilters, states } from './bill-controls.jsx'
import { Statistics } from './bill-statistics.jsx'
import { OverviewBudget, useBudgetPin } from './bill-budget-cards.jsx'
import { asOf, billDay, priorPeriod } from './bill-dashboard.js'
import { basisNames } from './bill-budget-view.js'
import { BasisSwitch,Budgets,NewBudget } from './bill-budget.jsx'
import { BillImport } from './bill-import.jsx'
import { BillManagement } from './bill-management.jsx'
export { BillEditor } from './bill-editor.jsx'

const pageSize=50
const views=[{value:'overview',label:'总览'},{value:'stats',label:'统计'},{value:'budget',label:'预算'}]
const empty={items:[],days:[],totals:[],total:0}
const route=Symbol.for('alcor.finance.route')

export function BillsPage({api,settings,manageBills,clearFeedback,reloadKey,edit,download,busy,icon,remembered={},startSession}) {
  const [state,save]=useState(()=>remembered.ledger || {view:'overview',period:localDate().slice(0,7),currency:'CNY',basis:'consumption',filters:{},offset:0,sort:'date_desc',selected:''})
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
  const annual=view==='stats'&&state.unit==='year'
  const daily=view==='stats'&&state.unit==='day'
  const periodDates=periodRange(year,annual?'':month)
  const date=daily?period+'-'+state.day:null
  const range=daily?{start:date,end:date}:periodDates
  const preferences=useBudgetPin(currency,remembered)
  const [menu,setMenu]=useState(false)
  const args=()=>ledgerParams({...range,...filters,sort,basis},currency)
  function update(patch,reset=true) {
    generation.current++
    result(null)
    clearFeedback?.()
    const next={...state,offset:0,...patch}
    if(next.view==='stats'&&next.unit==='day')next.day=billDay(next.period,next.day).slice(8)
    if(reset){scroll.current=0;page.current?.scrollTo(0,0)}
    remembered.ledger=next;save(next);choose({});batchMode(false);expand(false);fail('')
    if(patch.filters)setSearch(patch.filters.q||'')
  }
  function drill(params){
    if(settings)manageBills(null)
    const next={...params}
    const code=next.currency||currency
    delete next.currency
    update({view:'ledger',returnView:isLedger?state.returnView:view,returnPeriod:isLedger?state.returnPeriod:period,currency:code,filters:next,selected:'',period:next.start?.slice(0,7)||period})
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
      if(next.kind==='new')edit({})
      else if(next.kind==='entry')void openById(next.id)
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
      if(daily)return financeCall(api,'query_ledger',{...range,currency,basis,offset,limit:pageSize,sort:'date_desc'})
      const budgets=()=>financeCall(api,'list_budgets',{as_of:asOf(period)})
      if(view==='overview'){
        const [ledger,limits]=await Promise.all([
          financeCall(api,'query_ledger',{...range,currency,basis,offset:0,limit:6,sort:'date_desc'}),
          budgets()
        ])
        return {...ledger,budgets:limits}
      }
      const chosenPeriod={year:Number(year),...(!annual&&{month:Number(month)})}
      const [snapshot,previous,limits,subs]=await Promise.all([
        financeCall(api,'finance_report',{...chosenPeriod,basis,currency}),
        financeCall(api,'finance_report',{...priorPeriod(period,annual),basis,currency}),
        !annual&&basis==='consumption'?budgets():[],
        annual?financeCall(api,'list_subscriptions'):[]
      ])
      const subscriptions=!annual?null:subs.filter(x=>x.currency===currency&&x.status!=='cancelled'&&x.status!=='paused').reduce((n,x)=>n+BigInt(x.yearly_minor||0),0n)
      return {...empty,snapshot:{...snapshot,...chosenPeriod},previous,budgets:limits.filter(b=>b.currency===currency),subscriptions}
    }
    request().then(value=>{if(current){
      if((isLedger||daily)&&offset&&offset>=value.total){update({offset:Math.max(0,Math.floor((value.total-1)/pageSize)*pageSize)});return}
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
  const currencyOptions=Object.keys(currencies)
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
      const params=isLedger?args():{...range,currency,basis}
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
      download(chunks.join('\r\n'),'alcor-ledger-'+(daily?date.replaceAll('-',''):year+(annual?'':month))+'.csv','text/csv;charset=utf-8')
    }catch(e){fail(e.message)}finally{work(false)}
  }
  const action=async task=>{work(true);try{await task();changed()}catch(e){fail(e.message)}finally{work(false)}}
  const selectDay=value=>update({period:value.slice(0,7),day:value.slice(8),filters:{}})
  const selectPeriod=value=>update({period:value,filters:{}})
  const jump=delta=>{
    if(daily)return selectDay(addDays(date,delta))
    const {start,end,...rest}=filters
    update({period:stepMonth(period,delta),filters:rest})
  }
  const pages=Math.max(1,Math.ceil(data.total/pageSize))
  const pagination=!!data.total&&<div className="finance-pagination">
    {!daily&&<span>共 {data.total} 笔</span>}
    <Button disabled={!offset} variant="ghost" onClick={()=>update({offset:offset-pageSize})}>上一页</Button>
    {offset/pageSize+1} / {pages}
    <Button disabled={offset+pageSize>=data.total} variant="ghost" onClick={()=>update({offset:offset+pageSize})}>下一页</Button>
  </div>
  const dates=<div className="alcor-actions finance-dates">
    {isLedger&&<Button variant="ghost" onClick={()=>update({view:state.returnView||'overview',period:state.returnPeriod||period,filters:{}})}>
      <IconChevronLeftOutlineRegular size={16}/>返回</Button>}
    <Button variant="ghost" aria-label={daily?'上一天':annual?'上一年':'上个月'} disabled={daily?date==='1900-01-01':Number(year)<=1900&&(annual||month==='01')} onClick={()=>jump(annual?-12:-1)}><IconChevronLeftOutlineRegular size={16}/></Button>
    <select aria-label="账单年份" value={year} onChange={e=>selectPeriod(e.target.value+'-'+month)}>
      {Array.from({length:Math.max(Number(year),new Date().getFullYear()+2)-1899},(_,i)=>Math.max(Number(year),new Date().getFullYear()+2)-i).map(y=><option value={y} key={y}>{y}年</option>)}
    </select>
    {!annual&&<select aria-label="账单月份" value={month} onChange={e=>daily?selectPeriod(year+'-'+e.target.value):jump(Number(e.target.value)-Number(month))}>
      {Array.from({length:12},(_,i)=><option value={String(i+1).padStart(2,'0')} key={i}>{i+1} 月</option>)}
    </select>}
    {daily&&<select aria-label="账单日期" value={state.day} onChange={e=>selectDay(period+'-'+e.target.value)}>
      {Array.from({length:Number(periodDates.end.slice(8))},(_,i)=><option value={String(i+1).padStart(2,'0')} key={i}>{i+1} 日</option>)}
    </select>}
    <Button variant="ghost" aria-label={daily?'下一天':annual?'下一年':'下个月'} disabled={daily?date==='9999-12-31':Number(year)>=9999&&(annual||month==='12')} onClick={()=>jump(annual?12:1)}><IconChevronRightOutlineRegular size={16}/></Button>
    {daily&&date!==localDate()&&<Button variant="ghost" size="sm" onClick={()=>selectDay(localDate())}>今天</Button>}
    <select aria-label={view==='budget'?'预算币种':'账单币种'} value={currency} onChange={e=>update({currency:e.target.value,filters:{},selected:''})}>{currencyOptions.map(c=><option key={c}>{c}</option>)}</select>
  </div>
  const more=<Menu open={menu} onClose={()=>setMenu(false)} portal autoFocus align="end"
    anchor={<Button variant="ghost" aria-label="更多账单操作" aria-expanded={menu} aria-haspopup="menu" onClick={()=>setMenu(!menu)}><IconEllipsisOutlineRegular size={20}/></Button>}>
    <MenuItemButton onSelect={()=>{setMenu(false);show({import:true})}}>导入</MenuItemButton>
    <MenuItemButton disabled={working||pending||!!error} onSelect={()=>{setMenu(false);void exportLedger()}}>导出 CSV</MenuItemButton>
    <MenuItemButton onSelect={()=>{setMenu(false);update({basis:basis==='cash'?'consumption':'cash'})}}>
      {basis==='cash'?'切换到日常收支':'切换到资金进出'}</MenuItemButton>
  </Menu>
  return <div className="alcor-bills">
    <div hidden={!!settings}>
    <div className="alcor-bill-tabs"><SegmentedControl className="alcor-view-switch" id="bill-view" label="账单视图" value={isLedger?'overview':view} onChange={view=>update({view,selected:'',filters:{}})} options={views}/></div>
    <div className="alcor-page-content alcor-bills-content" ref={page} onScroll={e=>{if(!pending)remembered.ledgerTop=scroll.current=e.currentTarget.scrollTop}}>
      {view!=='budget'&&<div className="alcor-bill-toolbar">
        {dates}
        <div className="alcor-actions">
          {isLedger&&<BasisSwitch basis={basis} change={basis=>update({basis})}/>}
          {view==='stats'&&<SegmentedControl id="bill-unit" label="统计周期" value={state.unit||'month'} onChange={unit=>update({unit})}
            options={[{value:'day',label:'日'},{value:'month',label:'月'},{value:'year',label:'年'}]}/>}
          {!isLedger&&more}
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
            <Button variant="ghost" title="导出 CSV" aria-label="导出 CSV" disabled={working||pending||isLedger&&!data.total} onClick={exportLedger}>{working?'处理中…':'导出'}</Button>
          </div>
        </div>
        {Object.values(filters).some(Boolean)&&<div className="finance-criteria">{filters.start||range.start} 至 {filters.end||range.end} · {Object.entries(filters).filter(([k,v])=>v&&!['start','end'].includes(k)).map(([k,v])=>billKinds[v]||states[v]||(k==='account_id'?'指定账户':k==='min'?'≥'+v:k==='max'?'≤'+v:v)).join(' · ')} <button className="finance-link" onClick={()=>update({filters:{}})}>清除筛选</button></div>}
        {advanced&&<LedgerFilters api={api} currency={currency} filters={{...range,...filters}} apply={filters=>update({filters})} clear={()=>update({filters:{}})}/>}
        {batch&&<><div className="alcor-actions"><Button size="sm" variant="ghost" onClick={()=>choose(Object.fromEntries(data.items.map(r=>[r.id,r.revision])))}>选择本页</Button>
          {selectedTotal&&<span className="finance-caption" role="status">已选 {Object.keys(chosen).length} 笔 · 流水原额 {selectedTotal}</span>}</div>
          <BatchEdit api={api} entries={Object.entries(chosen).map(([id,revision])=>({id,revision}))} cancel={()=>batchMode(false)} onSaved={r=>{result(r);batchMode(false);choose({});changed()}}/></>}
        {receipt&&<Notice role="status" actions={receipt.batch_id&&<Button variant="ghost" disabled={working} onClick={()=>action(async()=>{const r=await financeCall(api,'undo_ledger_batch',{batch_id:receipt.batch_id},true);result({updated:r.restored,conflicts:r.conflicts,undone:true})})}>撤销本次批量操作</Button>}>{receipt.undone?'已恢复':'已更新'} {receipt.updated} 笔 · 已跳过 {receipt.conflicts?.length||0} 笔{receipt.conflicts?.some(r=>r.reason==='split')?'（含拆分记录，请逐笔修改）':''}</Notice>}
      </>}
      <div id={'bill-view-'+(isLedger?'overview':view)+'-panel'} role="tabpanel" aria-labelledby={'bill-view-'+(isLedger?'overview':view)} aria-busy={pending}>
        {error&&<Notice tone="error" className="alcor-bill-load-error" actions={<Button variant="outline" size="sm" onClick={changed}>重试</Button>}>{error}</Notice>}
        {pending?<Notice role="status">正在读取账单…</Notice>:view==='budget'?<Budgets api={api} currency={currency} revision={reloadKey} selected={selected} period={period} preferences={preferences} key={JSON.stringify([currency,selected,period])} openEntry={openById}
          pageRef={page} ask={startSession} remembered={remembered} onCurrency={(currency,selected)=>update({currency,selected})}>
          {createBudget=><div className="alcor-bill-toolbar budget-top">
            {dates}
            <Button variant="primary" onClick={createBudget} icon={<IconPlusOutlineRegular size={16}/>}>新建预算</Button>
          </div>}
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
                <button className="alcor-bill-row" aria-label={'编辑账单：'+r.name} onClick={()=>edit(billRecord(r))}><span className="alcor-bill-row-copy"><strong>{r.name}</strong><span>{[r.splits?.length?'已拆分 · '+r.splits.length+' 项':r.category||'未分类',r.currency!=='CNY'&&!r.fx&&'待折算',date==='amount'?r.occurred_at.slice(0,10):r.occurred_at.slice(11,16),r.counterparty,!['income','expense'].includes(r.kind)&&billKinds[r.kind],r.status!=='posted'&&states[r.status],r.archived&&'已归档',BigInt(r.refunded_minor||0)>0n&&'已退 '+money(r.refunded_minor,currency)].filter(Boolean).join(' · ')}</span></span>
                  <strong className="alcor-ledger-amount" data-direction={r.entry_type} data-inactive={r.status!=='posted'||undefined}>{r.entry_type==='income'?'+':'−'}{money(r.amount_minor,currency)}</strong><IconChevronRightOutlineRegular size={16}/></button>
              </li>)}</ul>
            </section>
          })}
          {pagination}
        </>:view==='stats'&&!daily?data.snapshot&&<Statistics report={data.snapshot} previous={data.previous} budgets={data.budgets} subscriptions={data.subscriptions} basis={basis} drill={drill} edit={openById} ask={startSession}/>:
        !error&&<div className="bill-dashboard">
          <section className="alcor-bill-card bill-totals-card">
            <Totals total={total||{currency,expense_minor:'0',income_minor:'0',net_minor:'0'}} basis={basis}/>
          </section>
          {!daily&&<OverviewBudget create={()=>show({budget:true})} rows={data.budgets||[]} currency={currency} preferences={preferences} open={row=>update({view:'budget',selected:row.id})}/>}
          <section className="alcor-bill-card bill-recent">
            <header className="bill-card-bar"><h2>{daily?'当日流水':'最近流水'}</h2>
              {daily?<span className="finance-caption">共 {data.total} 笔</span>:<button className="finance-link" onClick={()=>drill({})}>查看全部</button>}</header>
            {!data.items.length?<Empty icon={icon} title={daily?'当天还没有流水':'这个月还没有流水'}/>:
              <ul className="alcor-ledger-list">{data.items.map(r=><li key={r.id}>
                <button className="alcor-bill-row" aria-label={'编辑账单：'+r.name} onClick={()=>edit(billRecord(r))}>
                  <span className="alcor-bill-row-copy"><strong>{r.name}</strong><span>{[r.splits?.length?'已拆分 · '+r.splits.length+' 项':r.category||'未分类',r.currency!=='CNY'&&!r.fx&&'待折算',daily?r.occurred_at.slice(11,16):r.occurred_at.slice(5,16).replace('T',' '),r.status!=='posted'&&states[r.status]].filter(Boolean).join(' · ')}</span></span>
                  <strong className="alcor-ledger-amount" data-direction={r.entry_type} data-inactive={r.status!=='posted'||undefined}>{r.entry_type==='income'?'+':'−'}{money(r.amount_minor,currency)}</strong>
                  <IconChevronRightOutlineRegular size={16}/>
                </button>
              </li>)}</ul>}
            {daily&&data.total>pageSize&&pagination}
          </section>
        </div>}
      </div>
    </div>
    </div>
    {dialog?.budget&&<NewBudget api={api} currency={currency} period={period} onClose={()=>show(null)}
      onSaved={saved=>{show(null);update({currency:saved.currency})}}/>}
    {dialog?.import&&<BillImport api={api} onChanged={changed} onClose={()=>show(null)}/>}
    {settings&&<BillManagement api={api} open initial={settings} onClose={()=>manageBills(null)}
      onChanged={changed} currency={currency} drill={drill} edit={raw=>{manageBills(null);void openById(raw.id)}}/>}
  </div>
}
