import React, { useEffect, useRef, useState } from 'react'
import { AppHeader } from './app-header.jsx'
import { Button, Checkbox, Input, IconSettingsOutlineMedium, IconChevronRightOutlineRegular, IconChevronLeftOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Field } from '../../dsh-alcor-plugin-information/src/field.jsx'
import { Notice } from './notice.jsx'
import { formatMinor, currencies } from '../../dsh-alcor-organizer/src/records.js'
import { amountMinor, billKinds, financeCall, labels, money } from './bill-view.js'
import { localDate } from './presentation.js'

const tabs = {account:'账户',category:'分类',rule:'分类规则',tag:'标签与项目',loan:'借贷',reimbursement:'报销',subscription:'订阅',anomaly:'异常与退款',summary:'简报'}
const accountKinds = {wechat:'微信',alipay:'支付宝',bank:'银行卡',credit:'信用卡',campus:'校园卡',cash:'现金',custom:'自定义'}
const periods = {weekly:'每周',monthly:'每月',quarterly:'每季度',yearly:'每年',custom:'自定义'}
const states = {active:'生效中',trial:'试用中',paused:'已暂停',cancelled:'已取消'}
const directions = {expense:'支出',income:'收入'}
const zones = ()=>({timezone:Intl.DateTimeFormat().resolvedOptions().timeZone})
const options = rows=>Object.fromEntries(rows.map(row=>[row.id,row.name]))
const units = Object.fromEntries(Object.keys(currencies).map(code=>[code,code]))
const amount = (n,c)=>formatMinor(BigInt(n??0),c)
const revision = row=>row.id ? {id:row.id,expected_revision:row.revision} : {}
const sign = (value,currency)=>!value || /^-?0+(\.0+)?$/.test(value) ? 0 : (value.startsWith('-')?-1:1)*amountMinor(value.replace(/^-/,'') ,currency)
const instant = stamp=>new Date(stamp).toISOString()
const clock = ()=>localDate()+'T'+new Date().toTimeString().slice(0,5)
const actionNames = {transfer:'记录转账',adjust:'调整余额',merge:'合并分类',settle:'登记结算',reminder:'关联提醒',obligation:'管理期限与凭证',confirm:'确认操作',history:'订阅历史',candidate:'确认订阅'}
const linkLabel = {todo:'未完成',completed:'已完成',scheduled:'已加入日程',unavailable:'原记录不可用',uncertain:'待核对',cancelled:'已取消'}

async function loadTab(api,tab,offset,initial) {
  const call=(method,args)=>financeCall(api,method,args)
  const links=async kind=>(await call('finance_links',{kind})).items.filter(row=>row.current!==false)
  if (tab==='account') return {accounts:await call('list_accounts',{include_archived:true})}
  if (tab==='category' || tab==='rule') return {categories:await call('list_categories'), rules:tab==='rule'?await call('list_category_rules'):[]}
  if (tab==='tag') return call('organization_summary')
  if (tab==='loan'||tab==='reimbursement') {
    const kinds=tab==='loan'?['lend','borrow']:['advance']
    const pages=await Promise.all(kinds.map(kind=>call('list_obligations',{kind,offset,limit:40})))
    const rows=pages.flatMap(p=>p.items)
    if (initial?.id && !rows.some(r=>r.id===initial.id)) rows.unshift(await call('get_obligation',{id:initial.id}))
    return {links:await links(tab),rows,more:pages.some(p=>p.total>offset+40),accounts:await call('list_accounts')}
  }
  if (tab==='subscription') {
    const [subscriptionsAll,candidates]=await Promise.all([call('list_subscriptions',{...zones(),include_archived:true}),call('subscription_candidates',zones())])
    const amounts=new Map()
    for(const row of subscriptionsAll.filter(s=>!s.archived&&['trial','active'].includes(s.status))){
      const total=amounts.get(row.currency)??{currency:row.currency,monthly_minor:0n,yearly_minor:0n}
      total.monthly_minor+=BigInt(row.monthly_minor)
      total.yearly_minor+=BigInt(row.yearly_minor)
      amounts.set(row.currency,total)
    }
    return {subscriptionsAll,candidates,totals:[...amounts.values()],links:await links(tab)}
  }
  if (tab==='anomaly') {
    const report=await call('financial_insights',{...zones(),include_reviewed:true,alert_limit:40,alert_offset:offset})
    if(initial?.kind==='refund'&&!report.alerts.some(a=>a.target_id===initial.id)){
      const row=await call('get_ledger',{id:initial.id})
      if(row)report.alerts.unshift({id:row.id,target_id:row.id,kind:'refund',title:row.name,reason:'退款流水',entry_ids:[row.id],currency:row.currency,amount_minor:row.amount_minor})
    }
    return {...report,more:report.alert_total>offset+40,links:await links('refund')}
  }
  if (tab==='summary') return call('finance_links',{kind:'summary'})
  return {}
}

