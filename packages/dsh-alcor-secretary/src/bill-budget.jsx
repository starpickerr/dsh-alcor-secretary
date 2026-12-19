import React,{useEffect,useMemo,useLayoutEffect,useId,useRef,useState} from 'react'
import {Button,Input,Modal,IconAlarmClockOutlineRegular,Menu,MenuItemButton,IconEllipsisOutlineRegular,IconChevronLeftOutlineRegular,SegmentedControl,IconPlusOutlineRegular,IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,IconSearchOutlineRegular,IconInfoOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {minorUnits,currencies} from '../../dsh-alcor-organizer/src/records.js'
import {Notice} from './notice.jsx'
import {Choices,TextField} from './bill-controls.jsx'
import {financeCall,money,shareText,budgetMeter,labels} from './bill-view.js'
import {localDate} from './presentation.js'
import {reminderAmount,reminderValues,validReminder,budgetAnalysisPrompt,budgetTrend,periods,budgetDraft,budgetPayload,budgetDetailArgs,budgetScope,categoryRows} from './bill-budget-view.js'

export function BasisSwitch({basis,change}) {
  const [help,show]=useState(false)
  return <div className="budget-basis">
    <SegmentedControl id="bill-basis" label="统计方式" value={basis} onChange={change}
      options={[{value:'consumption',label:'日常收支'},{value:'cash',label:'资金进出'}]}/>
    <Button variant="ghost" size="sm" aria-label="两种统计有什么区别？" title="两种统计有什么区别？" onClick={()=>show(true)}>
      <IconInfoOutlineRegular size={16}/>
    </Button>
    {help&&<Modal open title="两种统计有什么区别？" closeLabel="关闭" onClose={()=>show(false)}>
      <div className="budget-explanation">
        <strong>日常收支</strong><p>看实际收入与消费。转账、借款本金和垫付不算消费，已关联退款抵扣原消费。</p>
        <strong>资金进出</strong><p>按资金进出日期记流入、流出，包含转账和借贷。收到退款是流入，不是收入。</p>
        <p>例如 12 月买了 100 元的商品，1 月退回 30 元：确认关联后，12 月消费为 70 元；看资金进出，12 月流出 100 元，1 月流入 30 元。</p>
      </div>
    </Modal>}
  </div>
}

function Exclusions({name,values,suggestions,change,focus}) {
  const [text,set]=useState('')
  const list=useId()
  function add(){
    if (!text.trim())return
    change([...new Set([...values,text.trim()])]);set('')
  }
  return <div className="budget-exclusions">
    <div><TextField label={name} value={text} list={list} placeholder="选择或输入" onFocus={focus} onChange={set}
      onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();add()}}}/>
      <datalist id={list}>{suggestions.filter(v=>!values.includes(v)).map(v=><option value={v} key={v}/>)}</datalist>
      <Button type="button" variant="outline" size="sm" disabled={!text.trim()} onClick={add}>添加</Button>
    </div>
    {!!values.length&&<ul>{values.map(v=><li key={v}><button type="button" aria-label={'移除'+name+'：'+v}
      onClick={()=>change(values.filter(x=>x!==v))}>{v}<IconCloseOutlineRegular size={13}/></button></li>)}</ul>}
  </div>
}

