import React, { useEffect, useId, useRef, useState } from 'react'
import { Button, IconChevronDownOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { dayName, filteredRuns, localDay, clock } from './briefing-cards.js'
import { Notice } from './notice.jsx'

const phases = { starting: '准备中', collecting: '采集中', model: '生成中', completed: '成功', failed: '失败', cancelled: '已取消', interrupted: '已中断' }

function runTime(value, timeZone, options) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { timeZone: timeZone || undefined, hour12: false, ...options }) : '时间未知'
}

export function BriefingRuns({ api, openSession, openBriefing, timeZone, active, progress, retry, running }) {
  const [rows, setRows] = useState([]), [cursor, setCursor] = useState(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [expanded, setExpanded] = useState(null)
  const [status,setStatus]=useState('all'), [days,setDays]=useState(7)
  const id = useId()
  const version = useRef(0)
  async function load(before) {
    const request = ++version.current
    setBusy(true); setError('')
    try {
      const result = await api.briefingRuns({ limit: 20, ...(before ? { before } : {}) })
      if (!result.ok) throw new Error(result.error?.message || '运行记录读取失败。')
      if (request !== version.current) return
      setRows(current => before ? [...current, ...result.value.runs.filter(row => !current.some(saved => saved.requestId === row.requestId))] : result.value.runs)
      setCursor(result.value.nextCursor)
    } catch (error) { if (request === version.current) setError(error.message) }
    finally { if (request === version.current) setBusy(false) }
  }
  useEffect(() => {
    if (active) void load()
    return () => { version.current++ }
  }, [api, active, progress?.requestId, progress?.updatedAt])
  const today=localDay(Date.now(),timeZone)
  const filtered=filteredRuns(rows,status,days,today,timeZone)
  const groups=Object.groupBy(filtered,row=>localDay(row.createdAt,timeZone))
  return <section className="alcor-briefing-run-history">
    <div className="alcor-run-history-header"><div className="br-filters">{[['all','全部'],['success','成功'],['failed','失败']].map(([key,text])=>
      <button key={key} aria-pressed={status===key} onClick={()=>setStatus(key)}>{text}</button>)}</div>
      <select aria-label="时间范围" value={days} onChange={e=>setDays(+e.target.value)}><option value="7">最近 7 天</option><option value="30">最近 30 天</option></select><Button variant="ghost" className="alcor-icon-action" aria-label="刷新运行记录" title="刷新运行记录" disabled={busy} onClick={() => load()}><IconRefreshOutlineRegular size={16} /></Button></div>
    {error && <Notice role="alert" tone="error">{error}</Notice>}
    {!rows.length && <div className="alcor-run-empty" role="status">{busy ? '正在读取运行记录…' : error ? '运行记录暂不可用，请刷新重试' : '还没有生成记录'}</div>}
    {!!rows.length && !filtered.length && <p role="status">没有符合条件的记录</p>}
    {Object.entries(groups).map(([date,entries])=><section key={date} className="br-log" aria-busy={busy}>
      <h3>{dayName(date)}</h3>
      <ol>{entries.map(row => {
        const open = expanded === row.requestId
        const detailsId = id+'-'+row.requestId
        const conversation = row.conversationSessionId || row.sessionId
        return <li key={row.requestId} data-phase={row.phase}>
          <button className="br-log-row" aria-expanded={open} aria-controls={detailsId} onClick={()=>setExpanded(open ? null : row.requestId)}>
            <time dateTime={row.createdAt}>{clock(row.createdAt,timeZone)}</time>
            <span><b>{row.trigger==='scheduled'?'定时生成':'手动生成'}</b>
              <small>{row.phase==='completed' ? '已采集 '+row.completedSources+' 个来源 · '+(row.message||'简报已保存') : row.message}</small></span>
            <span className="br-log-status">{phases[row.phase]||'状态未知'}</span><IconChevronDownOutlineRegular size={15}/>
          </button>
          {open && <div className="alcor-run-detail" id={detailsId}>
            {row.message && <p className="alcor-run-detail-message">{row.message}</p>}
            <dl>
              <div><dt>开始时间</dt><dd>{runTime(row.createdAt, timeZone)}</dd></div>
              <div><dt>最后更新</dt><dd>{runTime(row.updatedAt, timeZone)}</dd></div>
              {row.completedBatches > 0 && <div><dt>处理进度</dt><dd>已完成 {row.completedBatches} 批</dd></div>}
              {row.model?.model && <div><dt>所选模型</dt><dd>{row.model.model}</dd></div>}
            </dl>
            {row.phase==='failed'&&row.requestId===progress?.requestId&&<Button variant="outline" size="sm" disabled={running} onClick={retry}>重试</Button>}
            {row.phase==='completed' && row.briefingId && <Button variant="outline" size="sm" onClick={()=>openBriefing(row)}>查看简报</Button>}
            {conversation && <div className="alcor-run-detail-actions"><Button variant="outline" size="sm" onClick={() => openSession(conversation)}>查看会话</Button>{row.conversationSessionId && row.sessionId && row.conversationSessionId !== row.sessionId && <Button variant="ghost" size="sm" onClick={() => openSession(row.sessionId)}>执行详情</Button>}</div>}
          </div>}
        </li>
      })}</ol>
    </section>)}
    {cursor && <div className="alcor-run-pagination"><Button variant="outline" disabled={busy} onClick={() => load(cursor)}>{busy ? '正在读取…' : '加载更早记录'}</Button></div>}
  </section>
}