function reminderTime(row) {
  const now=new Date()
  const date=(row.next_due||row.due_on||localDate(now))+'T09:00'
  if (new Date(date)>now) return date
  // Local calendar arithmetic handles midnight and DST. Only fill the draft.
  now.setHours(now.getHours()+1,0,0,0)
  return localDate(now)+'T'+now.toTimeString().slice(0,5)
}

function formDefaults(type,row,currency) {
  const code=row.currency||currency
  const match=row.match||{}
  return {...row,currency:code,entry_type:row.entry_type||'expense',kind:row.kind||(type==='account'?'bank':type==='loan'?'lend':'advance'),
    enabled:row.enabled??true,priority:row.priority??1,sort_order:row.sort_order??100,color:row.color||'#597CA8',
    amount:type==='settle'?amount(row.remaining_minor,code):type==='adjust'||type==='transfer'?'':row.amount_minor?amount(row.amount_minor,code):'',
    opening:amount(row.opening_minor,code),time:clock(),domain:'tasks',when:type==='reminder'?reminderTime(row):'',
    proof:(row.proof_refs||[]).join('，'),period:row.period||'monthly',status:row.status||'active',start:row.start||localDate(),
    reminder_days:row.reminder_days??3,interval_days:row.interval_days??30,merchant:row.merchant||'',
    ruleCurrency:match.currency||'',ruleKind:match.kind||'',direction:match.entry_type||'',keyword:match.keyword||'',
    shop:match.merchant||'',channel:match.channel||'',min:match.min_minor!=null?amount(match.min_minor,match.currency):'',
    max:match.max_minor!=null?amount(match.max_minor,match.currency):''}
}