function ReminderSliders({values,change,amount,currency}) {
  const update=(index,value)=>change(values.map((v,i)=>i===index?value:v))
  function add(){
    const available=[80,100,90,50,75,...Array.from({length:100},(_,i)=>i+1)]
    const next=available.find(n=>!values.includes(String(n)))
    if(next)change([...values,String(next)])
  }
  return <div className="budget-reminders" role="group" aria-label="设置预算提醒">
    <div className="budget-reminder-header">
      <strong>预算用到以下比例时提醒</strong>
      <Button type="button" size="sm" variant="ghost" disabled={values.length>=100} onClick={add}>
        <IconPlusOutlineRegular size={16}/>添加提醒
      </Button>
    </div>
    {!values.length&&<span className="finance-caption">未设置比例提醒</span>}
    {values.map((v,i)=>{
      const valid=validReminder(v)
      const label='提醒 '+(i+1)
      const target=valid&&amount!=null?money(reminderAmount(amount,Number(v)),currency):''
      return <div className="budget-reminder" key={i}>
        <label>
          <input type="text" aria-label={label+'百分比'} inputMode="numeric" maxLength={3} value={v}
            aria-invalid={!valid} onChange={e=>{if(/^\d*$/.test(e.target.value))update(i,e.target.value)}}/>
          <span>%</span>
        </label>
        <output>{valid?target:'请输入 1–100'}</output>
        <Button type="button" variant="ghost" size="sm" aria-label={'移除'+label} title="移除提醒"
          onClick={()=>change(values.filter((_,index)=>index!==i))}><IconCloseOutlineRegular size={15}/></Button>
        <input type="range" min="1" max="100" step="1" value={valid?v:1}
          aria-label={label+'比例'} aria-valuetext={valid?v+'% '+target:'未设置'}
          onChange={e=>update(i,e.target.value)}/>
      </div>
    })}
    {new Set(values).size!==values.length&&<span className="finance-caption" role="status">提醒比例不能重复</span>}
  </div>
}

function ReminderDialog({budget,close,save,busy,problem}) {
  const [values,set]=useState(()=>budget.thresholds.map(String))
  const unchanged=values.join()===budget.thresholds.join()
  const invalid=values.some(v=>!validReminder(v))||new Set(values).size!==values.length
  return <form className="budget-form" onSubmit={event=>{
    event.preventDefault()
    if(!unchanged&&!invalid&&!busy)save('save_budget',budget,{thresholds:reminderValues(values)})
  }}>
    <fieldset disabled={busy}>
      <div className="budget-reminder-caption">{budget.name} · 本期额度 {money(budget.available_minor,budget.currency)}</div>
      <ReminderSliders values={values} change={set} currency={budget.currency} amount={budget.available_minor}/>
    </fieldset>
    {problem&&<Notice tone="error" role="alert">{problem}</Notice>}
    <footer><Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" variant="primary" disabled={busy||unchanged||invalid}>保存</Button></footer>
  </form>
}

