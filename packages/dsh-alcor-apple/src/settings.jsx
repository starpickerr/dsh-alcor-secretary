import { macOrganizer } from './client.js'
import React, { useEffect, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'

const permissions = {
  full_access: '已允许完整访问', not_determined: '尚未授权', denied: '已拒绝',
  write_only: '仅可写入', restricted: '访问受限', unsupported: '当前系统不支持',
  helper_missing: 'Alcor 内置 Apple 服务不可用', unknown: '无法确认权限',
}

function SourcePicker({task, title, state, run, busy, expanded}) {
  const {groups, selected, legacy, authorization, appleOnly} = state
  const blocked = legacy.bindings || legacy.pending
  const missing = Object.entries(selected).filter(([id]) => !groups.some(g => g.id === id))
  const rows = [...groups.filter(row => expanded || selected[row.id]),...missing.map(([id,row]) => ({...row,id,missing:true}))]
  return <>
    {!!blocked && <p role="alert">旧版关联 {legacy.bindings} 项，待确认 {legacy.pending} 项{task && !appleOnly && '，与旧快照的完成状态差异 '+legacy.completionDifferences+' 项'}。对账完成前保留原数据，不启用直连。</p>}
    {appleOnly && !blocked && legacy.stored > 0 && <p>旧库仍保留 {legacy.stored} 项，未导入 Apple。</p>}
    {expanded && !rows.length && <p>没有可用来源</p>}
    {rows.map(row =>
      <div className="dev-line dev-entry" key={row.id}>
        <div>{row.title}<small>{row.source}{row.missing && (expanded || authorization !== 'full_access') ? ' · 暂不可用' : ''}</small></div>
        {!expanded && authorization === 'full_access'
          ? <small>{selected[row.id]?.access === 'write' ? '读写' : '只读'}</small>
          : <select aria-label={title+' · '+row.title} disabled={busy}
          value={selected[row.id]?.access ?? 'off'} onChange={e=>run('select',row.id,e.target.value)}>
          <option value="off">不连接</option>
          <option value="read" disabled={!!blocked || row.missing}>只读</option>
          <option value="write" disabled={!!blocked || !row.writable || row.missing}>读写</option>
        </select>}
      </div>)}
  </>
}

const writeNote = '选择「读写」后，修改和删除会直接作用于 Apple 原件。'

export function AppleAccess({api,domain,settings=false,manage=false,refresh,revision,readError,operationError}) {
  const [state,setState] = useState(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [expanded,setExpanded] = useState(false)
  const pending = useRef(false)
  const previous = useRef(null)
  const supported = !globalThis.__ALCOR_STANDALONE_APPLE__ && api?.appleSource && (globalThis.__ALCOR_DEV__ || /Mac/.test(globalThis.navigator?.platform ?? ''))
  const appleOnly = macOrganizer(api)
  const task = domain === 'tasks'
  const name = task ? '提醒事项' : '日历'
  const title = 'Apple '+name
  const group = task ? '清单' : '日历'

  async function run(action,groupId,access) {
    if (pending.current) return
    pending.current = true
    setBusy(true); setError('')
    try {
      const result = await api.appleSource({domain,action,...(groupId ? {group:groupId} : {}),...(access ? {access} : {})})
      if (!result.ok) throw Error(result.error?.message || '未能连接 Apple。')
      const next = {...result.value}
      const last = previous.current
      const changed = last && (last.authorization !== next.authorization || last.mode !== next.mode)
      // A focus check or disconnect must not close an open picker or fetch a new catalog.
      if (!appleOnly && last && !changed && (action === 'state' || access === 'off' || (action === 'default' && groupId === 'local'))) next.groups = last.groups
      previous.current = next
      setState(next)
      setExpanded(open => next.authorization === 'full_access' &&
        (appleOnly ? manage || action === 'select' || action === 'catalog' || open :
          ['authorize','catalog','select'].includes(action) || (open && !changed)))
      if (settings && ['select','default'].includes(action)) window.dispatchEvent(new Event('alcor-sources-changed'))
      if (action === 'select' || changed) refresh?.()
    } catch (failure) { setError(failure.message) }
    finally { pending.current = false; setBusy(false) }
  }

  useEffect(() => {
    if (!supported) return
    const check = () => void run('state')
    check()
    window.addEventListener('focus',check)
    return () => window.removeEventListener('focus',check)
  },[api,domain,supported,revision,readError,operationError])

  if (!supported) return null
  const {authorization,mode,selected={},dismissed} = state ?? {}
  const full = authorization === 'full_access'
  const connected = Object.keys(selected).length > 0
  const destination = Object.keys(selected).find(id => selected[id].default) || 'local'
  const mock = mode === 'mock'
  const prompt = authorization === 'not_determined'
  const denied = authorization === 'denied' || authorization === 'write_only'
  const status = mock ? '模拟模式' : !state ? (error ? '检查失败' : '检查中…') : permissions[authorization] ?? permissions.unknown
  const app = mode === 'daily' ? 'Alcor' : 'Alcor Dev'
  const explanation = denied
    ? '在「系统设置 → 隐私与安全性 → '+name+'」中允许 '+app+' 完整访问。'
    : authorization === 'restricted' ? '系统限制了访问，请检查屏幕使用时间或设备管理限制。'
    : appleOnly ? (prompt ? '允许完整访问后，Alcor 将直接使用系统'+name+'。' :
        full ? (mock ? 'Dev 使用模拟数据，不访问系统'+name+'。' : mode === 'read' ? '仅可读取系统'+name+'，不会写回 Apple。' : mode === 'scope' ? '仅读写开发环境中选定的来源，更改会同步。' : '直接使用系统'+name+'，更改会写回 Apple。') :
        '请检查 Apple 组件和系统权限。')
    : prompt ? '读取已有'+name+'需要完整访问。授权后再选择'+group+'，也可以只用本地数据。'
    : full ? '只显示你选择的'+group+'。'+(mode === 'read' ? '开发环境仅允许读取。' : writeNote)
    : '请检查 Apple 组件和系统权限。本地数据仍可使用。'
  const action = full ? 'catalog' : prompt ? 'authorize' : denied ? 'privacy' : 'state'
  const label = appleOnly && full ? (expanded ? '刷新' : group+'权限') : full ? (expanded ? '刷新' : (connected ? '管理' : '选择')+group) : prompt ? '允许访问' : denied ? '前往系统设置' : '重新检查'
  const button = <Button variant={settings ? 'outline' : 'primary'} disabled={busy} onClick={()=>run(action)}>{label}</Button>
  const picker = state && <SourcePicker {...{task,title,state,run,busy,expanded}} />
  const failure = error && <p role="alert">{error}</p>
  if (appleOnly && !settings) {
    if (error || (readError && full)) return <Notice tone="error">{error || readError}</Notice>
    if (!state || dismissed && prompt) return null
    if (full) {
      if (state.legacy.bindings || state.legacy.pending) return <Notice tone="warning">旧版{group}有未完成的迁移，请先核对。原库已保留。</Notice>
      if (!connected) return <Notice tone="warning">没有可用的 Apple {group}，请检查{group}权限。</Notice>
      return null
    }
    return <Notice tone={prompt ? 'info' : 'warning'} role="status" actions={<>
      {prompt && <Button variant="ghost" disabled={busy} onClick={()=>run('dismiss')}>稍后</Button>}
      {button}
    </>}>
      <strong>{title} · {status}</strong><p>{explanation}</p>
    </Notice>
  }
  if (settings) return <section className="alcor-apple-source" aria-label={title}>
    <div className="dev-line"><h3>{title}</h3><span data-ready={full}>{status}</span>{(state || error) && button}</div>
    {state && <p>{mock ? '仅使用测试数据，不访问系统'+name+'。' : explanation}</p>}
    {!appleOnly && state && <label className="dev-line alcor-destination">
      {task ? '新建事务默认存储' : '新建日程默认存储'}
      <select aria-label={task ? '新建事务默认存储' : '新建日程默认存储'} disabled={busy}
        value={destination} onChange={event=>run('default',event.target.value)}>
        <option value="local">Alcor 本地</option>
        {Object.entries(selected).filter(([,row])=>row.access==='write').map(([id,row])=>
          <option key={id} value={id} disabled={!full}>{row.title} · {row.source}{!full ? '（不可用）' : ''}</option>)}
      </select>
    </label>}
    {failure}{picker}
  </section>

  if (!state || mock || (!expanded && (connected ? full : dismissed))) {
    const message = error || readError
    return message ? <Notice tone="error">{message}</Notice> : null
  }
  if (expanded) return <Modal open title={'选择'+title+(task ? '清单' : '')} closeLabel="关闭来源选择" onClose={()=>{if (!busy) setExpanded(false)}}>
    <div className="alcor-dev alcor-apple-picker"><p>{explanation}</p>{picker}{failure}</div>
    <div className="alcor-actions"><Button variant="primary" disabled={busy} onClick={()=>setExpanded(false)}>完成</Button></div>
  </Modal>
  return <Notice tone={full || prompt ? 'info' : 'warning'} role="status" actions={<>
    {!connected && <Button variant="ghost" disabled={busy} onClick={()=>run('dismiss')}>暂不连接</Button>}
    {button}
  </>}>
    <strong>{full || prompt ? '连接 '+title : title+' · '+status}</strong>
    <p>{explanation}</p>{failure}
  </Notice>
}

export function AppleSourceSettings({api}) {
  if (globalThis.__ALCOR_STANDALONE_APPLE__) return <section className="alcor-settings-content alcor-dev">
    <h2>数据来源</h2>
    <Notice>Apple 日历与提醒事项由独立插件管理。切换到内置服务前，请核对旧版关联，停用独立插件并重启。</Notice>
  </section>
  return <section className="alcor-settings-content alcor-dev" aria-label="数据来源">
    <h2>数据来源</h2>
    {!macOrganizer(api) && <section className="alcor-apple-source">
      <div className="dev-line"><h3>Alcor 本地</h3><span data-ready="true">始终可用</span></div>
      <p>本地事务和日程保存在 Alcor，不需要 Apple 授权。</p>
    </section>}
    <AppleAccess domain="tasks" api={api} settings/>
    <AppleAccess domain="calendar" api={api} settings/>
  </section>
}
