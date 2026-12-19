import { macOrganizer, newDestination } from './organizer-actions.js'
import { Notice } from './notice.jsx'
import { repeatDraft, repeatPayload, repeatOptions } from './task-frequency.js'
import React, { useEffect, useState } from 'react'
import { Button, Input, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import { Field } from './business-pages.jsx'
import { arrayValue, dateTimeDraft, dateTimeInZone, calendarDraftTimes, midnight } from './organizer-forms.js'
import { localDate } from './presentation.js'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
function CalendarSwitch({ label, checked, onChange, disabled }) {
  return <div className="alcor-calendar-switch-row"><span>{label}</span><button type="button" role="switch" className="alcor-briefing-toggle" aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}><span /></button></div>
}
function TaskRepetition({ value, set, disabled }) {
  const frequency = value.repeat_mode === 'custom' ? value.repeat_frequency : value.repeat_mode
  return <fieldset className="alcor-task-repetition" disabled={disabled}><Field label="频率"><select value={value.repeat_mode} onChange={event => set('repeat_mode', event.target.value)}>{Object.entries(repeatOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
    {value.repeat_mode === 'custom' && <div className="alcor-repeat-interval"><span>每</span><Input aria-label="重复间隔" required type="number" min={1} max={99} value={value.repeat_interval} onChange={event => set('repeat_interval', event.target.value)} /><select aria-label="重复单位" value={value.repeat_frequency} onChange={event => set('repeat_frequency', event.target.value)}>{Object.entries({ daily: '天', weekly: '周', monthly: '月', yearly: '年' }).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div>}
    {frequency === 'weekly' && <div className="alcor-repeat-weekdays" role="group" aria-label="重复星期">{['一','二','三','四','五','六','日'].map((day, index) => <Checkbox key={day} label={`周${day}`} checked={value.repeat_days.includes(index)} onChange={checked => set('repeat_days', checked ? [...value.repeat_days, index].sort() : value.repeat_days.filter(item => item !== index))} />)}</div>}
    {value.repeat_mode !== 'none' && <Field label="结束日期"><Input type="date" min={value.due_on || undefined} value={value.repeat_until} onChange={event => set('repeat_until', event.target.value)} /></Field>}
  </fieldset>
}

const repeats = { none: '不重复', daily: '每天', weekly: '每周', monthly: '每月', yearly: '每年' }
function Repetition({ value, set }) {
  return <><Field label="重复频率"><select value={value.repeat_frequency} onChange={event => set('repeat_frequency', event.target.value)}>{Object.entries(repeats).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>{value.repeat_frequency !== 'none' && <><Field label="重复截止日期"><Input type="date" value={value.repeat_until ?? ''} onChange={event => set('repeat_until', event.target.value)} /></Field>{value.repeat_frequency === 'weekly' && <fieldset className="alcor-repeat-days"><legend>每周重复日（留空沿用开始日期）</legend>{['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map((label, index) => <Checkbox key={label} label={label} checked={value.repeat_days.includes(index)} onChange={checked => set('repeat_days', checked ? [...value.repeat_days, index] : value.repeat_days.filter(day => day !== index))} />)}</fieldset>}</> }</>
}

const channelLabels = { wechat: '微信通道', qq: 'QQ 通道' }
const appleAlarmChanges = (alarms, original) => JSON.stringify(alarms) === JSON.stringify(original ?? []) ? {} : { alarms }
const deliveryLabels = { pending: '待发送', sending: '发送中', sent: '已发送', failed: '未发送', unknown: '结果未知', expired: '已过期', cancelled: '已取消' }

function useChannelReminders(api, domain, id, onDirty) {
  const [loaded, setLoaded] = useState(null)
  const [failed, setFailed] = useState(false)
  const [edits, setEdits] = useState({})
  useEffect(() => {
    let active = true
    api.business({ domain, method: 'reminder_channels', arguments: id ? { id } : {} })
      .then(result => {
        if (!result.ok) throw new Error('消息提醒配置不可用')
        if (active) setLoaded(result.value)
      })
      .catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [api, domain, id])
  return {
    loaded,
    failed,
    edits,
    change(channel, value) {
      onDirty?.()
      setEdits(previous => ({ ...previous, [channel]: value }))
    },
    preferences() {
      if (!Object.keys(edits).length) return undefined
      return Object.fromEntries(Object.entries(edits).map(([channel, local]) => [channel, local === null ? null : {
        at: dateTimeInZone(local.slice(0, 10), local.slice(11), zone),
        grant: loaded.grants[channel],
      }]))
    },
  }
}

function ReminderFields({raw, value, set, channels, direct}) {
  const alarms = value.alarms ?? []
  const waitingForApple = !raw.apple?.apple_id || raw.apple.planned || raw.apple_pending?.length
  return <section className="alcor-calendar-form-card">
    <h3>链接与提醒</h3>
    <Field label="URL"><Input type="url" value={value.url} onChange={event => set('url', event.target.value)} /></Field>
    <CalendarSwitch label="浮动时间（跟随当前时区）" checked={value.floating} onChange={checked => {
      set('floating', checked)
      if (checked) set(Object.hasOwn(value, 'repeat_timezone') ? 'repeat_timezone' : 'timezone', zone)
    }} />
    <div className="alcor-reminder-channel" role="group" aria-label="Apple 提醒">
      <div className="alcor-calendar-switch-row">
        <strong>Apple 提醒</strong>
        <Button type="button" variant="outline" disabled={alarms.length>=50}
          onClick={() => set('alarms', [...alarms, {offset:-900}])}>添加 Apple 提醒</Button>
      </div>
      {alarms.map((alarm,index) => <div className="alcor-form-grid" key={index}>
        {alarm.location ? <Notice>位置提醒 · {alarm.location.title || '已保存位置'}（请在 Apple 中编辑）</Notice>
          : alarm.absolute ? <Field label="Apple 提醒时间"><Input type="datetime-local" value={dateTimeDraft(alarm.absolute,zone)}
            onChange={event => set('alarms', alarms.map((item,i) => i === index ?
              {absolute:dateTimeInZone(event.target.value.slice(0,10),event.target.value.slice(11),zone)} : item))} /></Field>
          : <Field label="提前分钟（负数表示之后）"><Input type="number" value={-(alarm.offset ?? 0)/60}
            onChange={event => set('alarms', alarms.map((item,i) => i === index ? {offset:-Number(event.target.value)*60} : item))} /></Field>}
        {!alarm.location && <Button type="button" variant="ghost" onClick={() => set('alarms', alarms.filter((_,i) => i !== index))}>移除提醒</Button>}
      </div>)}
    </div>
    {!direct && Object.entries(channelLabels).map(([channel, label]) => {
      const saved = channels.loaded?.items.find(item => item.channel === channel)
      const edited = Object.hasOwn(channels.edits, channel)
      const local = edited ? channels.edits[channel] : saved ? dateTimeDraft(saved.due_at, zone) : null
      const available = channels.loaded?.apple && !!channels.loaded.grants[channel]
      return <div className="alcor-reminder-channel" key={channel}>
        <CalendarSwitch label={label} checked={local !== null} disabled={!available && local === null}
          onChange={checked => channels.change(channel, checked ? '' : null)} />
        {local !== null && <Field label={label + '提醒时间'}>
          <Input required type="datetime-local" value={local} disabled={!available}
            onChange={event => channels.change(channel, event.target.value)} />
        </Field>}
        {!edited && saved && <span>{saved.status === 'pending' && waitingForApple ? '等待 Apple 同步' : deliveryLabels[saved.status]}</span>}
        {channels.loaded?.apple && !available && <span>先绑定主人并允许发送</span>}
      </div>
    })}
    {!direct && Object.values(channels.loaded?.grants ?? {}).some(Boolean) && <span className="alcor-reminder-delivery-note">消息只发送至已绑定的主人私聊。</span>}
    {channels.failed && <Notice tone="error">消息提醒配置读取失败，请重新打开编辑。</Notice>}
    {!direct && channels.loaded && !channels.loaded.apple && <Notice>消息提醒需要启用 Apple 同步。</Notice>}
    {raw.attendees?.length > 0 && <details><summary>受邀人（只读）</summary>{raw.attendees.map((person,index) => <p key={index}>{person.name || person.url}</p>)}</details>}
    {raw.native_recurrence?.frequency && raw.native_recurrence.frequency !== 'none' && <Notice>Apple 重复：{repeats[raw.native_recurrence.frequency] ?? raw.native_recurrence.frequency} · 规则已保留；复杂规则请在 Apple 中编辑。</Notice>}
    {raw.apple?.issues?.map(issue => <Notice role="status" key={issue}>{issue}</Notice>)}
  </section>
}

function destinationBlocked(categories,id) {
  return id !== '__default__' && !categories.some(item => item.id === id && item.apple?.can_modify !== false && item.id !== 'china_holidays')
}

function Destination({categories,record,value,set}) {
  const current = record?.business
  const missing = value !== '__default__' && !categories.some(item=>item.id===value)
  return <select required value={value} onChange={event=>set('category_id',event.target.value)}>
    {missing && <option disabled value={value}>原存储位置不可用</option>}
    {(value === '__default__' || !categories.some(item=>!item.apple && item.id!=='china_holidays')) &&
      <option value="__default__" disabled={!!current?.apple}>Alcor 本地</option>}
    {categories.map(item => {
      const locked = item.apple?.can_modify === false || item.id === 'china_holidays'
      const crossStore = current && item.id !== current.category_id && (item.apple?.direct || current.apple?.direct)
      return <option key={item.id} value={item.id} disabled={locked || !!crossStore}>
        {item.apple ? 'Apple' : 'Alcor 本地'} · {item.display_name ?? item.name}{item.apple?.source_name ? ' · '+item.apple.source_name : ''}{locked ? '（只读）' : ''}
      </option>
    })}
  </select>
}

export function TaskEditor({ record, draft, categories = [], calendar = false, api, save, cancel, busy, onDirty }) {
  const raw = record?.business ?? {}
  const appleOnly = macOrganizer(api)
  const readOnly = raw.apple?.can_modify === false || !!raw.apple_pending?.length || !!raw.apple_history
  const [value, setValue] = useState({ url: raw.url ?? '', alarms: raw.alarms ?? [], floating: !!raw.floating, edit_scope:'this', title: record?.title ?? '', notes: record?.details ?? '', due_on: record?.due ?? (calendar ? draft?.start?.slice(0, 10) ?? localDate() : ''), due_time: raw.due_time ?? (calendar ? draft?.start?.slice(11, 16) ?? '' : ''), category_id: raw.category_id ?? newDestination(categories,draft?.destination,appleOnly), timezone: raw.timezone || zone, flagged: !!raw.flagged, priority: raw.priority ?? 0, tags: arrayValue(raw.tags).join(', '), ...repeatDraft(raw) })
  const set = (key, next) => { onDirty?.(); setValue(previous => ({ ...previous, [key]: next })) }
  const apple = raw.source_type === 'apple_reminder' || raw.native_managed || categories.find(group => group.id === value.category_id)?.apple
  const canSchedule = !calendar && !apple && value.repeat_mode === 'none'
  const routine = !calendar && !apple && value.repeat_mode !== 'none' && !value.due_time && !raw.planned_on
  const planned = value.planned_on ?? raw.planned_on ?? draft?.planned_on ?? ''
  const channels = useChannelReminders(api, 'tasks', record?.id, onDirty)
  const [error, setError] = useState('')
  const blocked = destinationBlocked(categories,value.category_id)
  return <form className={`alcor-editor alcor-task-editor${calendar ? ' alcor-calendar-editor' : ''}`} aria-label={record ? '编辑事务' : '新增事务'} onSubmit={async event => { event.preventDefault(); if (blocked) return; setError(''); const { repeat_mode,category_id,planned_on,alarms, ...fields } = value; try { await save({ ...fields, ...appleAlarmChanges(alarms, raw.alarms), ...repeatPayload(value), timezone: value.timezone, ...(category_id==='__default__' ? {} : {category_id}), ...(canSchedule ? {planned_on: planned || null} : {}), due_on: value.due_on || null, due_time: value.due_time || null, tags: value.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) }, channels.preferences()) } catch (failure) { setError(failure.message) } }}>
    <h2>{record ? '编辑事务' : '新增事务'}</h2>
    {readOnly && <Notice role="status">此项目只读或等待 Apple 确认。内容已保留。</Notice>}<fieldset className="alcor-editor-fields" disabled={readOnly || busy}><section className="alcor-calendar-form-card"><Field label="标题"><Input className="alcor-task-title-input" data-modal-autofocus required placeholder="新建事务" value={value.title} onChange={event => set('title', event.target.value)} /></Field>{!appleOnly && <Field label="事务清单"><Destination categories={categories} record={record} value={value.category_id} set={set} /></Field>}<Field label="事务详情"><textarea rows={calendar ? 2 : 4} placeholder="备注" value={value.notes} onChange={event => set('notes', event.target.value)} /></Field></section>
    <section className="alcor-calendar-form-card">
      {calendar && <div className="alcor-form-grid"><CalendarSwitch label="日期" checked={!!value.due_on} onChange={checked => { set('due_on', checked ? localDate() : ''); if (!checked) { set('due_time', ''); set('repeat_mode', 'none') } }} /><CalendarSwitch label="时间" checked={!!value.due_time} disabled={!value.due_on} onChange={checked => set('due_time', checked ? '09:00' : '')} /></div>}
      <div className="alcor-form-grid">{canSchedule && <Field label="安排日期"><Input type="date" value={planned} onChange={event => set('planned_on', event.target.value)} /></Field>}<Field label={routine ? '开始日期' : '截止日期'}><Input required={value.repeat_mode !== 'none'} type="date" value={value.due_on} onChange={event => set('due_on', event.target.value)} /></Field><Field label="截止时间"><Input type="time" disabled={!value.due_on} value={value.due_time} onChange={event => set('due_time', event.target.value)} /></Field></div>
      {calendar && <details><summary>时区</summary><Field label="时区"><Input required value={value.timezone} onChange={event => set('timezone', event.target.value)} /></Field></details>}
    </section>
    <section className="alcor-calendar-form-card"><div className="alcor-form-grid"><Field label="优先级"><select value={value.priority} onChange={event => set('priority', Number(event.target.value))}><option value="0">无</option><option value="3">高</option><option value="2">中</option><option value="1">低</option></select></Field><Field label="标签"><Input placeholder="客户, 方案" value={value.tags} onChange={event => set('tags', event.target.value)} /></Field></div>
    </section>
    {raw.source_type !== 'alcor_subtask' && <><section className="alcor-calendar-form-card"><TaskRepetition value={value} set={set} disabled={busy || !!raw.parent_id || raw.subtask_count > 0} /></section>
    <ReminderFields direct={categories.find(group=>group.id===value.category_id)?.apple?.direct} raw={raw} value={value} set={set} channels={channels} /></>}</fieldset>{blocked && !readOnly && <Notice tone="warning">{appleOnly ? 'Apple 清单或日历只读或不可用，请检查系统默认设置和权限。' : '存储位置不可用或只读，请选择其他位置。'}</Notice>}{error && <Notice tone="error">{error}</Notice>}<div className="alcor-actions"><Button type="submit" variant="primary" disabled={busy || readOnly || blocked}>保存事务</Button><Button type="button" variant="outline" disabled={busy} onClick={cancel}>取消编辑</Button></div>
  </form>
}

export function CalendarEditor({ record, draft, categories, api, save, cancel, busy, onDirty }) {
  const raw = record?.business ?? {}
  const appleOnly = macOrganizer(api)
  const readOnly = raw.apple?.can_modify === false || !!raw.apple_pending?.length || !!raw.apple_history
  const [value, setValue] = useState({ url: raw.url ?? '', alarms: raw.alarms ?? [], floating: !!raw.floating, edit_scope:'this', title: record?.title ?? '', description: record?.details ?? '', start: record ? (record.allDay ? record.start : dateTimeDraft(raw.start_at, raw.repeat_timezone || zone)) : draft?.start ?? `${localDate()}T09:00`, end: record ? (record.allDay ? record.end : dateTimeDraft(raw.end_at, raw.repeat_timezone || zone)) : draft?.end ?? `${localDate()}T10:00`, all_day: record?.allDay ?? false, location: raw.location ?? '', category_id: raw.category_id ?? newDestination(categories,draft?.calendarDestination,appleOnly), repeat_frequency: raw.repeat_frequency ?? 'none', repeat_days: arrayValue(raw.repeat_days), repeat_until: raw.repeat_until ?? '', repeat_timezone: raw.floating ? zone : raw.repeat_timezone || zone })
  const [error, setError] = useState('')
  const blocked = destinationBlocked(categories,value.category_id)
  const channels = useChannelReminders(api, 'calendar', record?.id, onDirty)
  const set = (key, next) => { onDirty?.(); setValue(previous => ({ ...previous, [key]: next })) }
  return <form className="alcor-editor alcor-calendar-editor" aria-label={record ? '编辑日程' : '新增日程'} onSubmit={async event => { event.preventDefault(); if (blocked) return; setError(''); try { await save({ title: value.title, description: value.description, location: value.location, ...(value.category_id==='__default__' ? {} : {category_id:value.category_id}), all_day: value.all_day, start_at: value.all_day ? midnight(value.start, value.repeat_timezone) : dateTimeInZone(value.start.slice(0, 10), value.start.slice(11), value.repeat_timezone), end_at: value.all_day ? midnight(value.end, value.repeat_timezone) : dateTimeInZone(value.end.slice(0, 10), value.end.slice(11), value.repeat_timezone), repeat_frequency: value.repeat_frequency, repeat_days: value.repeat_days, repeat_until: value.repeat_until || null, repeat_timezone: value.repeat_timezone, url:value.url,...appleAlarmChanges(value.alarms, raw.alarms),floating:value.floating,edit_scope:value.edit_scope }, channels.preferences()) } catch (failure) { setError(failure.message) } }}>
    <h2>{record ? '编辑日程' : '新增日程'}</h2>{readOnly && <Notice role="status">此项目只读或等待 Apple 确认。内容已保留。</Notice>}<fieldset className="alcor-editor-fields" disabled={readOnly || busy}><section className="alcor-calendar-form-card">{record && (raw.series_id || raw.native_recurrence?.frequency && raw.native_recurrence.frequency !== 'none') && <Field label="编辑范围"><select value={value.edit_scope} onChange={event => set('edit_scope',event.target.value)}><option value="this">仅本次日程</option><option value="future">本次及将来所有日程</option></select></Field>}<Field label="标题"><Input className="alcor-calendar-title-input" data-modal-autofocus required value={value.title} onChange={event => set('title', event.target.value)} /></Field>{!appleOnly && <Field label="日程分类"><Destination categories={categories} record={record} value={value.category_id} set={set} /></Field>}</section><section className="alcor-calendar-form-card"><CalendarSwitch label="全天日程" checked={value.all_day} onChange={checked => { onDirty?.(); setValue(previous => ({ ...previous, all_day: checked, ...calendarDraftTimes(previous.start, previous.end, checked) })) }} />
    <div className="alcor-form-grid"><Field label="开始"><Input required type={value.all_day ? 'date' : 'datetime-local'} value={value.start} onChange={event => set('start', event.target.value)} /></Field><Field label={value.all_day ? '结束日期（不含当天）' : '结束'}><Input required type={value.all_day ? 'date' : 'datetime-local'} value={value.end} onChange={event => set('end', event.target.value)} /></Field></div></section><section className="alcor-calendar-form-card"><Field label="地点"><Input value={value.location} onChange={event => set('location', event.target.value)} /></Field></section><section className="alcor-calendar-form-card"><details><summary>重复与时区</summary><Field label="日程时区"><Input required value={value.repeat_timezone} onChange={event => set('repeat_timezone', event.target.value)} /></Field>{!(raw.source_type === 'apple_calendar' && raw.native_recurrence?.frequency && raw.native_recurrence.frequency !== 'none') && <Repetition value={value} set={set} />}</details></section><section className="alcor-calendar-form-card"><Field label="备注"><textarea rows={3} value={value.description} onChange={event => set('description', event.target.value)} /></Field></section><ReminderFields direct={categories.find(group=>group.id===value.category_id)?.apple?.direct} raw={raw} value={value} set={set} channels={channels} /></fieldset>{blocked && !readOnly && <Notice tone="warning">{appleOnly ? 'Apple 清单或日历只读或不可用，请检查系统默认设置和权限。' : '存储位置不可用或只读，请选择其他位置。'}</Notice>}{error && <Notice tone="error">{error}</Notice>}<div className="alcor-actions"><Button type="submit" variant="primary" disabled={busy || readOnly || blocked}>保存日程</Button><Button type="button" variant="outline" disabled={busy} onClick={cancel}>取消编辑</Button></div>
  </form>
}