function BudgetForm({api,record,currency,onSave,onClose,busy,problem}){
  const [draft,set]=useState(()=>budgetDraft(record,currency))
  const [error,fail]=useState('')
  const [advanced,expand]=useState(!!record.id)
  const [categories,setCategories]=useState([])
  const [projects,setProjects]=useState([])
  const [loadProjects,requestProjects]=useState(false)
  const [catalogError,warn]=useState('')
  const list=useId()
  useEffect(()=>{
    let live=true
    financeCall(api,'list_categories',{entry_type:'expense',include_hidden:false})
      .then(rows=>{if(live)setCategories(rows.map(r=>r.path))})
      .catch(()=>{if(live)warn('分类建议不可用，可手动输入。')})
    return ()=>{live=false}
  },[api])
  useEffect(()=>{
    if (!loadProjects)return
    let live=true
    setProjects([])
    financeCall(api,'organization_summary',{currency:draft.currency})
      .then(({projects})=>{if(live)setProjects(projects.map(r=>r.project))})
      .catch(()=>{if(live)warn('项目建议不可用，可手动输入。')})
    return ()=>{live=false}
  },[api,draft.currency,loadProjects])
  const props=k=>({value:draft[k],onChange:v=>set(old=>({...old,[k]:v}))})
  const custom=draft.period==='custom'
  let amount=null
  try {amount=minorUnits(draft.amount.trim(),draft.currency)} catch { /* No preview until the amount is valid. */ }
  const [pickedStart,pickStart]=useState(false)
  const exclusions=draft.exclude_categories.length+draft.exclude_projects.length
  return <form className="budget-form" onSubmit={event=>{
    event.preventDefault()
    try {const payload=budgetPayload(draft);fail('');onSave(payload)}
    catch(e){fail(e.message);expand(true)}
  }}>
    <fieldset disabled={busy}>
      <div className="budget-fields">
        <TextField autoFocus label={'额度 · '+draft.currency} inputMode="decimal" placeholder="0" required {...props('amount')}/>
        <Choices label="预算周期" options={periods} value={draft.period} onChange={v=>set(old=>({...old,period:v,
          start:record.id||pickedStart?old.start:v==='yearly'?localDate().slice(0,4)+'-01-01':v==='monthly'?localDate().slice(0,7)+'-01':localDate()}))}/>
      </div>
      {custom&&<div className="budget-fields">
        <TextField label="周期天数" type="number" min={1} max={3660} required {...props('interval_days')}/>
        <TextField label="起始日期" type="date" required value={draft.start} onChange={v=>{pickStart(true);props('start').onChange(v)}}/>
      </div>}
      <TextField label="限定分类（可选）" list={list+'-category'} placeholder="全部分类" {...props('category')}/>
      <datalist id={list+'-category'}>{categories.map(v=><option key={v} value={v}/>)}</datalist>
      {catalogError&&<Notice role="status">{catalogError}</Notice>}
      <button type="button" className="finance-disclose" aria-expanded={advanced} onClick={()=>expand(!advanced)}>
        <span>更多设置</span>
        <span>{[draft.project,exclusions&&'排除 '+exclusions+' 项',draft.rollover&&'结转'].filter(Boolean).join(' · ')}<IconChevronRightOutlineRegular size={16}/></span>
      </button>
      <div hidden={!advanced} className="budget-options">
        <div className="budget-fields">
          <TextField label="预算名称" placeholder="自动命名" {...props('name')}/>
          <Choices label="币种" options={Object.keys(currencies)} {...props('currency')}/>
          {!custom&&<TextField label="起始日期" type="date" value={draft.start} onChange={v=>{pickStart(true);props('start').onChange(v)}}/>}
          <TextField label="限定项目" list={list+'-project'} placeholder="全部项目" onFocus={()=>requestProjects(true)} {...props('project')}/>
          <datalist id={list+'-project'}>{projects.map(v=><option key={v} value={v}/>)}</datalist>
        </div>
        <Exclusions name="排除分类" values={draft.exclude_categories} suggestions={categories} change={props('exclude_categories').onChange}/>
        <Exclusions name="排除项目" values={draft.exclude_projects} suggestions={projects} focus={()=>requestProjects(true)} change={props('exclude_projects').onChange}/>
        <ReminderSliders values={draft.thresholds} change={props('thresholds').onChange}
          currency={draft.currency} amount={draft.rollover?null:amount}/>
        <label><input type="checkbox" checked={draft.rollover} onChange={e=>props('rollover').onChange(e.target.checked)}/> 结转上期剩余额度</label>
      </div>
    </fieldset>
    {(error||problem)&&<Notice role="alert" tone="error">{error||problem}</Notice>}
    <footer><Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
      <Button type="submit" variant="primary" disabled={busy}>{busy?'正在保存…':'保存预算'}</Button></footer>
  </form>
}

function AllocationList({budget,inspect}) {
  const [expanded,set]=useState(false)
  const rows=categoryRows(budget.reasons)
  if (!rows.length)return <p className="finance-caption">本期还没有计入预算的消费</p>
  return <>
    <ol className="budget-ranking" aria-label={budget.name+'分类排行'}>
      {(expanded?rows:rows.slice(0,4)).map((r,i)=><li key={r.category}>
        <button type="button" onClick={()=>inspect(r.category)}
          aria-label={r.category+'，计入 '+money(r.value,budget.currency)+'，查看流水'}>
          <span className="budget-rank">{i+1}</span>
          <span className="budget-item-title">
            {r.parent&&<><span>{r.parent}</span><IconChevronRightOutlineRegular aria-hidden="true" size={12}/></>}
            <strong>{r.name}</strong>{r.count!=null&&<small>{r.count} 笔</small>}
          </span>
          <b>{money(r.value,budget.currency)}</b>
          <span className="budget-track" aria-hidden="true"><i data-negative={r.negative} style={{width:r.width+'%'}}/></span>
          <IconChevronRightOutlineRegular aria-hidden="true" size={15}/>
        </button>
      </li>)}
    </ol>
    {rows.length>4&&<button type="button" aria-expanded={expanded} className="budget-more" onClick={()=>set(!expanded)}>
      {expanded?'收起分类':'查看全部 '+rows.length+' 个分类'}<IconChevronRightOutlineRegular size={14}/></button>}
  </>
}