function command(type,row,d) {
  const c=d.currency
  const name=d.name?.trim()
  if(type==='account') {
    const patch={name,kind:d.kind,opening_minor:sign(d.opening,c),complete:!!d.complete}
    return row.id ? ['update_account',{id:row.id,patch,expectedRevision:row.revision}] : ['create_account',{...patch,currency:c}]
  }
  if(type==='transfer') return ['transfer_funds',{account_id:row.id,to_account_id:d.to,amount_minor:amountMinor(d.amount,c),occurred_at:instant(d.time)}]
  if(type==='adjust') return ['adjust_balance',{account_id:row.id,delta_minor:sign(d.amount,c),occurred_at:instant(d.time),note:d.note||''}]
  if(type==='category') return ['save_category',{...revision(row),name,entry_type:d.entry_type,parent_id:d.parent_id||null,
    color:d.color,icon:d.icon||'tag',hidden:!!d.hidden,sort_order:Number(d.sort_order)}]
  if(type==='merge') return ['merge_category',{...revision(row),target_id:d.to}]
  if(type==='rule') {
    const match={merchant:d.shop,keyword:d.keyword,channel:d.channel,kind:d.ruleKind,entry_type:d.direction,currency:d.ruleCurrency}
    for(const key in match) if(!match[key])delete match[key]
    if((d.min||d.max)&&!d.ruleCurrency)throw Error('金额条件需要指定币种。')
    if(d.min)match.min_minor=sign(d.min,d.ruleCurrency)
    if(d.max)match.max_minor=sign(d.max,d.ruleCurrency)
    return ['save_category_rule',{...revision(row),category:d.category,match,enabled:!!d.enabled,priority:Number(d.priority)}]
  }
  if(type==='settle') return ['settle_obligation',{id:row.id,expectedRevision:row.revision,amount_minor:amountMinor(d.amount,c),occurred_at:instant(d.time),account_id:d.account_id||null,note:d.note||''}]
  if(type==='obligation')return ['save_obligation',{id:row.id,expectedRevision:row.revision,patch:{due_on:d.due_on||null,proof_refs:labels(d.proof)}}]
  if(type==='reminder'){
    if (!(new Date(d.when)>new Date())) throw Error('请选择未来的提醒时间。')
    return ['link_finance_reminder',{kind:row.linkKind,id:row.id,domain:d.domain,when:instant(d.when)}]
  }
  if(type==='subscription'||type==='candidate') {
    const payload={name,merchant:d.merchant,amount_minor:amountMinor(d.amount,c),currency:c,period:d.period,start:d.start,status:d.status,
      trial_end:d.status==='trial'?d.trial_end:null,reminder_days:Number(d.reminder_days),interval_days:d.period==='custom'?Number(d.interval_days):null}
    if(type==='candidate')return ['review_candidate',{id:row.id,decision:'confirm',payload,...zones()}]
    return ['save_subscription',{...revision(row),payload}]
  }
  if(type==='summary')return ['set_finance_briefing',{period:d.period,currency:c}]
  if(type==='loan'||type==='reimbursement') return ['create_ledger',{name,kind:d.kind,counterparty:d.counterparty||'',account_id:d.account_id||null,
    currency:c,amount_minor:amountMinor(d.amount,c),occurred_at:instant(d.time),entry_type:d.kind==='borrow'?'income':'expense',status:'posted'}]
  throw Error('未知操作')
}

