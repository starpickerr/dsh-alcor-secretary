import { BriefingPicker } from './briefing-picker.jsx'
import { saved } from './briefing-cards.js'
import { Notice } from './notice.jsx'
import { BriefingToggle } from './briefing-toggle.jsx'
import React, { useEffect, useId, useRef, useState } from 'react'
import { Button, Input, Modal, IconDeliverDocRegular, IconRefreshOutlineRegular, IconSettingsOutlineMedium, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconPlusOutlineRegular, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import { AppHeader, HeaderAction } from './app-header.jsx'
import { Empty, Field } from './business-pages.jsx'
import { localDate } from './presentation.js'
import { BriefingReport, markdownLabels } from './briefing-report.jsx'
import { BriefingSources, loadBriefingSourceOverview } from './briefing-sources.jsx'
import { briefingReadiness, visibleBriefingDetail } from './briefing-source-selection.js'
import { BriefingTaskSettings } from './briefing-task-settings.jsx'
import { BriefingRuns } from './briefing-runs.jsx'
import { BriefingProgress } from './briefing-progress.jsx'
import { briefingRunning as active, briefingProgressVisible } from './briefing-progress.js'

const settingsTabs = [['sources', '信息来源'], ['rules', '内容偏好'], ['runs','运行记录']]

async function unwrap(promise) { const result = await promise; if (!result.ok) throw new Error(result.error?.message || '操作未完成，请重试。'); return result.value }
const call = (api, method, args = {}, write = false) => unwrap(api.business({ domain: 'briefing', method, arguments: args, ...(write ? { requestId: crypto.randomUUID() } : {}) }))


function BriefingRules({ api }) {
  const [rules, setRules] = useState([])
  const [selected, setSelected] = useState(null)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = () => call(api, 'list_rules').then(setRules)
  useEffect(() => { load().catch(error => setError(error.message)).finally(() => setLoading(false)) }, [api])
  const summary = value => value.replace(/```[\s\S]*?```/g, '').replace(/<[^>]*>/g, '').replace(/[#*`>~]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(^|\n)\s*(?:[-+]\s+|\d+\.\s+)/g, ' ').replace(/\s+/g, ' ').trim()
  const title = rule => summary(rule.text.split('\n').find(line => line.trim()) || '规则').slice(0, 64)
  function open(rule) { setSelected(rule); setText(rule.text); setEnabled(rule.enabled); setEditing(!rule.id); setDeleting(false); setError('') }
  async function run(method, args) {
    setBusy(true); setError('')
    try { const value = await call(api, method, args, true); await load(); return value }
    catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  async function save(event) {
    event.preventDefault()
    const value = await run(selected.id ? 'update_rule' : 'create_rule', { ...(selected.id ? { rule_id: selected.id } : {}), payload: { text, enabled, ...(selected.id ? {} : { source: '*' }) } })
    if (value) { setSelected(value); setEditing(false) }
  }
  return <section className="alcor-rule-section" id="alcor-briefing-extra-requirements">
    <div className="alcor-rule-heading"><h2>筛选与写作规则</h2></div>
    <div className="alcor-rule-toolbar"><Button className="alcor-icon-action" variant="ghost" aria-label="刷新规则" title="刷新规则" disabled={loading || busy} onClick={async () => { setLoading(true); setError(''); try { await load() } catch (error) { setError(error.message) } finally { setLoading(false) } }}><IconRefreshOutlineRegular size={16} /></Button><Button variant="outline" size="sm" onClick={() => open({ text: '', enabled: true })}><IconPlusOutlineRegular size={16} />新增规则</Button></div>
    {loading ? <Notice role="status">正在读取规则…</Notice> : rules.length ? <div className="alcor-rule-cards">{rules.map(rule => { const description = summary(rule.text.split('\n').slice(1).join('\n')); return <div className="alcor-rule-card" key={rule.id}><button type="button" className="alcor-rule-card-open" aria-label={`查看规则：${title(rule)}`} onClick={() => open(rule)}>
      <div className="alcor-rule-card-top"><strong>{title(rule)}</strong></div>
      {description && <p>{description}</p>}<IconChevronRightOutlineRegular className="alcor-rule-chevron" size={16} />
    </button><BriefingToggle label={`启用规则：${title(rule)}`} checked={rule.enabled} disabled={busy} onChange={enabled => run('update_rule', { rule_id: rule.id, payload: { enabled } })} /></div> })}</div> : <div className="alcor-rule-empty">还没有规则</div>}
    {error && !selected && <Notice tone="error" role="alert">{error}</Notice>}
    <Modal open={!!selected} title={selected?.id ? '规则详情' : '新增规则'} closeLabel="关闭" onClose={() => { if (!busy) setSelected(null) }} className="alcor-editor-dialog alcor-rule-dialog">{selected && <div className="alcor-rule-detail">
      {editing ? <form onSubmit={save}><Field label="规则内容"><textarea required autoFocus maxLength={4000} rows={12} value={text} onChange={event => setText(event.target.value)} placeholder="例如：优先显示两天内截止的事项，合并重复通知。" /></Field><div className="alcor-rule-enabled"><span>启用规则</span><BriefingToggle label="启用规则" checked={enabled} disabled={busy} onChange={setEnabled} /></div><div className="alcor-actions"><Button type="submit" variant="primary" disabled={busy || !text.trim()}>{busy ? '正在保存…' : '保存规则'}</Button>{selected.id && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setEditing(false); setText(selected.text); setEnabled(selected.enabled) }}>取消编辑</Button>}</div></form> : <>
        <div className="alcor-rule-detail-toolbar"><div className="alcor-rule-enabled"><span>启用规则</span><BriefingToggle label="启用规则" checked={selected.enabled} disabled={busy} onChange={async enabled => { const previous = selected; setSelected({ ...selected, enabled }); const value = await run('update_rule', { rule_id: selected.id, payload: { enabled } }); setSelected(value || previous) }} /></div><Button variant="outline" disabled={busy} onClick={() => { setText(selected.text); setEnabled(selected.enabled); setEditing(true); setDeleting(false) }}>编辑规则</Button></div>
        <div className="alcor-rule-preview"><MarkdownText text={selected.text} streaming={false} labels={markdownLabels} /></div>
        <div className="alcor-rule-delete">{deleting ? <><Notice tone="warning">删除这条规则？</Notice><Button variant="outline" disabled={busy} onClick={async () => { if (await run('delete_rule', { rule_id: selected.id }) !== undefined) setSelected(null) }}>确认删除</Button><Button variant="ghost" disabled={busy} onClick={() => setDeleting(false)}>取消</Button></> : <Button variant="ghost" disabled={busy} onClick={() => setDeleting(true)}>删除规则</Button>}</div>
      </>}{error && <Notice tone="error" role="alert">{error}</Notice>}
    </div>}</Modal>
  </section>
}

export function BriefingWorkspace({ api, openSchedules, openCalendarDay, openSession, openPlugins, initialView, startBriefing, workspaces, currentSession }) {
  const [latest,setLatest]=useState(null)
  const [processing,setProcessing]=useState(false)
  const [history, setHistory] = useState([])
  const [selected, setSelected] = useState(initialView?.selected ?? '')
  const [revision, setRevision] = useState(initialView?.revision ?? 0)
  const [detail, setDetail] = useState(null)
  const [sources, setSources] = useState([])
  const [readiness, setReadiness] = useState(null)
  const [readinessRefresh, setReadinessRefresh] = useState(0)
  const [progress, setProgress] = useState({ phase: 'idle' })
  const [dismissedProgress, setDismissedProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const starting = useRef(false)
  const generation = useRef(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState(initialView?.settings ?? false)
  useEffect(() => {
    if (settings) return
    let disposed = false
    setReadiness(null)
    loadBriefingSourceOverview(api).then(value => {
      if (!disposed) {
        setReadiness(briefingReadiness(value))
        setSources(value.saved)
      }
    }).catch(() => { if (!disposed) setReadiness({ unavailable: true }) })
    return () => { disposed = true }
  }, [api, settings, readinessRefresh])
  const [settingsTab, setSettingsTab] = useState(settingsTabs.some(([id])=>id===initialView?.settingsTab)?initialView.settingsTab:'sources')
  const tabsId = useId()
  const [zone, setZone] = useState(''), [zoneInput, setZoneInput] = useState(initialView?.zoneInput)
  const day = zone ? new Date().toLocaleDateString('sv-SE',{timeZone:zone}) : localDate()
  const settingsButton = useRef(null)
  const settingsHeading = useRef(null)
  useEffect(() => { if (settings) settingsHeading.current?.focus() }, [settings])
  function closeSettings() { setSettings(false); requestAnimationFrame(() => settingsButton.current?.focus()) }
  const [decision, setDecision] = useState(null)
  const [targets, setTargets] = useState([])
  useEffect(() => {
    let disposed = false
    setTargets([])
    if (decision) call(api, 'get_action_targets', { kind: decision.kind }).then(value => { if (!disposed) setTargets(value) }).catch(error => { if (!disposed) setError(error.message) })
    return () => { disposed = true }
  }, [api, decision?.item.id, decision?.kind])
  const running = active(progress) || busy
  const currentRevision = useRef(0)
  currentRevision.current = revision
  const selection = useRef('')
  selection.current = selected
  async function refresh() {
    const [rows, configured, preferences] = await Promise.all([call(api, 'list_briefings'), call(api, 'list_sources'), call(api, 'get_preferences')])
    setZone(preferences.time_zone || '')
    const available=rows.filter(saved)
    setHistory(available); setSources(configured)
    if (!selection.current && !starting.current && available.length) setSelected(available[0].id)
    if (selection.current) {
      const id = selection.current; const number = currentRevision.current
      const value = await call(api, number ? 'get_revision' : 'get_briefing', { briefing_id: id, ...(number ? { number } : {}) })
      if (selection.current === id && currentRevision.current === number) {
        if(!number)setLatest(value)
        else {
          const base=await call(api,'get_briefing',{briefing_id:id})
          if(selection.current!==id||currentRevision.current!==number)return
          setLatest(base)
        }
        setDetail(value)
      }
    }
  }
  useEffect(() => {
    let disposed = false
    let polling = false
    let lastRun = ''
    refresh().catch(error => setError(error.message)).finally(() => setLoading(false))
    async function poll() {
      if (polling || starting.current === 'requesting') return
      const atStart = generation.current
      polling = true
      try {
        const value = await call(api, 'generation_status')
        if (disposed) return
        if (generation.current !== atStart) return
        if (['completed', 'failed', 'cancelled', 'interrupted'].includes(value.phase)) starting.current = false
        const key = `${value.requestId}:${value.phase}`
        if (key !== lastRun && ['completed', 'failed', 'cancelled', 'interrupted'].includes(value.phase)) {
          await refresh()
          if (disposed || generation.current !== atStart) return
          if (value.phase === 'completed' && value.briefingId && !currentRevision.current && lastRun && selection.current!==value.briefingId) openReport(value.briefingId)
        }
        if (!disposed && generation.current === atStart) setProgress(value)
        lastRun = key
      } catch (error) { if (!disposed) setError(error.message) } finally { polling = false }
    }
    void poll(); const timer = setInterval(poll, 1500)
    return () => { disposed = true; clearInterval(timer) }
  }, [api])
  useEffect(() => {
    let disposed = false
    setDetail(null)
    if (selected) Promise.all([call(api,'get_briefing',{briefing_id:selected}),
      revision?call(api,'get_revision',{briefing_id:selected,number:revision}):null]).then(([base,past])=>{
        if(!disposed){setLatest(base);setDetail(past||base)}
      }).catch(e=>{if(!disposed)setError(e.message)})
    return () => { disposed = true }
  }, [api, selected, revision])
  async function generate() {
    if (starting.current || active(progress) || processing) return
    starting.current = 'requesting'
    generation.current++
    if (!today) {
      selection.current = ''
      setSelected(''); setDetail(null); setRevision(0)
    }
    setBusy(true); setError(''); setProgress({ phase: 'starting', date: day, message: '正在启动简报…' })
    try {
      setProgress(await unwrap(startBriefing(day)))
      starting.current = 'running'
    } catch (error) {
      setError(error.message)
      try { setProgress(await call(api, 'generation_status')) } catch { setProgress({ phase: 'idle' }) }
      starting.current = false
    } finally { setBusy(false) }
  }
  async function resume() {
    setBusy(true); setError('')
    try { setProgress(await unwrap(api.resumeBriefing({ requestId: progress.requestId }))) }
    catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  async function mutate(method, args) {
    setBusy(true); setError('')
    try { await call(api, method, args, true); const updated=await call(api,'get_briefing',{briefing_id:selected});setDetail(updated);setLatest(updated);setRevision(0);return true }
    catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  const today = history.some(row => row.id.slice(4,14) === day)
  const current = React.useMemo(()=>detail && visibleBriefingDetail(detail,sources,!!revision),[detail,sources,revision])
  const visibleLatest = React.useMemo(()=>latest && visibleBriefingDetail(latest,sources),[latest,sources])
  const report = current?.briefing
  function openReport(id,number=0){
    if(!id||processing||busy)return
    setError('');setDecision(null)
    if(id!==selection.current||number!==currentRevision.current){
      selection.current=id;currentRevision.current=number
      setDetail(null);setLatest(null);setSelected(id);setRevision(number)
    }
  }
  async function openRun(row){
    try{
      const base=await call(api,'get_briefing',{briefing_id:row.briefingId})
      if(!base)throw Error('这份简报已不可用。')
      const versions=base.revisions.filter(saved)
      const match=row.revision?versions.find(v=>v.number===row.revision):
        versions.find(v=>Date.parse(v.created_at)>=Date.parse(row.createdAt)&&Date.parse(v.created_at)<=Date.parse(row.updatedAt))
      if(versions.length&&!match)throw Error('未找到这次运行对应的简报。')
      openReport(row.briefingId,match===versions[0]?0:match?.number)
      closeSettings()
    }catch(e){setError(e.message)}
  }
  const progressKey = `${progress.requestId}:${progress.phase}`
  const firstGeneration = progress.date === day && !today
  const showProgress = dismissedProgress !== progressKey && briefingProgressVisible(progress, firstGeneration ? '' : selected.slice(4, 14), firstGeneration ? 0 : revision)
  const progressPanel = showProgress && <BriefingProgress key={progress.requestId} progress={progress} busy={busy} openSession={openSession} resume={resume} dismiss={() => setDismissedProgress(progressKey)} cancel={async () => {
    setBusy(true)
    try { setProgress(await call(api, 'cancel_generation', { requestId: progress.requestId })) }
    catch (error) { setError(error.message) } finally { setBusy(false) }
  }} />
  if (settings) return <div className="alcor-business alcor-briefing-settings-page" data-briefing-settings>
    <AppHeader title="简报设置" icon={IconSettingsOutlineMedium} headingRef={settingsHeading}
      back={<HeaderAction label="返回简报" icon={IconChevronLeftOutlineRegular} onClick={closeSettings}/>} />
    {error && <Notice tone="error" role="alert">{error}</Notice>}
    <div className="alcor-briefing-settings-tabs" role="tablist" aria-label="简报设置选项">{settingsTabs.map(([id, label], index) => <button key={id} type="button" role="tab" id={`${tabsId}-${id}-tab`} aria-controls={`${tabsId}-${id}-panel`} aria-selected={settingsTab === id} tabIndex={settingsTab === id ? 0 : -1} onClick={() => setSettingsTab(id)} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + settingsTabs.length) % settingsTabs.length
      setSettingsTab(settingsTabs[next][0]); event.currentTarget.parentElement.children[next].focus()
    }}>{label}</button>)}</div>
    <div className="alcor-page-content alcor-briefing-settings">
      <div role="tabpanel" id={`${tabsId}-runs-panel`} aria-labelledby={`${tabsId}-runs-tab`} hidden={settingsTab!=='runs'}>{settingsTab==='runs'&&<BriefingRuns api={api} openSession={openSession} timeZone={zone} active progress={progress} openBriefing={openRun} running={running} retry={resume}/>}</div>
      {openSchedules && settingsTab!=='runs' && <div className="alcor-actions"><Button variant="outline" onClick={openSchedules}>定时生成</Button></div>}
      <div role="tabpanel" id={`${tabsId}-sources-panel`} aria-labelledby={`${tabsId}-sources-tab`} hidden={settingsTab !== 'sources'} tabIndex={0}>
        <section aria-labelledby="alcor-briefing-sources-heading"><h2 id="alcor-briefing-sources-heading">信息来源</h2><BriefingSources api={api} openPlugins={name => openPlugins(name, {settings:true, settingsTab, selected, revision, zoneInput})} /></section>
      </div>
      <div role="tabpanel" id={`${tabsId}-rules-panel`} aria-labelledby={`${tabsId}-rules-tab`} hidden={settingsTab !== 'rules'} tabIndex={0}><BriefingRules api={api} />
        <BriefingTaskSettings api={api} workspaces={workspaces} currentSession={currentSession}
          zoneInput={zoneInput} setZoneInput={setZoneInput} onZoneSaved={setZone} />
      </div>

    </div>
  </div>
  const showReadiness = !running && readiness && (readiness.unavailable || readiness.missing?.length || !readiness.available?.length)
  return <div className="alcor-business alcor-daily">
    <AppHeader title="简报" icon={IconDeliverDocRegular}>
      <HeaderAction disabled={processing} label="刷新简报" icon={IconRefreshOutlineRegular} onClick={() => { setReadinessRefresh(value => value + 1); void refresh().catch(error => setError(error.message)) }} />
      <HeaderAction ref={settingsButton} disabled={processing} label="简报设置" icon={IconSettingsOutlineMedium} onClick={() => { setZoneInput(undefined); setSettings(true) }} />
      <HeaderAction primary disabled={running || processing || loading || !sources.length} onClick={generate}
        aria-busy={running || busy} label={active(progress) ? (today ? '正在更新…' : '正在生成…') : busy ? '正在处理…' : today ? '更新今日简报' : '生成简报'} />
    </AppHeader>
    {(error || showReadiness) && <div className="alcor-page-feedback">
      {error && <Notice tone="error" className="alcor-error">{error}</Notice>}
      {showReadiness && <Notice tone="warning" role="status">{readiness.unavailable ? '暂时无法预览来源状态。' :
        readiness.missing?.length ? '暂不可读取：'+readiness.missing.join('、')+'。'+(readiness.available.length ? '仍可用其余来源生成。' : '请检查信息来源。') :
          '没有可读取的来源，请在简报设置中启用信息来源。'}</Notice>}
    </div>}
    <div className="alcor-briefing-layout">
      <article className="alcor-briefing-detail">
        {report&&latest?<BriefingReport detail={current} sources={sources} revision={revision} busy={running} modal={!!decision}
          openCalendarDay={openCalendarDay} timeZone={zone||undefined} progress={progressPanel} onProcessing={setProcessing}
          headline={current.scopeChanged?'简报':report.title&&!current.items.some(item=>item.title===report.title)?report.title:
            report.id.slice(4,14)===day?'今日简报':'每日简报'}
          picker={<BriefingPicker today={day} timeZone={zone||undefined} history={history} revision={revision}
            latest={visibleLatest} detail={current} onSelect={openReport}
            loadRevision={number=>call(api,'get_revision',{briefing_id:selected,number})}/>}
          createTask={async item=>{
            await call(api,'update_action',{item_id:item.id,payload:{kind:'todo',operation:'create',title:item.title}},true)
            const updated=await call(api,'get_briefing',{briefing_id:selected})
            if(selection.current===selected&&!currentRevision.current)setDetail(updated)
            const todo=updated.actions?.[item.id]?.todo
            if(!todo?.target_id&&!todo?.business)throw Error('请打开事项核对关联建议。')
          }}
          renderActions={(target,card)=>['calendar','todo'].map(kind=>{
            const item=card.rows.find(r=>detail.actions?.[r.id]?.[kind]?.target_id)||target
            const action=detail.actions?.[item.id]?.[kind]
            const label=kind==='todo'?'事务':'日程'
            return <Button key={kind} size="sm" variant={kind==='todo'?'primary':'outline'} disabled={running}
              onClick={()=>setDecision({item:{...item,title:card.title},kind,operation:action?.business?.unresolved?'link':action?.target_id?'confirm_update':'create',start_at:'',end_at:'',target_id:''})}>
              {action?.business?.unresolved?'重新关联'+label:action?.target_id?'管理'+label:kind==='todo'?'建立事务':'添加日程'}</Button>
          })}/> : <>{progressPanel}{!showProgress&&<Empty mascot={!loading&&!error} title={loading||selected&&!error?'正在读取简报…':'还没有简报'}/>}</>}
      </article>
    </div>
    <Modal open={!!decision} title="处理简报事项" closeLabel="关闭" onClose={() => { if (!busy) setDecision(null) }} className="alcor-editor-dialog">{decision && <form onSubmit={async event => { event.preventDefault(); const options = decision.kind === 'calendar' && decision.operation === 'create' ? { start_at: new Date(decision.start_at).toISOString(), end_at: new Date(decision.end_at).toISOString() } : {}; if (await mutate('update_action', { item_id: decision.item.id, payload: { kind: decision.kind, operation: decision.operation, ...(decision.operation==='create'?{title:decision.item.title}:{}), ...(decision.operation === 'link' ? { target_id: decision.target_id } : {}), ...options } })) setDecision(null) }}><h3>{decision.item.title}</h3><Field label="处理方式"><select value={decision.operation} onChange={event => setDecision({ ...decision, operation: event.target.value })}>{Object.entries({ create: '创建新记录', link: '关联已有记录', confirm_update: '按最新来源更新关联记录', keep_current: '保留关联记录现状', ignore: '忽略建议', defer: '稍后处理', keep: '仅在简报保留', unlink: '解除关联' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>{decision.operation === 'link' && <Field label="关联记录"><select required value={decision.target_id} onChange={event => setDecision({ ...decision, target_id: event.target.value })}><option value="">选择已有记录</option>{targets.map(target => <option key={target.id} value={target.id}>{target.title}</option>)}</select></Field>}{decision.kind === 'calendar' && decision.operation === 'create' && <><Field label="开始时间"><Input type="datetime-local" required value={decision.start_at} onChange={event => setDecision({ ...decision, start_at: event.target.value })} /></Field><Field label="结束时间"><Input type="datetime-local" required value={decision.end_at} onChange={event => setDecision({ ...decision, end_at: event.target.value })} /></Field></>}<Button type="submit" variant="primary" disabled={busy}>确认处理</Button>{error && <Notice tone="error" role="alert">{error}</Notice>}</form>}</Modal>
  </div>
}