function BudgetTrend({budget:b,daily}) {
  const {days,points,target}=useMemo(()=>budgetTrend(b,daily),[b,daily])
  const [hover,point]=useState(null)
  const index=Math.min(hover??points.length-1,points.length-1)
  const current=points[index]
  if(!current)return null
  const x=i=>100*(i+1)/days
  const y=p=>106-p.height
  const path='M0 106 '+points.map((p,i)=>'H'+x(i)+' V'+y(p)).join(' ')
  const label=current.date.slice(5)+' · '+money(current.total,b.currency)
  return <section className="budget-trend">
    <header><h3>累计消费</h3><span>{label}</span></header>
    <div className="budget-plot" onPointerLeave={()=>point(null)}
      onPointerMove={event=>{
        const box=event.currentTarget.getBoundingClientRect()
        point(Math.max(0,Math.ceil((event.clientX-box.left)*days/box.width)-1))
      }}>
      <svg viewBox="0 0 100 112" preserveAspectRatio="none" aria-hidden="true">
        {[6,56,106].map(v=><path key={v} d={'M0 '+v+'H100'} className="budget-gridline"/>)}
        <path d={path+' V106 H0Z'} fill="currentColor" opacity=".09"/>
        <path d={'M0 106 L100 '+(106-target)} className="budget-pace"/>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2"/>
      </svg>
      <i style={{left:x(index)+'%',top:y(current)/112*100+'%'}}/>
      <input type="range" min="0" max={points.length-1} value={index} aria-label="查看每日累计消费"
        aria-valuetext={label} onChange={event=>point(Number(event.target.value))} onBlur={()=>point(null)}/>
    </div>
    <footer><span>{b.period_start.slice(5)}</span><span>虚线 · 按天均分预算</span><span>{b.end.slice(5)}</span></footer>
  </section>
}

function BudgetEntries({data,openEntry}) {
  return <ul className="budget-evidence">
    {data.items.map(r=><li key={r.id}><button type="button" onClick={()=>openEntry(r.id)}>
      <span><strong>{r.name}</strong><small>{r.date}{r.amount_minor!==r.original_minor?' · 原交易 '+money(r.original_minor,r.currency):''}</small></span>
      <b>{money(r.amount_minor,r.currency)}</b><IconChevronRightOutlineRegular size={14}/>
    </button></li>)}
  </ul>
}