function Editor({form,data,currency,busy,back,save}) {
  const {type,row}=form
  const [d,set]=useState(()=>formDefaults(type,row,currency))
  const change=(key,value)=>set(current=>({...current,[key]:value,...(key==='entry_type'?{parent_id:''}:{}),...(key==='currency'?{account_id:''}:{})}))
  const input=(key,label,type='text',required=false)=><Field label={label}><Input aria-label={label} type={type} required={required} value={d[key]??''} onChange={e=>change(key,e.target.value)}/></Field>
  const select=(key,label,list,empty)=><Field label={label}><select value={d[key]??''} required={!empty} onChange={e=>change(key,e.target.value)}>
    <option value="" disabled={!empty}>{empty||'请选择'}</option>
    {Object.entries(list).map(([v,name])=><option key={v} value={v}>{name}</option>)}
  </select></Field>
  const check=(key,label)=><Checkbox label={label} checked={!!d[key]} onChange={v=>change(key,v)}/>
  const moneyField=input('amount',type==='adjust'?'调账金额（可填负数）':'金额 '+d.currency,'text',true)
  const date=input('time','发生时间','datetime-local',true)
  const accounts=(data.accounts||[]).filter(a=>!a.archived&&a.currency===d.currency&&a.id!==row.id)
  const account=select('account_id','账户',options(accounts),'不指定')
  const title=actionNames[type]||((row.id?'编辑':'新增')+tabs[type])
  return <form className="alcor-finance-editor" onSubmit={e=>{e.preventDefault();save(()=>form.command||command(type,row,d))}}>
    <div className="alcor-finance-section-heading"><Button variant="ghost" type="button" disabled={busy} onClick={back}><IconChevronLeftOutlineRegular size={16}/>返回</Button><h3>{type==='summary'?'财务摘要':title}</h3></div>
    <fieldset disabled={busy}>
      {form.command && <p>{form.description}</p>}
      {['account','category','subscription','candidate','loan','reimbursement'].includes(type)&&input('name','名称','text',true)}
      {['account','subscription','candidate','loan','reimbursement','summary'].includes(type)&&(!row.id||type!=='account')&&select('currency','币种',units)}
      {type==='account'&&<>{select('kind','类型',accountKinds)}{input('opening','期初余额')}{check('complete','记录完整，显示账面余额')}</>}
      {type==='transfer'&&<>{select('to','转入账户',options(accounts))}{moneyField}{date}<p>只登记账面转账，不会转出真实资金。</p></>}
      {type==='adjust'&&<>{moneyField}{date}{input('note','备注')}</>}
      {type==='category'&&<>{!row.id&&select('entry_type','收支方向',directions)}
        {select('parent_id','上级分类',options(data.categories.filter(x=>x.entry_type===d.entry_type&&!x.parent_id&&x.id!==row.id)),'一级分类')}
        {input('sort_order','排序','number',true)}{input('color','颜色','color')}{input('icon','图标')}{check('hidden','隐藏分类')}</>}
      {type==='merge'&&select('to','合并到',Object.fromEntries(data.categories.filter(x=>x.entry_type===row.entry_type&&x.id!==row.id&&x.parent_id!==row.id).map(x=>[x.id,x.path])))}
      {type==='rule'&&<>{select('category','目标分类',Object.fromEntries(data.categories.filter(x=>!d.direction||x.entry_type===d.direction).map(x=>[x.path,x.path])))}
        {input('priority','优先级','number',true)}{input('shop','商家包含')}{input('keyword','名称包含')}{input('channel','支付渠道')}
        {select('direction','收支方向',directions,'不限')}{select('ruleKind','交易类型',billKinds,'不限')}{select('ruleCurrency','币种',units,'不限')}
        {input('min','金额下限')}{input('max','金额上限')}{check('enabled','启用规则')}</>}
      {(type==='loan'||type==='reimbursement')&&<>{type==='loan'&&select('kind','方向',{lend:'借出',borrow:'借入'})}{input('counterparty','往来对象')}{moneyField}{account}{date}</>}
      {type==='settle'&&<>{moneyField}{account}{date}{input('note','备注')}<p>保存会新增一笔已入账的结算流水。</p></>}
      {type==='obligation'&&<>{input('due_on','到期日','date')}{input('proof','凭证编号（逗号分隔）')}</>}
      {type==='reminder'&&<>{select('domain','添加到',{tasks:'事务',calendar:'日程'})}{input('when','提醒时间','datetime-local',true)}
        <p>保存后将创建一条{d.domain==='tasks'?'事务':'日程'}，不包含金额或对方信息。完成提醒不会自动入账。</p></>}
      {['subscription','candidate'].includes(type)&&<>{moneyField}{input('merchant','商家')}{select('period','周期',periods)}
        {d.period==='custom'&&input('interval_days','间隔天数','number',true)}{input('start','开始日期','date',true)}
        {select('status','状态',states)}{d.status==='trial'&&input('trial_end','试用截止','date',true)}{input('reminder_days','提前提醒天数','number',true)}</>}
      {type==='summary'&&<>{select('period','收录周期',{off:'不收录',weekly:'上一完整周',monthly:'上一完整月'})}
        <p>需在简报来源开启账单。仅随简报生成；如需定时，请使用 DSH 自动化。</p></>}
    </fieldset>
    <footer><Button variant="outline" type="button" disabled={busy} onClick={back}>取消</Button>
      <Button variant="primary" type="submit" disabled={busy}>{busy?'正在保存…':form.command?'确认':'保存'}</Button></footer>
  </form>
}

function Line({id,title,sub,children,selected,amount,extra,child}) {
  const ref = useRef(null)
  const [expanded,toggle] = useState(false)
  useEffect(()=>{ if(selected)ref.current?.scrollIntoView({block:'nearest'}) },[selected,id])
  return <li ref={ref} data-selected={selected||undefined} data-child={child||undefined} data-compact={!!extra||undefined}>
    <div className="alcor-finance-label"><strong>{title}</strong>{sub&&<small>{sub}</small>}</div>
    {amount&&<b>{amount}</b>}
    {(children||extra)&&<div className="alcor-finance-actions">{children}
      {extra&&<Button type="button" size="sm" variant="ghost" aria-expanded={expanded} onClick={()=>toggle(!expanded)}>
        {expanded?'收起':'更多'}<IconChevronRightOutlineRegular size={14} aria-hidden="true"/>
      </Button>}
    </div>}
    {expanded&&extra&&<div className="alcor-finance-actions alcor-finance-extra">{extra}</div>}
  </li>
}

