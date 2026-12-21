import { macOrganizer, sourceRevision as appleRevision } from './organizer-actions.js'
import { AppleAccess } from '../../dsh-alcor-apple/src/settings.jsx'
import { AppHeader, HeaderAction, ModuleSettings } from './app-header.jsx'
import { Notice } from './notice.jsx'
import { deletionGroups, mergeDeletionReceipt, retryableDeletionItems } from './batch-delete-receipt.js'
import { OrganizerRecordPanel } from './organizer-record-panel.jsx'
import { OrganizerDetails } from './organizer-details.jsx'
import { recordClipboardText, recordEditTarget, recordId, recordRepeats } from './organizer-actions.js'
import { taskCompletion, appleTaskRecord, refreshTaskDetails } from './task-focus.js'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { organizerViewState, useRememberedState } from './organizer-view-state.js'
import { Button, Modal, IconUsersOutlineRegular, IconFolderOpenRegular, IconChecklistOutlineRegular, IconDeliverDocRegular, IconAlarmClockOutlineRegular, IconCloseOutlineRegular, IconRefreshOutlineRegular, IconSettingsOutlineMedium, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { localDate, taskMatches } from './presentation.js'
import { BillsPage, BillEditor } from './bills.jsx'
import { TasksPage } from './tasks-page.jsx'
import { CalendarPage, Categories } from './calendar-page.jsx'
import { TaskEditor, CalendarEditor } from './organizer-editors.jsx'

function CalendarIcon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="16" rx="2.5" /><path d="M7.5 3v4m9-4v4m-13 4h17M8 15h2m4 0h2m-8 3h2" /></svg>
}
function BillIcon({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-3-2-4 2-4-2-3 2V4.5a1 1 0 0 1 1-1Z" /><path d="M9 8h6m-6 4h6m-6 4h3" /></svg>
}

export const applicationViews = [
  { id: 'alcor-tasks', label: '事务', icon: IconChecklistOutlineRegular },
  { id: 'alcor-calendar', label: '日程', icon: CalendarIcon },
  { id: 'alcor-briefing', label: '简报', icon: IconDeliverDocRegular },
  { id: 'alcor-bills', label: '账单', icon: BillIcon },
  { id: 'alcor-knowledge', label: '知识库', icon: IconFolderOpenRegular },
  { id: 'alcor-schedules', label: '自动化', icon: IconAlarmClockOutlineRegular },
].map(item => ({ ...item, group: '应用' }))

export { localDate } from './presentation.js'
const localTime = value => { const date = new Date(value); return `${localDate(date)}T${date.toTimeString().slice(0, 5)}` }
const kindFor = { 'alcor-tasks': 'task', 'alcor-calendar': 'event', 'alcor-briefing': 'briefing', 'alcor-bills': 'bill' }
const titles = { task: '事务', event: '日程', bill: '账单' }

function BatchDeleteReceipt({ items, retry, dismiss, busy }) {
  const retryable = retryableDeletionItems(items)
  const allDeleted = items.every(item => item.status === 'deleted')
  return <Notice tone={allDeleted ? 'success' : 'warning'} role="status" actions={<>
    {retryable.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => retry(retryable)}>继续删除未开始的项目</Button>}
    <Button size="sm" variant="ghost" aria-label="关闭结果" title="关闭结果" disabled={busy} onClick={dismiss}>
      <IconCloseOutlineRegular size={14} aria-hidden="true" />
    </Button>
  </>}>
    <div className="alcor-delete-receipt-summary">
      <strong>批量删除结果</strong>{allDeleted && <span>已删除 {items.length} 项</span>}
    </div>
    {!allDeleted && <ul className="alcor-delete-receipt-list" role="list">
      {deletionGroups(items).map(({ status, label, items: group }) => <li key={status}>
        {label} {group.length} 项{status !== 'deleted' && `：${group.map(item => item.title).join('、')}`}
      </li>)}
    </ul>}
  </Notice>
}

