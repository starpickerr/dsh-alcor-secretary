import { readingEvents, eventDeadline, readingLinks, alertPresentation } from './briefing-reading.js'
import {openFinance} from './finance-links.js'
import { Notice } from './notice.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { Button, Checkbox, IconChevronRightOutlineRegular, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import { sourceName, visibleBriefingDetail } from './briefing-source-selection.js'

export const markdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制', toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消换行' } }, footnotes: '脚注' }
const preview = text => <MarkdownText text={text || ''} streaming={false} labels={markdownLabels} />
const counts = { candidate: '候选信息', selected: '精选信息', filtered: '过滤信息' }
const webLink = url => /^https?:\/\//i.test(url)

// Keep references, lists and code in one Markdown document unless the model
// explicitly ended the issue with the optional secondary-news section.
export function splitEdition(body) {
  const lines = body.split('\n')
  let fence = '', cut = -1
  lines.forEach((line,index) => {
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().slice(fence.length).split(fence[0]).join('')) fence = ''
      return
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] || ''
    if (/^#{1,2}\s/.test(line)) cut = /^##\s+其他动态\s*$/.test(line) ? index : -1
  })
  const more = cut > 0 ? lines.slice(cut+1).join('\n').trim() : ''
  return more ? { main:lines.slice(0,cut).join('\n').trim(), more } : { main:body, more:'' }
}

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('')
}

// Compare source facts, not model prose, ranking, or regenerated item IDs.
export function editionSnapshot(items, profile) {
  return Promise.all(items.map(row => {
    const meta = row.payload || {}
    const identity = [profile,row.source,row.account_id,meta.entity_id || row.thread_id || row.source_id || row.source_item_id || row.id]
    const members = (meta._briefing_members || []).map(m => [m.id,m.title,m.occurred_at]).sort()
    return Promise.all([hash(identity),hash([identity,row.title,row.snippet,row.occurred_at,meta.source_updated_at,
      meta.due_at,meta.start_at,meta.end_at,meta.status,members])])
  }))
}

export function changesSinceRead(previous, latest) {
  if (!Array.isArray(previous)) return []
  const before = new Map(previous)
  return latest.flatMap(([id,signature],index) => before.get(id) === signature ? [] :
    [{ index,kind:before.has(id) ? 'updated' : 'new' }])
}

const sessionMarkers = new Map()
function useReadChanges(node, report, items, enabled) {
  const [updates, setUpdates] = useState([])
  useEffect(() => {
    if (!enabled || !node.current || !globalThis.crypto?.subtle || !globalThis.IntersectionObserver) return
    const profile = globalThis.__ALCOR_BRIEFING_PROFILE__
    let disposed = false, inView = false, timer, commit
    function schedule() {
      clearTimeout(timer)
      if (commit && inView && document.visibilityState === 'visible') timer = setTimeout(commit, 1200)
    }
    const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; schedule() })
    observer.observe(node.current)
    document.addEventListener('visibilitychange',schedule)
    async function compare() {
      const key = 'alcor:edition:'+await hash([profile,report.id])
      const current = await editionSnapshot(items,profile)
      if (disposed) return
      let previous = sessionMarkers.get(key)
      try { if (profile) previous = JSON.parse(localStorage.getItem(key)) || previous } catch { /* Session only. */ }
      setUpdates(changesSinceRead(previous,current))
      commit = () => {
        if (disposed || !inView || document.visibilityState !== 'visible') return
        sessionMarkers.set(key,current)
        try { if (profile) localStorage.setItem(key,JSON.stringify(current)) } catch { /* Quota or disabled storage. */ }
        commit = null
      }
      schedule()
    }
    compare().catch(() => {}) // An unavailable or malformed marker must never block reading.
    return () => {
      disposed = true
      observer.disconnect()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',schedule)
    }
  }, [enabled,report.id,report.generated_at])
  return updates
}

function EditionSummary({ children }) {
  return <summary><span>{children}</span><IconChevronRightOutlineRegular aria-hidden="true" size={16} /></summary>
}