function BudgetDetails({budget:b,api,inspect,manage,busy,back,openEntry,ask}){
  const [menu,setMenu]=useState(false)
  const [details,setDetails]=useState(null), [error,fail]=useState('')
  const [retry,refresh]=useState(0)
  const [offset,page]=useState(0)
  const format=v=>money(v,b.currency)
  const meter=budgetMeter(b)
  const heading=useRef(null)
  useLayoutEffect(()=>{heading.current?.focus({preventScroll:true})},[])
  useEffect(()=>{
    let live=true
    fail('')
    financeCall(api,'budget_detail',{id:b.id,as_of:b.as_of,expected_revision:b.revision,offset,limit:8}).then(value=>{
      if(!live)return
      if(value.used_minor!==b.used_minor)throw Error('流水有变化，请刷新预算。')
      setDetails(value)
    }).catch(e=>{if(live)fail(e.message)})
    return ()=>{live=false}
  },[api,b,offset,retry])
  const action=(title,method)=><MenuItemButton onSelect={()=>{setMenu(false);manage(method)}}>{title}</MenuItemButton>
  return <article className="budget-page" aria-label="预算详情">
    <header className="budget-detail-nav">
      <Button variant="ghost" aria-label="返回预算列表" title="返回预算列表" onClick={back}><IconChevronLeftOutlineRegular size={18}/></Button>
      <h2 tabIndex={-1} ref={heading}>{b.name}</h2>
      {!b.archived&&<Button variant="ghost" size="sm" aria-label="预算提醒" title="预算提醒" disabled={busy}
        onClick={()=>manage('reminders')}><IconAlarmClockOutlineRegular size={16}/>提醒</Button>}
      <Menu open={menu} onClose={()=>setMenu(false)} portal autoFocus align="end"
        anchor={<Button variant="ghost" disabled={busy} aria-label="更多预算操作" aria-expanded={menu} aria-haspopup="menu" onClick={()=>setMenu(!menu)}><IconEllipsisOutlineRegular size={20}/></Button>}>
        {ask&&<MenuItemButton onSelect={()=>{setMenu(false);ask(budgetAnalysisPrompt(b))}}>AI 分析预算</MenuItemButton>}
        {!b.archived&&action('编辑预算','edit')}
        {action('预算历史','history')}
        {action(b.archived?'恢复预算':'归档预算',b.archived?'restore':'archive')}
      </Menu>
    </header>
    <div className="budget-period-caption">{b.period_start} 至 {b.end} · {budgetScope(b)}{b.archived?' · 已归档':''}</div>
    <section className="budget-balance">
      <span>{meter.over?'超支金额':'剩余预算'}</span>
      <strong data-direction={meter.over?'expense':undefined}>{format(meter.over?b.over_minor:b.remaining_minor)}</strong>
      <div><span>已用 {format(b.used_minor)} / {format(b.available_minor)}</span><b>{shareText(b.ratio_bp)}</b></div>
      <div className="budget-track" aria-hidden="true"><i data-over={meter.over} style={{width:meter.value/100+'%'}}/></div>
    </section>
    <div className="budget-metrics">
      <span>剩余天数<b>{b.days_left} 天</b></span>
      <span>日均可用<b>{format(b.daily_minor)}</b></span>
      <span>期末预测<b>{format(b.forecast_minor)}</b></span>
    </div>
    <div className="budget-panels">
      {details?.daily&&<BudgetTrend budget={b} daily={details.daily}/>}
      <section><h3>消费构成</h3><AllocationList budget={b} inspect={inspect}/></section>
    </div>
    <section className="budget-related">
      <h3>相关流水 {details&&<small>{details.total} 笔</small>}</h3>
      {error?<Notice tone="error" actions={<Button variant="ghost" onClick={()=>refresh(n=>n+1)}>重试</Button>}>{error}</Notice>:
        details?.offset!==offset?<p role="status">正在读取…</p>:<>
          <BudgetEntries data={details} openEntry={openEntry}/>
          {!details.total&&<p className="finance-caption">暂无计入流水</p>}
          {details.total>8&&<div className="finance-pagination">
            <Button size="sm" variant="ghost" disabled={!offset} onClick={()=>page(offset-8)}>上一页</Button>
            <span>{offset/8+1} / {Math.ceil(details.total/8)}</span>
            <Button size="sm" variant="ghost" disabled={offset+8>=details.total} onClick={()=>page(offset+8)}>下一页</Button>
          </div>}
        </>}
    </section>
    {(b.rollover||b.exclude_categories.length>0||b.exclude_projects.length>0)&&<div className="budget-meta">
      {b.rollover&&<span>上期结转 {format(b.carried_minor)}</span>}
      {!!b.exclude_categories.length&&<span>排除分类：{b.exclude_categories.join('、')}</span>}
      {!!b.exclude_projects.length&&<span>排除项目：{b.exclude_projects.join('、')}</span>}
    </div>}
  </article>
}