function LinkActions({row,kind,open,busy,data}) {
  const links=data.links.filter(x=>x.id===row.id)
  if(links.length)return links.map(link=><small key={link.domain}>{link.domain==='calendar'?'日程':'事务'} · {linkLabel[link.status]||'待核对'}</small>)
  return <Button variant="ghost" size="sm" disabled={busy} onClick={()=>open('reminder',{...row,linkKind:kind})}>关联提醒</Button>
}

function ManagementBody({data,tab,open,drill,edit,initial,busy,offset,page,search,inspect}) {
  const button=(label,action,disabled=false)=><Button type="button" size="sm" variant="ghost" disabled={busy||disabled} onClick={action}>{label}</Button>
  const confirm=(label,description,method,args)=>button(label,()=>open('confirm',{}, {description,command:[method,args]}))
  const match=(...words)=>!search || words.join(' ').toLowerCase().includes(search.trim().toLowerCase())
  const link=(row,kind)=><LinkActions {...{row,kind,open,busy,data}}/>
  const detail=id=>button('查看流水',()=>edit({id}))
  const list=(items,empty='暂无记录')=>items.length ? <ul className="alcor-finance-lines">{items}</ul> : <p className="alcor-finance-empty">{search?'没有匹配项':empty}</p>
  if(tab==='account')return list(data.accounts.filter(r=>match(r.name,accountKinds[r.kind],r.currency)).map(r=>
    <Line key={r.id} id={r.id} selected={r.id===initial?.id} title={r.name} sub={[accountKinds[r.kind],r.archived?'已归档':r.complete?'账面余额':'估算余额',r.entry_count+' 笔'].join(' · ')} amount={money(r.balance_minor,r.currency)}>
      {button('流水',()=>drill({account_id:r.id,currency:r.currency}))}
      {!r.archived&&<>{button('转账',()=>open('transfer',r),!data.accounts.some(a=>a.currency===r.currency&&!a.archived&&a.id!==r.id))}
        {button('调账',()=>open('adjust',r))}{button('编辑',()=>open(tab,r))}</>}
      {confirm(r.archived?'恢复':'归档',r.name+' · '+(r.archived?'恢复账户':'归档后保留历史流水'),'update_account',{id:r.id,expectedRevision:r.revision,patch:{archived:!r.archived}})}
    </Line>),'尚未添加账户')
  if(tab==='category'){
    const rows=data.categories.filter(r=>match(r.path))
    if(!rows.length)return list([])
    return Object.entries(directions).map(([kind,label])=>{
      const group=rows.filter(r=>r.entry_type===kind)
      return group.length>0&&<section key={kind} aria-label={label+'分类'}>
        <h3>{label}</h3>
        {list(group.map(r=><Line key={r.id} id={r.id} child={!!r.parent_id&&!search.trim()}
          title={<><i style={{background:r.color}}/>{search.trim()?r.path:r.name}</>}
          sub={r.hidden?'已隐藏':''}
          extra={<>
            {button('流水',()=>drill({category:r.path,entry_type:r.entry_type}))}
            {button('合并',()=>open('merge',r))}
            {confirm('删除','删除分类「'+r.path+'」？如有引用，请先合并到其他分类。','delete_category',revision(r))}
          </>}>
          {button('编辑',()=>open(tab,r))}
        </Line>))}
      </section>
    })
  }
  if(tab==='rule')return list(data.rules.filter(r=>match(r.category,...Object.values(r.match))).map(r=>{
    const m=r.match
    const criteria=[m.merchant&&'商家：'+m.merchant,m.keyword&&'名称：'+m.keyword,m.channel,billKinds[m.kind],directions[m.entry_type],
      m.currency,m.min_minor!=null&&'≥ '+money(m.min_minor,m.currency),m.max_minor!=null&&'≤ '+money(m.max_minor,m.currency)]
    return <Line key={r.id} id={r.id} title={r.category+' · 优先级 '+r.priority} sub={criteria.filter(Boolean).join(' · ')}>
      {confirm(r.enabled?'停用':'启用',(r.enabled?'停用':'启用')+'这条规则？','save_category_rule',{...revision(r),enabled:!r.enabled})}
      {button('编辑',()=>open(tab,r))}
      {confirm('删除','删除此规则？已分类的流水保持不变。','delete_category_rule',revision(r))}
    </Line>
  }),'尚未建立分类规则')
  if(tab==='tag')return [['tag','标签',data.tags],['project','项目',data.projects]].map(([key,title,rows])=><section key={key}>
    <h3>{title}</h3>{list(rows.filter(r=>match(r[key])).map(r=><Line key={r[key]+r.currency} title={r[key]} sub={'收入 '+money(r.income_minor,r.currency)+' · 支出 '+money(r.expense_minor,r.currency)}>
      {button('查看流水',()=>drill({[key]:r[key],currency:r.currency}))}</Line>),'在流水编辑中添加'+title)}
  </section>)
  if(tab==='loan'||tab==='reimbursement')return <>
    {list(data.rows.filter(r=>match(r.name,r.counterparty)).map(r=>
      <Line key={r.id} id={r.id} selected={r.id===initial?.id} title={r.name}
        amount={r.state==='settled'?'已结清':'未结 '+money(r.remaining_minor,r.currency)}
        sub={[tab==='loan'&&billKinds[r.kind],r.counterparty!==r.name&&r.counterparty,r.overdue&&'已逾期',r.due_on,
          '已结 '+money(r.settled_minor,r.currency)+' / '+money(r.amount_minor,r.currency)].filter(Boolean).join(' · ')}
        extra={<>
          {detail(r.entry_id)}
          {button('期限与凭证',()=>open('obligation',r))}
          {r.state!=='settled'&&<>{link(r,tab)}{button('结算记录',()=>inspect('get_obligation',r.id))}</>}
        </>}>
        {r.state==='settled'?button('结算记录',()=>inspect('get_obligation',r.id)):button('登记结算',()=>open('settle',r))}
      </Line>))}
    {(offset>0||data.more)&&<div className="alcor-finance-actions">{button('上一页',()=>page(offset-40),offset===0)}{button('下一页',()=>page(offset+40),!data.more)}</div>}
  </>
  if(tab==='subscription')return <>
    {data.totals.map(t=><p className="alcor-muted" key={t.currency}>预计每月 {money(t.monthly_minor,t.currency)} · 每年 {money(t.yearly_minor,t.currency)}</p>)}
    {list(data.subscriptionsAll.filter(r=>match(r.name,r.merchant)).map(r=>
      <Line key={r.id} id={r.id} selected={r.id===initial?.id} title={r.name} amount={money(r.amount_minor,r.currency)}
        sub={[r.merchant!==r.name&&r.merchant,r.archived?'已归档':states[r.status],periods[r.period],r.next_due&&!r.archived&&'预计 '+r.next_due].filter(Boolean).join(' · ')}>
        {!r.archived&&r.next_due&&link(r,'subscription')}
        {!r.archived&&button('编辑',()=>open(tab,r))}
        {button('历史',()=>inspect('subscription_history',r.id))}
        {confirm(r.archived?'恢复':'归档',r.name+' · 仅改变本地记录，不会更改实际订阅。',r.archived?'restore_subscription':'delete_subscription',revision(r))}
      </Line>),'还没有订阅')}
    {!!data.candidates.length&&<section><h3>可能的订阅</h3>
      {list(data.candidates.filter(r=>match(r.name,r.merchant)).map(r=>
        <Line key={r.id} title={r.name} sub={periods[r.period]+' · '+r.entry_ids.length+' 笔相似支出'} amount={money(r.amount_minor,r.currency)}>
          {detail(r.entry_ids.at(-1))}
          {confirm('忽略','忽略此候选，不会修改原流水。','review_candidate',{id:r.id,decision:'ignore',...zones()})}
          {button('确认订阅',()=>open('candidate',r))}
        </Line>))}
    </section>}
  </>
  if(tab==='anomaly')return <>{list(data.alerts.filter(r=>match(r.title,r.reason)).map(r=>{
    const ids=r.entry_ids||[]
    const inspectEntries=r.kind==='refund'?detail(r.id):ids.length===1?detail(ids[0]):ids.length>1&&
      button('关联流水',()=>open('history',{title:r.title,entries:ids.map(id=>({id}))}))
    const review=(decision,label)=>confirm(label,r.title+' · '+label+'？','review_alert',{id:r.id,decision,...zones()})
    const mark=r.decision?review('reset','恢复提示'):review('reviewed','已核对')
    const reminder=r.kind==='pending_refund'&&r.target_id&&link({...r,id:r.target_id},'refund')
    const secondary=r.kind!=='refund'&&(inspectEntries||reminder||!r.decision)&&<>
      {inspectEntries&&mark}{reminder}
      {!r.decision&&<>{review('ignore','忽略')}{review('mute','不再提示')}</>}
    </>
    return <Line key={r.id} id={r.id} selected={r.id===initial?.id||r.target_id===initial?.id} title={r.title}
      sub={[r.date,r.reason,{reviewed:'已核对',ignore:'已忽略',mute:'已静音'}[r.decision]].filter(Boolean).join(' · ')}
      amount={r.amount_minor!=null&&money(r.amount_minor,r.currency)} extra={secondary}>
      {inspectEntries||mark}
    </Line>
  }),'没有需要核对的异常')}
    {(offset>0||data.more)&&<div className="alcor-finance-actions">{button('上一页',()=>page(offset-40),offset===0)}{button('下一页',()=>page(offset+40),!data.more)}</div>}
  </>
  if(tab==='summary'){
    const [start,end,currency]=(initial?.kind==='summary'?initial.id:'').split(':')
    return <ul className="alcor-finance-lines"><Line title="财务摘要" sub={{weekly:'每周',monthly:'每月',off:'关闭'}[data.preferences.period]+' · '+data.preferences.currency}>
    {button('设置',()=>open('summary',data.preferences))}
    </Line>
    {start&&end&&currency&&<Line title={start+' 至 '+end} sub={currency}>{button('查看流水',()=>drill({start,end,currency}))}</Line>}
    </ul>
  }
}