export function BusinessDesk({ view, api, currentSession, startSession, openSession }) {
  const remembered = organizerViewState(api, view)
  const [billSettings,setBillSettings]=useState(null)
  useEffect(()=>setBillSettings(null),[view])
  const billGear=useRef(null)
  const previousTop=useRef(0)
  function manageBills(target) {
    const scroller=page.current?.closest('.alcor-desk')
    if(target)previousTop.current=scroller?.scrollTop??0
    setBillSettings(target)
    requestAnimationFrame(()=>{
      if(scroller)scroller.scrollTop=target?0:previousTop.current
      if(!target)billGear.current?.focus({preventScroll:true})
    })
  }
  const [taskView, setTaskView] = useRememberedState(remembered, 'taskView', 'today')
  const page = useRef(null)
  const [localData, setData] = useState({ records: [], jobs: [], schedules: [] })
  const [loading, setLoading] = useState(true)
  useLayoutEffect(() => {
    const scroller = page.current?.closest('.alcor-desk')
    if (loading || !scroller) return
    scroller.scrollTop = remembered.scroll ?? 0
    const rememberScroll = () => { remembered.scroll = scroller.scrollTop }
    scroller.addEventListener('scroll', rememberScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', rememberScroll)
  }, [loading, remembered])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleteReceipt, setDeleteReceipt] = useState(null)
  const [busy, setBusy] = useState(false)
  const [completing, setCompleting] = useState(null)
  const [editor, setEditor] = useState(null)
  const pendingBillDelete = useRef(null), billDeleteEpoch = useRef(0), billDeleteInFlight = useRef(false)
  useEffect(() => () => {
    billDeleteEpoch.current++
    const ticket = pendingBillDelete.current; pendingBillDelete.current = null
    if (ticket) void api.cancelPageDelete({ ticket }).catch(() => {})
  }, [api, view, editor?.id, editor?.business?.revision])
  const [details, setDetails] = useState(null)
  const [editorDirty, setEditorDirty] = useState(false)
  const [pendingPanelAction, setPendingPanelAction] = useState(null)
  const panelTrigger = useRef(null)
  useEffect(() => {setEditorDirty(false)},[editor])
  useEffect(() => { setDetails(null) },[view])
  const [categories, setCategories] = useState([])
  const [taskCategories, setTaskCategories] = useState([])
  const [creationType, setCreationType] = useState('event')
  const [settingsView, setSettingsView] = useState(null)
  const organizerSettings = settingsView === view
  const organizerGear = useRef(null)
  useEffect(() => setSettingsView(null), [view])
  function showOrganizerSettings(open) {
    const scroller = page.current?.closest('.alcor-desk')
    if (open) previousTop.current = scroller?.scrollTop ?? 0
    setSettingsView(open ? view : null)
    requestAnimationFrame(() => {
      if (scroller) scroller.scrollTop = open ? 0 : previousTop.current
      if (!open) organizerGear.current?.focus({preventScroll:true})
    })
  }
  const [reloadKey, setReloadKey] = useState(0)
  const kind = kindFor[view]
  const appleOnly = macOrganizer(api)
  const [appleTasks,setAppleTasks] = useState([])
  const [sourceError,setSourceError] = useState('')
  const data = {...localData, records:[...localData.records,...appleTasks]}
  const current = applicationViews.find(item => item.id === view)
  async function unwrap(promise) {
    const result = await promise
    if (!result.ok) throw new Error(result.error?.message || '操作结果未确认，请先核对当前状态。')
    return result.value
  }
  const sourceRevision = appleRevision(taskCategories)
  const connected = !!sourceRevision || (kind === 'event' && categories.some(row=>row.apple?.direct))
  useEffect(() => {
    if (!api.appleSource || !['task','event'].includes(kind)) return
    let timer
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void refresh(), 350)
    }
    const focus = () => { if (connected && document.visibilityState === 'visible') schedule() }
    window.addEventListener('alcor-sources-changed',schedule)
    window.addEventListener('focus',focus)
    document.addEventListener('visibilitychange',focus)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('alcor-sources-changed',schedule)
      window.removeEventListener('focus',focus)
      document.removeEventListener('visibilitychange',focus)
    }
  }, [api,kind,connected])
  // Don't turn the four-second local polling loop into a full EventKit scan.
  useEffect(() => {
    if (kind !== 'task' || !api.appleSource || !sourceRevision) {
      setAppleTasks([]); setSourceError('')
      if (kind === 'task' && api.appleSource) setDetails(previous => refreshTaskDetails(previous,[]))
      return
    }
    let disposed = false
    unwrap(api.appleSource({action:'tasks',domain:'tasks'})).then(rows => {
      if (disposed) return
      setSourceError('')
      const records = rows.map(appleTaskRecord)
      setAppleTasks(records)
      setDetails(previous => refreshTaskDetails(previous,records))
    }).catch(error => {
      if (!disposed) { setAppleTasks([]); setDetails(previous => refreshTaskDetails(previous,[])); setSourceError(error.message) }
    })
    return () => { disposed = true }
  }, [api,kind,reloadKey,sourceRevision])
  async function refresh() {
    if (kind === 'bill') { setLoading(false); setReloadKey(n => n + 1); return }
    try { const [value, groups, lists] = await Promise.all([unwrap(api.read({skipBills:true})), unwrap(api.business({ domain: 'calendar', method: 'categories' })), unwrap(api.business({ domain: 'tasks', method: 'categories' }))]); setData(value); setCategories(groups); setTaskCategories(lists); setLoading(false); setReloadKey(previous => previous + 1) }
    catch { setLoading(false); setError('连接中断或业务服务不可用，请刷新重试。') }
  }
  useEffect(() => {
    if (kind === 'bill') { setLoading(false); return }
    let disposed = false
    const load = async () => {
      try { const [value, groups, lists] = await Promise.all([unwrap(api.read({skipBills:true})), unwrap(api.business({ domain: 'calendar', method: 'categories' })), unwrap(api.business({ domain: 'tasks', method: 'categories' }))]); if (!disposed) { setData(value); setCategories(groups); setTaskCategories(lists); setLoading(false) } }
      catch { if (!disposed) { setLoading(false); setError('连接中断或业务服务不可用，请刷新重试。') } }
    }
    void load()
    const interval = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 4000)
    return () => { disposed = true; clearInterval(interval) }
  }, [api,kind])
  async function run(operation, success = '已保存') {
    setBusy(true); setError(''); setNotice('')
    try { const value = await unwrap(operation()); await refresh(); setNotice(typeof success === 'function' ? success(value) : success); return value ?? true }
    catch (failure) { setError(failure.message || '操作失败，请刷新核对。'); return null }
    finally { setBusy(false) }
  }
  const records = data.records.filter(item => item.kind === kind && !item.archived).sort((a, b) => kind === 'briefing' ? b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt))
  function edit(record) { setEditor(record.kind === 'event' && !record.allDay ? { ...record, start: localTime(record.start), end: localTime(record.end) } : record) }
  function requestPanel(action) {
    if (busy) return
    if (!document.activeElement?.closest('.alcor-calendar-record-panel')) panelTrigger.current=document.activeElement
    if (['event','task'].includes(kind) && editor !== null && editorDirty) {setPendingPanelAction({apply:action});return}
    action()
  }
  function create(day, hour = 9) {
    const hidden = remembered.hiddenGroups ?? []
    const visible = categories.filter(group => group.id !== 'china_holidays' && !hidden.includes(group.id))
    const calendarDestination = hidden.length && visible.length === 1 ? visible[0].id : undefined
    requestPanel(() => {setDetails(null); setCreationType(kind); const start = day ? new Date(`${day}T${String(hour).padStart(2, '0')}:00`) : null; setEditor(start ? { calendarDestination, title: '', details: '', start: localTime(start), end: localTime(new Date(start.getTime() + 3600000)), allDay: false } : {calendarDestination}) })
  }
  const mutate = (domain, method, arguments_, success, reminderPreferences) => run(() => api.business({
    domain, method, arguments: arguments_, requestId: crypto.randomUUID(), ...(reminderPreferences ? { reminderPreferences } : {}),
  }), value => {
    if (kind === 'task' && domain === 'tasks' && arguments_.todo_id && value?.apple?.direct) {
      setDetails(previous => refreshTaskDetails(previous,[appleTaskRecord(value)],arguments_.todo_id))
    }
    return typeof success === 'function' ? success(value) : success ?? '已保存'
  })
  const editorSaved = preferences => value => Object.values(preferences ?? {}).some(Boolean)
    && (!value.apple?.apple_id || value.apple_pending?.length) ? '已保存，等待 Apple 同步后启用消息提醒' : '已保存'
  const commitDelete = async ticket => { const result = await run(() => api.commitPageDelete({ ticket }), '已删除'); if (result?.status === 'needs_review') setNotice(result.message || '删除结果尚未确认，请先核对。'); else if (result?.pending) setNotice('删除已确认，等待同步；可在 Apple 同步中取消此次操作。'); else if (result?.apple_unchanged) setNotice('已停止导入并删除本地分类，Apple 内容未改动。'); return result }
  function batchDelete(domain, ids, retry) {
    if (busy) return
    return run(async () => {
      const selection = retry && ids.length === 1 ? { id: ids[0] } : { ids }
      const { ticket } = await unwrap(api.preparePageDelete({ domain, kind: 'item', ...selection }))
      const previous = retry && deleteReceipt?.domain === domain ? deleteReceipt.items : []
      const markUnknown = () => {
        if (!retry) return
        const items = retry.map(item => ({ ...item, status: 'needs_review' }))
        setDeleteReceipt({ domain, items: mergeDeletionReceipt(previous, { items }, retry) })
      }
      try {
        const response = await api.commitPageDelete({ ticket })
        if (response.ok) setDeleteReceipt({ domain, items: mergeDeletionReceipt(previous, response.value, retry) })
        else if (response.error?.message !== '删除已取消或未获确认，未执行。') markUnknown()
        return response
      } catch (error) { markUnknown(); throw error }
      finally { void api.cancelPageDelete({ ticket }).catch(() => {}) }
    }, '')
  }
  function inspect(record, remove, viewTree, trigger) {requestPanel(() => {if (trigger?.isConnected) panelTrigger.current=trigger.matches('button,[tabindex]') ? trigger : trigger.querySelector('button');setEditor(null);setError('');setDetails({record,remove,viewTree})})}
  useEffect(()=>{
    if (kind!=='task'||!remembered.mailTask) return
    const task=records.find(row=>recordId(row)===remembered.mailTask || row.id===remembered.mailTask)
    if (!task) return
    delete remembered.mailTask
    inspect(task)
  },[kind,data,remembered])
  function editRecord(record, trigger) {requestPanel(() => {if (trigger?.isConnected) panelTrigger.current=trigger.matches('button,[tabindex]') ? trigger : trigger.querySelector('button');if (kind !== 'task' || !details || recordId(details.record) !== recordId(record)) setDetails(null);void loadEditor(record)})}
  async function loadEditor(record) {
    if (record.kind==='task' && !data.records.some(item => item.kind==='task' && item.id===recordId(record))) {
      try {
        const raw=await unwrap(api.business({domain:'tasks',method:'get_todo',arguments:{todo_id:recordId(record)}}))
        edit({...record,id:raw.id,title:raw.title,details:raw.notes,due:raw.due_on,business:raw})
      } catch (failure) { setError(failure.message) }
    } else edit(recordEditTarget(record,data.records))
  }
  async function copyRecord(record) {
    setError(''); setNotice('')
    try { await navigator.clipboard.writeText(recordClipboardText(record)); setNotice('已拷贝文本') }
    catch { setError('拷贝未完成，请检查剪贴板访问后重试。') }
  }
  function moveRecord(record, category_id) {
    if (record.kind==='event' && recordRepeats(record)) {
      const selected=recordEditTarget(record,data.records)
      requestPanel(() => {setDetails(null);edit({...selected,business:{...selected.business,category_id}})})
      return
    }
    return record.kind==='task' ? mutate('tasks','set_todo_category',{todo_id:recordId(record),category_id},'清单已更新') : mutate('calendar','set_event_category',{id:recordId(record),category_id},'日历已更新')
  }
  async function completeRecord(record) {
    const args = taskCompletion(record.id.startsWith('task:') ? { ...record, id: record.business.id } : record)
    setCompleting(args.todo_id)
    try {
      return await mutate('tasks', 'complete_todo', args, value => {
        if (value?.apple_pending?.some(operation => operation.action === 'complete')) return ''
        if (value?.apple?.direct && args.completed && value.status !== 'completed') return '本次已完成，下次到期：' + value.due_on
        return args.completed ? '已完成' : '已恢复为未完成'
      })
    } finally { setCompleting(null) }
  }
  function completeTasks(items) {
    if (busy) return null
    return run(async () => {
      let completed = 0, pending = 0
      for (const item of items) {
        try {
          const result = await unwrap(api.business({ domain: 'tasks', method: 'complete_todo',
            arguments: { ...taskCompletion(item), completed: true }, requestId: crypto.randomUUID() }))
          if (result?.apple_pending?.some(operation => operation.action === 'complete')) pending++
          else completed++
        } catch (failure) {
          await refresh()
          const progress = [completed && `已完成 ${completed} 项`, pending && `等待 Apple 同步 ${pending} 项`,
            failure.message, items.length > completed+pending+1 && `未开始 ${items.length-completed-pending-1} 项`]
          throw new Error(progress.filter(Boolean).join('；'))
        }
      }
      return { ok: true, value: { completed, pending } }
    }, ({ completed, pending }) => [
      `已完成 ${completed} 项`,
      pending > 0 && `等待 Apple 同步 ${pending} 项`,
    ].filter(Boolean).join('；'))
  }

  function toggleArchive(record) { return run(() => api.archive({ id: record.id, expectedRevision: record.revision, archived: !record.archived }), record.archived ? '已恢复' : '已归档') }
  function download(content, name, type) {
    const link = document.createElement('a'); const url = URL.createObjectURL(new Blob([content], { type }))
    link.href = url; link.download = name; link.click(); URL.revokeObjectURL(url)
  }
  const primary = {task:'新建事务', event:'新建日程', bill:'记一笔'}[kind]
  const editorKind = editor?.id ? editor.kind : kind === 'event' ? creationType : kind
  function newItem() {
    requestPanel(() => {setDetails(null); setEditor(kind === 'task' ? {destination:remembered.list, ...(taskView === 'today' ? {planned_on:localDate()} : {})} : {})})
  }
  const editorContent = <>
      {kind === 'event' && editor !== null && !editor.id && <SegmentedControl id="calendar-create-type" label="创建类型" value={creationType} onChange={setCreationType} options={[{value:'event',label:'日程'}, {value:'task',label:'事务'}]} />}
      {editor !== null && <>
        {(kind === 'task' || kind === 'event' && (!editor.id || editor.kind === 'task')) && <div className="alcor-record-form" hidden={editorKind !== 'task'}><TaskEditor key={editor.id ?? 'new-task'} record={editor.id ? editor : undefined} draft={editor} calendar={kind === 'event'} categories={taskCategories} api={api} busy={busy} onDirty={() => setEditorDirty(true)} cancel={() => requestPanel(() => setEditor(null))} save={async (payload, reminders) => {
          const saved = await mutate('tasks', editor.id ? 'update_todo' : 'create_todo', editor.id ? { todo_id: editor.id, payload } : { payload }, editorSaved(reminders), reminders)
          if (!saved) return
          if (kind === 'task' && !editor.id && !taskMatches({ due: saved.due_on, business: saved }, taskView, new Date())) setTaskView('all')
          setEditor(null)
        }} /></div>}
        {kind === 'event' && (!editor.id || editor.kind === 'event') && <div className="alcor-record-form" hidden={editorKind !== 'event'}><CalendarEditor key={editor.id ?? 'new-event'} record={editor.id ? editor : undefined} draft={editor} categories={categories} api={api} busy={busy} onDirty={() => setEditorDirty(true)} cancel={() => requestPanel(() => setEditor(null))} save={async (payload, reminders) => { if (await mutate('calendar', editor.id ? 'update_event' : 'create_event', editor.id ? { id: editor.id, patch: payload } : payload, editorSaved(reminders), reminders)) setEditor(null) }} /></div>}
        {kind === 'bill' && <BillEditor api={api} key={editor.id ?? 'new'} record={editor.id ? editor : undefined} busy={busy} cancel={() => requestPanel(() => setEditor(null))} save={async payload => { if (await mutate('bills', editor.id ? 'update_ledger' : 'create_ledger', editor.id ? { id: editor.id, patch: payload, expectedRevision: editor.business.revision } : payload)) setEditor(null) }} remove={async () => { if (billDeleteInFlight.current) return; billDeleteInFlight.current = true; const epoch = billDeleteEpoch.current; try { const result = await run(async () => {
          const preview = await unwrap(api.preparePageDelete({ domain: 'bills', kind: 'item', id: editor.id, expectedRevision: editor.business.revision }))
          if (epoch !== billDeleteEpoch.current) { void api.cancelPageDelete({ ticket: preview.ticket }).catch(() => {}); throw new Error('账单已切换，请重新确认。') }
          pendingBillDelete.current = preview.ticket
          try { return await api.commitPageDelete({ ticket: preview.ticket }) }
          finally { if (pendingBillDelete.current === preview.ticket) pendingBillDelete.current = null }
        }, '已删除'); if (result) setEditor(null) } finally { billDeleteInFlight.current = false } }} archive={async () => { if (await toggleArchive(editor)) setEditor(null) }} />}
      </>}
      {error && <Notice tone="error">{error}</Notice>}
  </>
  const panelOpen = ['event','task'].includes(kind) && (details !== null || editor !== null)
  const taskPageProps = {commitDelete,batchDelete:ids => batchDelete('tasks',ids),batchComplete:completeTasks,records,view:taskView,setView:setTaskView,categories:taskCategories,select:(record,remove,trigger) => record ? inspect(record,remove,undefined,trigger) : requestPanel(() => {setEditor(null);setDetails(null)}),copy:copyRecord,move:moveRecord,edit:editRecord,toggle:completeRecord,mutate:(method,args,success) => mutate('tasks',method,args,success ?? (method === 'delete_todo' ? '已删除' : '已保存')),api,reloadKey,busy,completing,loading,error}
  const taskDetail = details?.record.kind === 'task' ? data.records.find(item => item.kind === 'task' && item.id === recordId(details.record)) ?? details.record : null
  const panelTitle = editor !== null ? `${editor.id ? '编辑' : '新增'}${titles[editorKind]}` : details?.record.kind === 'task' ? '事务详情' : '日程详情'
  const focused = editor ?? details?.record
  const settingsTitle = kind === 'task' ? (appleOnly ? '清单权限' : '清单管理') : (appleOnly ? '日历权限' : '分类管理')
  return <>
    {organizerSettings && <ModuleSettings name={current.label} busy={busy} onBack={()=>showOrganizerSettings(false)}>
      <h2>{settingsTitle}</h2>
      {appleOnly ? <div className="alcor-dev">
        <AppleAccess domain={kind === 'task' ? 'tasks' : 'calendar'} api={api} settings manage />
      </div> : <section className="alcor-category-dialog" aria-label={settingsTitle}>
        {kind === 'task' ? <Categories commitDelete={commitDelete} failure={error} api={api} categories={taskCategories} counts={Object.fromEntries(taskCategories.map(group => [group.id, data.records.filter(item => item.kind === 'task' && item.business.category_id === group.id).length]))} task busy={busy} mutate={(method, args) => mutate('tasks', method, method === 'cancel_apple_operation' ? args : method === 'create_category' ? {payload: args} : method === 'update_category' ? {category_id: args.id, payload: args.patch} : {category_id: args.id})} /> :
          <Categories commitDelete={commitDelete} api={api} categories={categories} busy={busy} failure={error}
            counts={Object.fromEntries(categories.map(group => [group.id, data.records.filter(item => item.kind === 'event' && item.business.category_id === group.id).length]))}
            mutate={(method,args)=>mutate('calendar', method, args)} />}
      </section>}
    </ModuleSettings>}
    <div hidden={organizerSettings} ref={page} data-alcor-bear-page={view} data-alcor-bear-record={focused?.id ? recordId(focused) : undefined} className={`alcor-business${kind === 'bill' ? ' alcor-bills-page' : kind === 'task' ? ' alcor-task-business' : ''}`}>
    {!organizerSettings && !(kind==='bill' && billSettings) && <AppHeader title={current.label} icon={current.icon}>
      <HeaderAction label="刷新" icon={IconRefreshOutlineRegular} onClick={() => { setError(''); void refresh() }} />
      <HeaderAction ref={kind === 'bill' ? billGear : organizerGear} label={current.label + '设置'} icon={IconSettingsOutlineMedium}
        disabled={busy} onClick={()=>kind === 'bill' ? manageBills({}) : showOrganizerSettings(true)} />
      {primary && <HeaderAction primary label={primary} disabled={loading || busy}
        onClick={()=>kind === 'task' ? newItem() : create()} />}
    </AppHeader>}
    <div className="alcor-page-feedback">
      {kind === 'task' && <AppleAccess domain="tasks" api={api} revision={reloadKey} readError={sourceError} operationError={error} refresh={refresh} />}
      {loading && <Notice role="status">正在读取已保存记录…</Notice>}
      {error && <Notice tone="error" className="alcor-error" actions={error.includes('Apple') &&
        <Button variant="outline" disabled={busy} onClick={()=>{setError('');void refresh()}}>刷新核对</Button>}>{error}</Notice>}
      {notice && <Notice tone="success" role="status">{notice}</Notice>}
      {deleteReceipt && deleteReceipt.domain === ({ task: 'tasks', event: 'calendar' })[kind] &&
        <BatchDeleteReceipt items={deleteReceipt.items} busy={busy} dismiss={() => setDeleteReceipt(null)}
          retry={items => batchDelete(deleteReceipt.domain, items.map(item => item.id), items)} />}
    </div>
    {['event','task'].includes(kind) && <div className={`alcor-calendar-split${kind === 'task' ? ' alcor-task-split' : ''}`} data-panel-open={panelOpen || undefined}>
      {kind === 'task' && <div className="alcor-task-workspace"><TasksPage {...taskPageProps} remembered={remembered} selectedRecord={editor ?? details?.record} /></div>}
      {kind === 'event' && <CalendarPage refresh={refresh} operationError={error} remembered={remembered} commitDelete={commitDelete} batchDelete={ids => batchDelete('calendar', ids)} selectedRecord={editor ?? details?.record} archive={toggleArchive} archived={false} templates={data.records.filter(item => ['event', 'task'].includes(item.kind))} taskCategories={taskCategories} toggle={completeRecord} edit={editRecord} inspect={inspect} copy={copyRecord} move={moveRecord} taskMutate={(method,args) => mutate('tasks',method,args)} create={create} busy={busy} loading={loading} api={api} mutate={(method, args) => mutate('calendar', method, args)} categories={categories} reloadKey={reloadKey} />}
      {panelOpen && <OrganizerRecordPanel title={panelTitle} focusKey={`${editor ? 'edit' : 'view'}:${editor?.id ?? details?.record.id ?? 'new'}`} trigger={panelTrigger} editing={editor !== null} busy={busy} close={() => requestPanel(() => {setEditor(null);setDetails(null)})}>
        {editor !== null ? <div className="alcor-calendar-panel-editor">{editorContent}</div> : kind === 'task' ? <TasksPage {...taskPageProps} detailRecord={taskDetail} selectedRecord={details?.record} /> : <OrganizerDetails inline value={details} groups={details?.record.kind === 'task' ? taskCategories : categories} busy={busy} close={() => setDetails(null)} edit={editRecord} complete={completeRecord} error={error} />}
      </OrganizerRecordPanel>}
    </div>}
    {kind === 'bill' && <BillsPage settings={billSettings} manageBills={manageBills} clearFeedback={()=>{setNotice('');setError('')}} remembered={remembered} startSession={startSession} api={api} reloadKey={reloadKey} edit={edit} archive={toggleArchive} download={download} busy={busy} loading={loading} icon={<BillIcon size={32} />} />}
    {!['event','task'].includes(kind) && <OrganizerDetails value={details} groups={details?.record.kind==='task' ? taskCategories : categories} busy={busy} close={() => setDetails(null)} edit={editRecord} complete={completeRecord} error={error} />}
    <Modal open={!['event','task'].includes(kind) && editor !== null} headless title={kind==='bill'&&!editor?.id?'记一笔':`${editor?.id ? '编辑' : '新增'}${titles[editorKind] ?? ''}`} onClose={() => { if (!busy) setEditor(null) }} className="alcor-editor-dialog">
      {editorContent}
    </Modal>
    <Modal open={!!pendingPanelAction} title="放弃未保存的修改？" onClose={() => setPendingPanelAction(null)}><Notice tone="warning">当前修改尚未保存。</Notice><div className="alcor-actions"><Button variant="outline" onClick={() => setPendingPanelAction(null)}>继续编辑</Button><Button variant="primary" onClick={() => {const action=pendingPanelAction.apply;setPendingPanelAction(null);setEditorDirty(false);action()}}>放弃修改</Button></div></Modal>
    </div>
  </>
}