function SourceEvidence({ detail, sources, showTime }) {
  const [filter,setFilter] = useState(null)
  const snapshots = detail.mail || []
  const windows = Object.entries(detail.briefing.source_windows || {})
  const types = [...new Set([...snapshots.map(row => row.source), ...windows.map(([,row]) => row.source)].filter(Boolean))]
  const name = source => source === 'email' ? '邮箱' : sourceName(sources.find(row=>row.source===source) || {source})
  const filtered = filter && snapshots.filter(row => row.source===filter.source && (filter.category==='candidate' || row.category===filter.category))
  return <>
    {types.map(source => {
      const rows = snapshots.filter(row => row.source === source)
      return <section key={source} className="alcor-briefing-source-group">
        <div className="alcor-briefing-source-window"><h3>{name(source)}</h3>
          <div>{windows.filter(([key,w]) => w.source===source || (!w.source && (key===source || key.startsWith(source+':')))).map(([key,w]) =>
            <p key={key}>{w.uncovered && <span>未覆盖 · </span>}{w.name && w.name!==source && w.name!==name(source) && <span>{w.name} · </span>}
              <time>{showTime(w.start)}</time><span aria-hidden="true"> → </span><time>{showTime(w.end)}</time></p>)}</div>
        </div>
        <div className="alcor-briefing-counts">{Object.entries(counts).map(([category,label]) => {
          const selected = filter?.source===source && filter.category===category
          const count = category==='candidate' ? rows.length : rows.filter(row=>row.category===category).length
          return <button type="button" key={category} aria-label={name(source)+' · '+label} aria-pressed={selected}
            onClick={()=>setFilter(selected ? null : {source,category})}>
            <strong>{detail.briefing.mail_snapshot_available ? count : '—'}</strong><span>{label}</span>
          </button>
        })}</div>
      </section>
    })}
    {filter && <section className="alcor-briefing-sources">
      <div className="alcor-briefing-report-heading"><h3>{name(filter.source)} · {counts[filter.category]}</h3>
        <Button variant="ghost" onClick={()=>setFilter(null)}>返回 AI 报告</Button></div>
      {!detail.briefing.mail_snapshot_available ? <Notice>此历史版本没有保留来源快照。</Notice> :
        !filtered.length ? <p>没有符合条件的记录。</p> : filtered.map(row =>
          <details className="alcor-briefing-source" key={row.id}><EditionSummary>{row.title}</EditionSummary>
            <p>{row.snippet}</p><p>{row.filter_reason || row.decision?.reason}</p>
            {webLink(row.url) && <a href={row.url} target="_blank" rel="noreferrer">查看原文</a>}
            {preview(row.body || row.payload?.body)}
          </details>)}
    </section>}
  </>
}

