import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { Button, Input, Menu, MenuItemButton, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from './notice.jsx'

const pushChannels = [['wechat', '微信'], ['qq', 'QQ']]

function TaskOption({ label, value, options, onChange, disabled, description }) {
  const [open, setOpen] = useState(false)
  const current = options.find(option => option.value === value)?.label || '工作区不可用，请重新选择'
  return <div className="alcor-briefing-task-option"><span>{label}{description && <small className="alcor-briefing-target-description">{description}</small>}</span><Menu open={open} onClose={() => setOpen(false)} portal autoFocus align="end" className="alcor-briefing-task-picker" listClassName={options.some(option => option.description) ? 'alcor-briefing-target-menu' : undefined}
    anchor={<Button type="button" variant="ghost" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} title={current} onClick={() => setOpen(value => !value)}><span>{current}</span><IconChevronDownOutlineRegular size={14} /></Button>}>
    {options.map(option => <MenuItemButton key={option.value} current={value === option.value} selected={value === option.value} disabled={option.disabled} onSelect={() => { onChange(option.value); setOpen(false) }}><span className="alcor-briefing-target-choice"><span>{option.label}</span>{option.description && <span className="alcor-briefing-target-description">{option.description}</span>}</span></MenuItemButton>)}
  </Menu></div>
}

function fields(preferences) {
  return { task_target: preferences.task_target,
    task_workspace_id: preferences.task_workspace_id, time_zone: preferences.time_zone }
}

export function BriefingTaskSettings({ api, workspaces, currentSession, zoneInput, setZoneInput, onZoneSaved }) {
  const list = useSyncExternalStore(listener => workspaces.subscribe(listener), () => workspaces.getSnapshot())
  const [settings, setSettings] = useState(null), [draft, setDraft] = useState(null)
  const [pushSelection, setPushSelection] = useState(undefined)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function load(args = {}) {
    const result = await api.business({ domain: 'briefing', method: 'generation_settings', arguments: args })
    if (!result.ok) throw new Error(result.error?.message || '生成设置暂不可用。')
    setSettings(result.value)
    setDraft(fields(result.value.preferences))
    setPushSelection(undefined)
    return result.value.preferences
  }
  useEffect(() => { load().catch(error => setError(error.message)) }, [api])
  const saved = settings && fields(settings.preferences)
  const timeZone = zoneInput ?? saved?.time_zone ?? ''
  const changedPreferences = saved && Object.fromEntries(Object.entries({ ...draft, time_zone: timeZone.trim() }).filter(([key, value]) => saved[key] !== value))
  const dirty = saved && (Object.keys(changedPreferences).length > 0 || pushSelection !== undefined)
  const currentWorkspace = list.items.find(item => item.sessionIds.includes(currentSession()))
  return <section className="alcor-briefing-task-form">
    <h2>阅读与交付</h2>
    {error && <Notice tone="error" role="alert">{error}</Notice>}
    {!draft ? <><Notice role="status">{error ? '生成设置暂不可用' : '正在读取生成设置…'}</Notice>{error && <Button variant="outline" onClick={() => { setError(''); load().catch(error => setError(error.message)) }}>重试</Button>}</> : <form onSubmit={async event => {
      event.preventDefault()
      if (!dirty || busy) return
      setBusy(true); setError('')
      try {
        if (changedPreferences.time_zone) new Intl.DateTimeFormat('zh-CN', { timeZone: changedPreferences.time_zone })
        const preferences = await load({
          ...(Object.keys(changedPreferences).length ? { preferences: changedPreferences } : {}),
          ...(pushSelection === undefined ? {} : { selection: pushSelection }),
        })
        setZoneInput(undefined)
        onZoneSaved(preferences.time_zone)
      } catch (error) {
        setError(error instanceof RangeError ? '无效的简报时区。' : error.message)
      } finally { setBusy(false) }
    }}>
      <div className="alcor-briefing-task-options">
        <TaskOption label="生成会话" disabled={busy} value={draft.task_target} options={[
          { value: 'new_once', label: '新建会话并复用', description: '首次运行时创建，之后沿用这个会话' },
          { value: 'new', label: '每次新建会话', description: '每次运行都创建独立会话' },
          ...(draft.task_target === 'current' ? [{ value: 'current', label: '当前对话', description: '沿用原有执行位置设置' }] : []),
        ]} onChange={task_target => setDraft({ ...draft, task_target })} />
        <TaskOption label="关联工作区" disabled={busy || draft.task_target === 'current'} value={draft.task_target === 'current' ? '' : draft.task_workspace_id}
          options={draft.task_target === 'current' ? [{ value: '', label: currentWorkspace?.title || '当前对话所在工作区' }] : [{ value: '', label: '当前工作区' }, ...list.items.map(item => ({ value: item.workspaceId, label: item.title }))]}
          onChange={task_workspace_id => setDraft({ ...draft, task_workspace_id })} />
        <TaskOption label="自动化简报推送" disabled={busy}
          description={settings.requiresChannelUpdate ? '更新信息通道插件后可发送正文。'
            : settings.revoked && pushSelection === undefined ? '通道授权有变，请重新选择。'
              : '仅在自动化成功保存后，以纯文本发送正文。'}
          value={(pushSelection === undefined ? settings.channel : pushSelection?.channel) ?? ''}
          options={[
            { value: '', label: '关闭' },
            ...pushChannels.map(([value, label]) => ({
              value, label, disabled: !settings.grants[value],
              ...(!settings.grants[value] ? { description: '需要绑定主人并开启发送权限' } : {}),
            })),
          ]}
          onChange={channel => {
            if (channel && !settings.grants[channel]) return
            if ((channel || null) === settings.channel && !settings.revoked) setPushSelection(undefined)
            else setPushSelection(channel ? { channel, grant: settings.grants[channel] } : null)
          }} />
        <div className="alcor-briefing-task-option">
          <span>简报时区</span>
          <div className="alcor-briefing-timezone">
            <Input aria-label="简报时区" value={timeZone} disabled={busy}
              placeholder={`跟随系统（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`} onChange={event => setZoneInput(event.target.value)} />
            {timeZone && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setZoneInput('')}>跟随系统</Button>}
          </div>
        </div>
      </div>
      {dirty && <div className="alcor-briefing-task-footer">
        <Button type="button" variant="ghost" disabled={busy} onClick={() => {
          setDraft(saved); setPushSelection(undefined); setZoneInput(undefined); setError('')
        }}>放弃</Button>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? '正在保存…' : '保存修改'}</Button>
      </div>}
    </form>}
  </section>
}