function BudgetDialog({api,dialog,busy,problem,save,close,openEntry}) {
  const {row:b,action,category}=dialog
  const history=action==='history'
  const [query,setQuery]=useState('')
  const [offset,page]=useState(0)
  const [version,retry]=useState(0)
  const [data,setData]=useState(null), [error,fail]=useState('')
  const request=history||action==='detail'
  useEffect(()=>{
    if (!request) return
    let active=true
    setData(null);fail('')
    const timer=setTimeout(async()=>{
      try{
        const value=await (history?financeCall(api,'budget_history',{id:b.id}):
          financeCall(api,'budget_detail',budgetDetailArgs(b,category,query,offset)))
        if(active)setData(value)
      } catch(e){if(active)fail(e.message)}
    },query?220:0)
    return ()=>{active=false;clearTimeout(timer)}
  },[api,b,category,request,history,query,offset,version])
  const title=({reminders:'预算提醒',detail:category,history:'预算历史',archive:'归档预算',restore:'恢复预算',edit:b.id?'编辑预算':'新增预算'})[action]
  return <Modal open title={title} closeLabel="关闭" onClose={close} className="alcor-editor-dialog budget-dialog">
    {action==='reminders'?<ReminderDialog budget={b} {...{close,save,busy,problem}}/>:
    action==='edit'?<BudgetForm api={api} record={b} currency={b.currency} onClose={close}
      onSave={payload=>save('save_budget',b,payload)} busy={busy} problem={problem}/>:
    request?<div className="budget-dialog-body">
      {history?<h3>{b.name}</h3>:<>
        <div className="budget-lookup"><span>{b.name} · {b.period_start} 至 {b.end}</span>
          <Input aria-label="搜索预算流水" placeholder="搜索名称、商家或备注" value={query}
            icon={<IconSearchOutlineRegular size={16}/>} onChange={e=>{page(0);setQuery(e.target.value)}}/></div>
      </>}
      {error?<Notice tone="error" role="alert" actions={<Button variant="ghost" onClick={()=>retry(n=>n+1)}>重试</Button>}>{error}</Notice>:
        !data?<p role="status">正在读取…</p>:history?<ol className="budget-history">
          {data.map(h=><li key={h.revision}><span>#{h.revision} · {budgetScope(h)}{h.archived?' · 已归档':''}</span>
            <b>{money(h.amount_minor,h.currency)}</b><small>{h.name} · {h.start} 起</small></li>)}
        </ol>:<>
          <div className="budget-spend" role="status"><strong>{query?'匹配计入':'本类计入'} {money(data.amount_minor,b.currency)}</strong>
            <span>{data.total} 笔</span></div>
          <BudgetEntries data={data} openEntry={id=>{close();openEntry(id)}}/>
          {!data.total&&<p>没有匹配的流水</p>}
          {data.total>50&&<div className="finance-pagination">
            <Button size="sm" variant="ghost" disabled={!offset} onClick={()=>page(offset-50)}>上一页</Button>
            <span>{offset/50+1} / {Math.ceil(data.total/50)}</span>
            <Button size="sm" variant="ghost" disabled={offset+50>=data.total} onClick={()=>page(offset+50)}>下一页</Button>
          </div>}
        </>}
    </div>:<div className="budget-dialog-body"><p>{action==='archive'?'归档后保留历史，可随时恢复。':'恢复后按原有周期继续统计。'}</p>
      <strong>{b.name} · {money(b.amount_minor,b.currency)}</strong>
      {problem&&<Notice tone="error" role="alert">{problem}</Notice>}
      <footer><Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button variant="primary" disabled={busy} onClick={()=>save(action==='archive'?'delete_budget':'restore_budget',b)}>确认{action==='archive'?'归档':'恢复'}</Button></footer>
    </div>}
  </Modal>
}