function EventBody({part}) {
  const {item,text,change} = part
  const long = text.includes('\n') || text.length > 190
  const summary = item?.snippet?.trim()
  const intro = summary && summary !== text && !summary.includes('\n') && summary.length <= 190
    ? summary : text.split(/\n/).find(line=>line.trim() && !/^(?:#|[-*] |\d+[.)]|\||~~~|```)/.test(line.trim()))
  const course = /(?:作业要求|要求原文|截止时间|期末考试)/.test(text)
  return <div className="alcor-event-text">
    {long ? <>
      {intro && intro.length <= 190 && preview(intro)}
      <details open={!intro || intro.length > 190}>
        <EditionSummary>{course ? '查看要求与说明' : '展开详情'}</EditionSummary>
        <div className="alcor-event-attachment">{preview(text)}</div>
      </details>
    </> : preview(text)}
    {change && <p className="alcor-event-change">{change}</p>}
  </div>
}

function EventCard({parts, number, sources, actions, timeZone, openCalendarDay, openItem}) {
  const first = parts[0]
  const rows = parts.flatMap(part=>part.items || [part.item]).filter(Boolean)
  const grouped = parts.length > 1
  const alerts = grouped ? alertPresentation(parts) : undefined
  const title = grouped ? '核对 '+parts.length+' 条账号安全提醒' : first.title
  const label = [...new Set(rows.map(({source})=>source==='email' ? '邮箱' :
    sourceName(sources.find(row=>row.source===source) || {source})))].join(' · ')
  const deadline = eventDeadline(first,timeZone)
  return <article className="alcor-event-card">
    <span className="alcor-event-number">{String(number).padStart(2,'0')}</span>
    <div className="alcor-event-content">
      {(title || deadline) && <div className="alcor-event-heading">
        {title && <h4>{title}</h4>}
        {deadline && <span>{deadline}</span>}
      </div>}
      {label && <div className="alcor-event-origin">{label}{alerts?.account && ' · '+alerts.account}</div>}
      {grouped ? <ul className="alcor-event-alerts">{alerts.parts.map((part,index)=>
        <li key={index}><EventBody part={part}/></li>)}</ul> : <EventBody part={first}/>}
      <ReadingActions items={rows} alerts={alerts} actions={actions} timeZone={timeZone} openCalendarDay={openCalendarDay} openItem={openItem} inline/>
    </div>
  </article>
}

function Article({columns, main, context}) {
  if (!columns) return <div className="alcor-edition-body">{preview(main)}</div>
  const {focus,schedule,other,lead,advice} = columns
  const cards = (events,offset) => events.map((parts,index)=>
    <EventCard key={index} parts={parts} number={index+offset+1} {...context}/>)
  return <div className="alcor-edition-body alcor-reading-body">
    {lead && <div className="alcor-reading-lead">{preview(lead)}</div>}
    {!!focus.length && <section aria-label="今日重点"><h3>今日重点</h3>{cards(focus,0)}</section>}
    {!!schedule.length && <section aria-label="近期安排"><h3>近期安排</h3>{cards(schedule,focus.length)}</section>}
    {!!advice.length && <section aria-label="AI 建议">
      <h3 className="alcor-advice-heading"><svg width="17" height="17" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M9 2Q10 10 17 10Q10 11 9 18Q8 11 1 10Q8 9 9 2ZM16 1v6m-3-3h6"/></svg>AI 建议</h3>{advice.map((text,index) => <div key={index}>{preview(text)}</div>)}
    </section>}
    {!!other.length && <details className="alcor-edition-more" open={!focus.length && !schedule.length}>
      <EditionSummary>其他动态</EditionSummary>{cards(other,focus.length+schedule.length)}
    </details>}
  </div>
}

function ReadingActions({ items, alerts, actions, timeZone, openCalendarDay, openItem, inline=false }) {
  const { originals, days } = readingLinks(items,actions,timeZone)
  const snapshots = inline && openItem ? items.filter(row=>!readingLinks([row],actions,timeZone).originals.length && row.source!=='calendar_agenda') : []
  if (!snapshots.length && !originals.length && !(openCalendarDay && days.length)) return null
  const icon = calendar => <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d={calendar ? 'M3 4h14v13H3zM6 2v4m8-4v4M3 8h14' : 'M4 2h8l4 4v12H4zM12 2v5h4M7 10h6m-6 4h4'}/>
  </svg>
  return <section className="alcor-reading-links">
    {!inline && <h3>快捷操作</h3>}
    <div>
      {snapshots.map(row=><button type="button" key={row.id} onClick={openItem(row)} title={row.title}>
        {icon(false)}{row.source==='email'?'查看邮件':'查看来源'}{snapshots.length>1?' · '+row.title:''}
      </button>)}
      {originals.length === 1 && <a href={originals[0].url} title={originals[0].title} target="_blank" rel="noreferrer">
        {icon(false)}查看原文<span aria-hidden="true">↗</span></a>}
      {originals.length > 1 && <details>
        <EditionSummary>查看原文（{originals.length}）</EditionSummary>
        {originals.map(({title,url}, index)=>{
          const part = alerts?.parts.find(row=>URL.parse(row.item.url)?.href===url)
          const text = part?.text.split(/[，。；\n]/)[0].trim()
          return <a key={url} href={url} target="_blank" rel="noreferrer">
            {index+1}. {text && text.length < 50 ? text : title || url}<span aria-hidden="true">↗</span>
          </a>
        })}
      </details>}
      {openCalendarDay && days.map(day => <button type="button" key={day} title={day} onClick={()=>openCalendarDay(day)}>
        {icon(true)}查看日程{days.length>1 ? ' '+day : ''}<span aria-hidden="true">↗</span>
      </button>)}
    </div>
  </section>
}

function Edition({ detail, sources, timeZone, revision, busy, renderActions, createTask, generationDetails, openCalendarDay }) {
  const [indexOpen, setIndexOpen] = useState(false)
  const [focused, setFocused] = useState(null)
  const [selecting, setSelecting] = useState(false)
  const [checked, setChecked] = useState([])
  const [batchBusy, setBatchBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef(), origin = useRef(), paper = useRef()
  useEffect(() => {
    if (focused) heading.current?.focus()
    else origin.current?.focus()
  }, [focused])
  const showTime = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN',{timeZone}) : '—'
  const sourceTime = row => {
    const meta = row.payload || {}
    return [meta.time_kind === 'observed' ? '来源观测时间 ' + showTime(row.occurred_at) : '来源时间 ' + showTime(meta.published_at || row.occurred_at),
      meta.source_updated_at && meta.source_updated_at !== (meta.published_at || row.occurred_at) && '更新 ' + showTime(meta.source_updated_at),
      meta.observed_change_at && '本次发现 ' + showTime(meta.observed_change_at)].filter(Boolean).join(' · ')
  }
  const report = detail.briefing
  const items = [...detail.items].sort((a,b) => (b.score || 0)-(a.score || 0) || a.sort_order-b.sort_order)
  const item = items.find(row=>row.id===focused)
  const updates = useReadChanges(paper,report,items,!revision && !detail.scopeChanged && report.status==='completed')
  const body = report.body || ''
  const columns = readingEvents(body,items)
  const {main,more} = columns ? {main:body,more:''} : splitEdition(body)
  const events = columns ? [...columns.focus,...columns.schedule,...columns.other] : []
  const linked = new Set(events.flat().flatMap(part=>part.items || [part.item]))
  const remaining = items.filter(row=>!linked.has(row))
  const types = new Set([...items,...(detail.mail || []),...Object.values(report.source_windows || {})].map(row=>row.source).filter(Boolean))
  const summary = [report.generated_at && Number.isFinite(Date.parse(report.generated_at)) &&
    new Date(report.generated_at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone})+' 生成',
    types.size && types.size+' 类来源',events.length && events.length+' 件事项'].filter(Boolean).join(' · ')
  const available = items.filter(row=>{
    const action = detail.actions?.[row.id]?.todo
    return !row.payload?._preview_only && !action?.target_id && !action?.business && !['detached','deleted'].includes(action?.state)
  })
  const eligible = available.filter(row=>checked.includes(row.id))
  const disabled = busy || !!revision || batchBusy
  const open = row => event => { origin.current = event.currentTarget; setFocused(row.id) }
  const context = {sources,actions:detail.actions,timeZone,openCalendarDay,openItem:open}
  async function batch() {
    setBatchBusy(true); setError('')
    const failures = []
    for (const row of eligible) {
      try { await createTask(row); setChecked(current=>current.filter(id=>id!==row.id)) }
      catch (error) { failures.push(row.title+'：'+error.message) }
    }
    setError(failures.join('；')); setBatchBusy(false)
  }
  return <section className="alcor-edition" aria-label="AI 报告">
    <div hidden={!!item}>
      <details className="alcor-source-summary"><EditionSummary>
          {summary && <span className="alcor-edition-meta">{summary}</span>}
          <span>信息来源与生成详情</span>
        </EditionSummary>
        {generationDetails}
        <SourceEvidence detail={detail} sources={sources} showTime={showTime}/>
      </details>
      <div ref={paper} className="alcor-edition-story">
        {updates.length>0 && <details className="alcor-edition-updates">
          <EditionSummary>上次阅读后 · {updates.filter(r=>r.kind==='new').length} 条新增，{updates.filter(r=>r.kind==='updated').length} 条有变化</EditionSummary>
          {updates.map(({index,kind})=>items[index] && <button type="button" key={items[index].id} onClick={open(items[index])}>
            <small>{kind==='new'?'新增':'有变化'}</small>{items[index].title}</button>)}
        </details>}
        {detail.scopeChanged ? <Notice>来源已更改，请更新简报。</Notice> :
          main ? <Article columns={columns} main={main} context={context}/> :
          !items.length && <p>暂无需要处理的信息。</p>}
        {!detail.scopeChanged && <ReadingActions items={remaining} {...context}/>}
        {!detail.scopeChanged && more && <details className="alcor-edition-more"><EditionSummary>其他动态</EditionSummary>{preview(more)}</details>}
      </div>
      {!!items.length && <section className="alcor-edition-index">
        <div className="alcor-briefing-report-heading">
          <h3><button type="button" disabled={batchBusy} aria-expanded={indexOpen} onClick={()=>{
            setIndexOpen(!indexOpen)
            if (indexOpen) { setSelecting(false); setChecked([]); setError('') }
          }}>原文与处理<IconChevronRightOutlineRegular aria-hidden="true" size={16}/></button></h3>
          {!revision && !!available.length && <Button variant="ghost" size="sm" disabled={disabled}
            onClick={()=>{setIndexOpen(true);setSelecting(!selecting);setChecked([]);setError('')}}>{selecting?'取消选择':'批量处理'}</Button>}
        </div>
        {indexOpen && <>
        {selecting && <div className="alcor-actions">
          <Checkbox label="全选" checked={available.length>0 && eligible.length===available.length} disabled={disabled || !available.length}
            onChange={all=>setChecked(all ? available.map(row=>row.id) : [])}/>
          <Button variant="primary" disabled={disabled || !eligible.length} onClick={batch}>建立事务{eligible.length ? ' ('+eligible.length+')' : ''}</Button>
        </div>}
        {error && <Notice tone="error" role="alert">{error}</Notice>}
        <div className="alcor-briefing-item-list">{items.map(row=>{
          const linked = detail.actions?.[row.id]?.todo
          return <div key={row.id} className="alcor-edition-entry">
            {selecting && <span className="alcor-briefing-item-check"><Checkbox label={'选择条目：'+row.title}
              checked={checked.includes(row.id)} disabled={disabled || !available.includes(row)}
              onChange={value=>setChecked(current=>value ? [...current,row.id] : current.filter(id=>id!==row.id))}/></span>}
            <button type="button" aria-label={'查看条目：'+row.title} onClick={open(row)}>
              <span>{row.title}</span>
              {(linked?.target_id || linked?.business) && <small>{linked?.business?.unresolved ? '原事务不可用' : '已关联事务'}</small>}
              <IconChevronRightOutlineRegular aria-hidden="true" size={16} />
            </button>
          </div>
        })}</div>
        </>}
      </section>}
    </div>
    {item && <article className="alcor-briefing-item-detail">
      <Button variant="ghost" onClick={()=>setFocused(null)}>返回报告列表</Button>
      <h3 ref={heading} tabIndex={-1}>{item.title}</h3>
      <small>{item.sender && item.sender+' · '}{sourceTime(item)}{item.payload?.collected_at && ' · 采集于 '+showTime(item.payload.collected_at)}</small>
      <div className="alcor-actions">
        {webLink(item.url) && <a href={item.url} target="_blank" rel="noreferrer">查看原文</a>}
        {item.source==='alcor_bills' && item.payload?.finance_link && <Button variant="outline" onClick={()=>openFinance(item.payload.finance_link)}>查看关联账单</Button>}
      </div>
      {revision ? <Notice>历史版本只供查阅。</Notice> : item.payload?._preview_only ? <Notice>更新今日简报后可关联这个条目。</Notice> : renderActions(item)}
      <h4>{item.payload?._briefing_report ? 'AI 解读' : '条目内容'}</h4>
      <div className="alcor-report">{preview(item.payload?._briefing_report || item.payload?.body || item.snippet)}</div>
      {item.payload?._briefing_report && (item.payload?.body || item.snippet) && <details><EditionSummary>来源内容</EditionSummary>{preview(item.payload?.body || item.snippet)}</details>}
      <details><EditionSummary>判断依据</EditionSummary><p>{item.payload?._briefing_reason || detail.mail?.find(row=>row.id===item.source_item_id)?.filter_reason || '详见来源筛选记录。'}</p></details>
      {(item.payload?._briefing_members?.length || 0)>1 && <details><EditionSummary>关联来源</EditionSummary>
        <ul>{item.payload._briefing_members.map(row=><li key={row.id}>{webLink(row.url) ? <a href={row.url} target="_blank" rel="noreferrer">{row.title}</a> : row.title} · {showTime(row.occurred_at)}</li>)}</ul>
      </details>}
    </article>}
  </section>
}

export function BriefingReport({detail, sources=[], revision, ...props}) {
  const visible = visibleBriefingDetail(detail,sources,!!revision)
  return <Edition key={JSON.stringify([visible.briefing.id,revision,visible.briefing.generated_at,visible.scopeChanged])}
    {...props} detail={visible} sources={sources} revision={revision}/>
}
