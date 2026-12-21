import React, { useEffect, useState } from 'react'
import { Button, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'
import { readMail, unwrap } from './mail-session.js'

export function NetworkIcon({size = 18}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>
  </svg>
}

export function NetworkSettings({api, view}) {
  const [state, setState] = useState(null)
  const [ports, setPorts] = useState(new Map())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  function reset(next) {
    setState(next)
    setPorts(new Map(next.routes.map(({id, port}) => [id, String(port)])))
  }
  useEffect(() => {
    if (view === 'summary') return
    let active = true
    readMail(api.network({}), '读取邮箱分流').then(next => {
      if (active) reset(next)
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [api, view])
  if (view === 'summary') return '按邮箱账号选择直连或本机代理。'
  function edit(id, value) {
    const next = new Map(ports)
    if (value === null) next.delete(id)
    else next.set(id, value)
    setPorts(next)
    setSaved(false)
    setError('')
  }
  async function apply(refresh) {
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      if (refresh) reset(await readMail(api.network({}), '读取邮箱分流'))
      else {
        const routes = Array.from(ports, ([id, port]) => ({id, port:Number(port)}))
        reset(await unwrap(api.saveNetwork({expectedRevision:state.revision, routes})))
        setSaved(true)
        window.dispatchEvent(new Event('alcor:mail-access'))
      }
    } catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }
  const changed = state && (ports.size !== state.routes.length ||
    state.routes.some(({id, port}) => ports.get(id) !== String(port)))
  return <section className="alcor-source-settings alcor-mail-network" aria-label="网络">
    <h2>网络</h2>
    <header><h3>邮箱分流</h3>
      <Button variant="outline" aria-label="重新读取分流设置" disabled={busy} onClick={() => apply(true)}><IconRefreshOutlineRegular size={16}/></Button>
    </header>
    <p>收信、发信和连接测试使用同一条线路。直连沿用系统网络，仍可能经过 VPN 或 TUN。</p>
    {globalThis.__ALCOR_DEV__ && <p>当前为模拟邮箱，保存后不会联网。授权访问的邮箱使用正式版设置。</p>}
    {!state && !error && <p role="status">正在读取…</p>}
    {state && !state.accounts.length && <p>请先在「邮件 → 邮箱设置」中添加邮箱。</p>}
    {!!state?.accounts.length && <form onSubmit={event => { event.preventDefault(); if (changed && !busy) void apply(false) }}>
      {state.accounts.map(({id,user,folder,enabled}) => <div className="mail-route" key={id}>
        <div><strong>{user}</strong><small>{folder}{!enabled && ' · 已停用'}</small></div>
        <select aria-label={user+' 线路'} disabled={busy} value={ports.has(id) ? 'proxy' : 'direct'}
          onChange={e => edit(id, e.target.value === 'proxy' ? '' : null)}>
          <option value="direct">直连</option><option value="proxy">本机代理</option>
        </select>
        {ports.has(id) && <label>127.0.0.1 : <input aria-label={user+' 代理端口'} type="number" required min="1" max="65535" step="1"
          placeholder="端口" disabled={busy} value={ports.get(id)} onChange={e => edit(id, e.target.value)}/></label>}
      </div>)}
      {ports.size > 0 && <p>填写本机 HTTP CONNECT 或混合端口。代理不可用时会停止连接，不会自动切换到直连。</p>}
      <footer>{saved && <span role="status">已保存</span>}<Button type="submit" variant="primary" disabled={busy || !changed}>保存分流</Button></footer>
    </form>}
    {error && <Notice tone="error" role="alert">{error}</Notice>}
    <p>Apple 同步由 macOS 管理，模型连接由 DSH 管理。此处的设置不会改变它们的网络。</p>
  </section>
}