export function Budgets({api,currency,revision,selected,openEntry,onCurrency,pageRef,remembered,children,ask}){
  const [rows,set]=useState(null),[stamp,refresh]=useState(0),[busy,lock]=useState(false)
  const [error,fail]=useState(''),[dialog,show]=useState(null),[archived,toggle]=useState(!!remembered.budgetArchived)
  const [detailId,select]=useState(selected||'')
  const returnTo=useRef(null)
  const detail=rows?.find(b=>b.id===detailId)
  function changeArchive(value) {
    remembered.budgetArchived=value
    toggle(value)
  }
  const scroller=()=>pageRef.current.closest?.('.alcor-desk')??pageRef.current
  function open(b) {
    returnTo.current={id:b.id,top:scroller().scrollTop}
    scroller().scrollTop=0
    select(b.id)
  }
  function back(){
    if(detail)changeArchive(detail.archived)
    select('')
    if(selected)onCurrency(detail?.currency||currency,'')
  }
  useLayoutEffect(()=>{
    if(!rows||detailId||!returnTo.current)return
    const {id,top}=returnTo.current
    returnTo.current=null
    scroller().scrollTop=top
    document.getElementById('finance-budget-'+id)?.querySelector('button')?.focus({preventScroll:true})
  },[rows,detailId,pageRef])
  const pending=useRef(false),last=useRef({})
  useEffect(()=>{
    let live=true
    fail('')
    financeCall(api,'list_budgets',{include_archived:true}).then(data=>{
      if(!live)return
      set(data)
      select(id=>data.some(row=>row.id===id)?id:'')
    }).catch(e=>{if(live)fail(e.message)})
    return ()=>{live=false}
  },[api,revision,stamp,selected])
  const close=()=>{if(!pending.current){show(null);fail('');last.current={}}}
  const manage=(action,row,category)=>{fail('');last.current={};show({action,row,category})}
  async function command(method,row,payload){
    if(pending.current)return
    pending.current=true;lock(true);fail('')
    try{
      const args={...(row.id?{id:row.id,expected_revision:row.revision}:{}),...(payload?{payload}:{})}
      const key=JSON.stringify([method,args])
      if(last.current.key!==key)last.current={key,token:crypto.randomUUID()}
      const saved=await financeCall(api,method,args,last.current.token)
      show(null);last.current={}
      select(saved.archived?'':saved.id)
      changeArchive(false)

      if(!saved.archived)scroller().scrollTop=0
      if(saved.archived&&selected)onCurrency(currency,'')
      else if(saved.currency!==currency&&!saved.archived)onCurrency(saved.currency,saved.id)
      else refresh(n=>n+1)
    }catch(e){fail(e.message)}finally{pending.current=false;lock(false)}
  }
  const visible=rows?.filter(b=>b.archived===archived&&(b.currency===currency||b.id===selected))
  return <section className="finance-budgets">
    {error&&!dialog&&<Notice tone="error" actions={<Button variant="ghost" onClick={()=>refresh(n=>n+1)}>重试</Button>}>{error}</Notice>}
    {detail?<BudgetDetails key={detail.id} budget={detail} api={api} inspect={category=>manage('detail',detail,category)}
      manage={action=>manage(action,detail)} busy={busy} back={back} openEntry={openEntry} ask={ask}/>:<>
    <div className="budget-list">
      {children}
      <div className="budget-heading"><h2>{archived?'已归档':'本期预算'}</h2><div className="alcor-actions">
        <Button variant="ghost" size="sm" onClick={()=>{changeArchive(!archived)}}>{archived?'返回本期':'查看归档'}</Button>
        {!archived&&<Button variant="primary" onClick={()=>manage('edit',{currency})}><IconPlusOutlineRegular size={16}/>新增预算</Button>}</div></div>
      {!visible&&!error&&<Notice role="status">正在读取预算…</Notice>}
      {!visible?.length&&visible&&<p className="alcor-muted">{archived?'暂无已归档预算':'还没有 '+currency+' 预算'}</p>}
      {visible?.map(b=>{
        const meter=budgetMeter(b)
        const remaining=money(meter.over?b.over_minor:b.remaining_minor,b.currency)
        return <article key={b.id} id={'finance-budget-'+b.id}>
          <button type="button" className="alcor-bill-card budget-overview" onClick={()=>open(b)}
            aria-label={b.name+'预算详情，'+budgetScope(b)+'，已用 '+money(b.used_minor,b.currency)+'，'+meter.label}>
            <span className="budget-card-heading">
              <strong>{b.name}</strong>
              <small>{budgetScope(b)}</small>
              <IconChevronRightOutlineRegular size={16} aria-hidden="true"/>
            </span>
            <span className="budget-card-progress" aria-hidden="true">
              <span className="budget-track"><i data-over={meter.over} style={{width:meter.value/100+'%'}}/></span>
              <b data-direction={meter.over?'expense':undefined}>{shareText(b.ratio_bp)}</b>
            </span>
            <span className="budget-card-amounts">
              <span>已用 {money(b.used_minor,b.currency)} / {money(b.available_minor,b.currency)}</span>
              <strong data-direction={meter.over?'expense':undefined}>{meter.over?'超支 ':'剩余 '}{remaining}</strong>
            </span>
          </button>
        </article>
      })}
    </div>
    </>}
    {dialog&&<BudgetDialog {...{api,dialog,busy,problem:error,save:command,close,openEntry}}/>}
  </section>
}