export function BillManagement({api,open,onClose,onChanged,drill,edit,currency='CNY',initial}) {
  const [tab,select]=useState(initial?.kind==='refund'?'anomaly':Object.hasOwn(tabs,initial?.kind)?initial.kind:'account')
  const [form,setForm]=useState(null), [search,find]=useState(''), [offset,page]=useState(0)
  const [data,setData]=useState(null), [error,fail]=useState(''), [busy,lock]=useState(false)
  const [version,refresh]=useState(0), [notice,announce]=useState(null)
  const pending=useRef(false)
  const activeTab=useRef(null)
  useEffect(()=>{
    const button=activeTab.current
    if(!open||!button)return
    const reveal=()=>button.scrollIntoView({block:'nearest',inline:'nearest'})
    reveal()
    const observer=new ResizeObserver(reveal)
    observer.observe(button.parentElement)
    return ()=>observer.disconnect()
  },[open,tab])
  function change(tab) {
    if(pending.current)return
    last.current={}
    select(tab);page(0);find('');setForm(null);fail('');announce(null)
  }
  useEffect(()=>{
    let alive=true
    fail('');setData(null)
    loadTab(api,tab,offset,initial).then(value=>{if(alive)setData({tab,value})}).catch(e=>{if(alive)fail(e.message)})
    return ()=>{alive=false}
  },[api,tab,offset,version,initial?.id])
  const show=(type,row={},extra={})=>{fail('');announce(null);setForm({type,row,...extra})}
  const back=()=>{setForm(null);fail('');last.current={}}
  async function inspect(method,id){
    if(pending.current)return
    pending.current=true;lock(true)
    try{
      const result=await financeCall(api,method,{id})
      show('history',method==='subscription_history'?{title:'订阅历史',versions:result}:{title:'结算记录',entries:result.settlements})
    }catch(error){fail(error.message)}finally{pending.current=false;lock(false)}
  }
  const last=useRef({})
  async function save(build) {
    if(pending.current)return
    pending.current=true;lock(true);fail('')
    try {
      const [method,args]=build()
      const key=JSON.stringify([method,args])
      if(last.current.key!==key)last.current={key,token:crypto.randomUUID()}
      const result=await financeCall(api,method,args,last.current.token)
      last.current={};setForm(null);announce({text:'已保存',undo:result?.change_id})
      refresh(n=>n+1);onChanged()
    }catch(e){fail(e.message)}finally{pending.current=false;lock(false)}
  }
  const value=data?.tab===tab?data.value:null
  const canAdd=['account','category','rule','loan','reimbursement','subscription'].includes(tab)
  return <section className="finance-settings-page" aria-label="账单设置">
    <AppHeader title="账单设置" icon={IconSettingsOutlineMedium} back={
      <Button variant="ghost" disabled={busy} aria-label="返回账单" title="返回账单" onClick={onClose}><IconChevronLeftOutlineRegular size={18}/></Button>
    }/>
    <div className="alcor-finance-management">
      <nav aria-label="账单管理">{Object.entries(tabs).map(([k,label])=><button type="button" key={k} ref={tab===k?activeTab:null} aria-current={tab===k?'page':undefined} disabled={busy} onClick={()=>change(k)}>{label}</button>)}</nav>
      <section className="alcor-finance-main" aria-label={tabs[tab]} aria-busy={busy}>
        {error&&<Notice tone="error" role="alert">{error}</Notice>}
        {notice&&<Notice tone="success" role="status">{notice.text}{notice.undo&&<Button variant="ghost" size="sm" disabled={busy} onClick={()=>save(()=>['undo_organization_change',{change_id:notice.undo}])}>撤销</Button>}</Notice>}
        {form?.type==='history'?<>
          <div className="alcor-finance-section-heading"><Button variant="ghost" onClick={back}><IconChevronLeftOutlineRegular size={16}/>返回</Button><h3>{form.row.title}</h3></div>
          <ul className="alcor-finance-lines">
            {form.row.versions?.map(r=><Line key={r.revision} title={'#'+r.revision+' · '+r.name} amount={money(r.amount_minor,r.currency)} sub={r.start+' · '+periods[r.period]+' · '+(r.archived?'已归档':states[r.status])}/>)}
            {form.row.entries?.map((r,i)=><Line key={r.id} title={r.name||'流水 '+(i+1)} amount={r.currency&&money(r.amount_minor,r.currency)} sub={r.occurred_at?.slice(0,10)}><Button variant="ghost" onClick={()=>edit(r)}>查看<IconChevronRightOutlineRegular size={16}/></Button></Line>)}
          </ul>{form.row.entries?.length===0&&<p className="alcor-finance-empty">暂无结算记录</p>}
        </>:form?<Editor {...{form,data:value,currency,busy,back,save}}/>:<>
          <div className="alcor-finance-section-heading">
            {tab!=='summary'&&<Input aria-label={'搜索'+tabs[tab]} placeholder={'搜索'+tabs[tab]} value={search} onChange={e=>find(e.target.value)}/>}
            <Button variant="ghost" aria-label="刷新管理列表" disabled={busy} onClick={()=>refresh(n=>n+1)}><IconRefreshOutlineRegular size={16}/></Button>
            {canAdd&&<Button variant="primary" disabled={!value||busy} onClick={()=>show(tab)}>新增{tabs[tab]}</Button>}
          </div>
          {value?<ManagementBody {...{api,currency,data:value,tab,open:show,drill,edit,initial,busy,version,offset,page,search,inspect}}/>:!error&&<p role="status">正在读取…</p>}
        </>}
      </section>
    </div>
  </section>
}
