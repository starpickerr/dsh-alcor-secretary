import { NetworkIcon, NetworkSettings } from './network-settings.jsx'
import { createMailVisibility } from './visibility.js'
import { AppHeader, HeaderAction } from '../../dsh-alcor-secretary/src/app-header.jsx'
import { MailIcon } from './mail-icon.jsx'
import noticeStyle from '../../dsh-alcor-plugin-information/src/notice.css'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'
import { checkMessage } from './check-status.js'
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Checkbox, Input, Modal, SegmentedControl, IconChevronLeftOutlineRegular, IconSettingsOutlineMedium, IconPlusOutlineRegular, IconSearchOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { createMailDesk, readMail, unwrap } from './mail-session.js'
import { LivePage } from '../../dsh-alcor-secretary/src/service-sharing.jsx'
import { MailModelSettings } from './mail-navigation.jsx'
import { mailboxKey } from './smart-mail.js'
import { MailPage } from './mail-page.jsx'
import style from '../../dsh-alcor-plugin-information/src/source-settings.css'
import mailStyle from './style.css'
import connectionStyle from '../../dsh-alcor-plugin-information/src/connection-settings.css'
import { Field } from '../../dsh-alcor-plugin-information/src/field.jsx'

const checkLabel = status => ({ ready: '收信正常', query_failed: '收信失败', disconnected: '未连接', checking: '正在测试' })[status] || '收信未测试'

const empty = () => ({ host: '', user: '', password: '', port: 993, folder: 'INBOX', enabled: true })

function MailAccount({ account, revision, writable, busy, connected, onSave, onCheck, onRemove, onCancel, onToggle, active, checkState, smtpState, checkError }) {
  const [draft, setDraft] = useState({ ...account, password: '' })
  const [expectedRevision, setExpectedRevision] = useState(revision)
  const [edited, setEdited] = useState(false)
  const reset = () => { setDraft({ ...account, password: '' }); setExpectedRevision(revision); setEdited(false) }
  // Another mailbox's save must not discard an unfinished edit or silently refresh its revision.
  useEffect(() => { if (!edited) { setDraft({ ...account, password: '' }); setExpectedRevision(revision) } }, [account, revision, edited])
  const set = (key, value) => { setEdited(true); setDraft(previous => ({ ...previous, [key]: value })) }
  function setSecurity(value) {
    setEdited(true)
    setDraft(previous => ({ ...previous, smtp_security: value,
      smtp_port: [undefined, 465, 587].includes(previous.smtp_port) ? (value === 'tls' ? 465 : 587) : previous.smtp_port }))
  }
  const disabled = busy || !writable
  return <section hidden={!active} className="alcor-source-account alcor-mail-connection" data-mail-account={account.id || 'new'} aria-label={account.id ? `邮箱：${account.user}` : '添加邮箱'}>
    <header className="alcor-mail-editor-heading"><h3>{account.id ? account.user : '添加邮箱'}</h3>{account.id && <span className="alcor-mail-state" role="status" data-state={edited?undefined:checkState}>{!account.enabled ? '已停用' : checkLabel(edited?undefined:checkState)}</span>}
      {account.id && account.enabled && <span className="alcor-mail-state" data-state={edited?undefined:smtpState==='auth_failed'?'query_failed':smtpState} role="status">
        {!draft.smtp_host?'发信未配置':edited?'发信未测试':({ready:'发信登录正常',auth_failed:'发信登录失败',query_failed:'发信连接失败'})[smtpState] || '发信未测试'}
      </span>}</header>
    <form autoComplete="off" onSubmit={async event => { event.preventDefault(); if (await onSave(draft, expectedRevision)) { setDraft(previous => ({ ...previous, password: '' })); setEdited(false) } }}>
      <Field label="邮箱账号"><Input required type="email" autoComplete="off" maxLength={320} disabled={disabled} value={draft.user} onChange={event => set('user', event.target.value)} /></Field>
      <Field label="邮箱授权码"><Input required={!account.id} type="password" autoComplete="new-password" maxLength={4096} disabled={disabled} placeholder={account.id ? '********' : ''} aria-description={account.id ? '授权码已保存，留空保留，输入新授权码以替换。' : undefined} value={draft.password} onChange={event => set('password', event.target.value)} /></Field>
      <div className="alcor-source-grid"><Field label="IMAP 服务器"><Input required maxLength={253} placeholder="imap.example.com" disabled={disabled} value={draft.host} onChange={event => set('host', event.target.value)} /></Field><Field label="SSL 端口"><Input required type="number" min={1} max={65535} disabled={disabled} value={draft.port} onChange={event => set('port', Number(event.target.value))} /></Field></div>
      <Field label="邮件文件夹"><Input required maxLength={512} disabled={disabled} value={draft.folder} onChange={event => set('folder', event.target.value)} /></Field>
      <Field label="SMTP 发信服务器（选填）"><Input maxLength={253} placeholder="smtp.example.com" disabled={disabled} value={draft.smtp_host ?? ''} onChange={event => set('smtp_host', event.target.value.trim())} /></Field>
      {draft.smtp_host && <div className="alcor-source-grid">
        <Field label="SMTP 加密方式"><select disabled={disabled} value={draft.smtp_security ?? 'tls'} onChange={event => setSecurity(event.target.value)}><option value="tls">TLS</option><option value="starttls">STARTTLS</option></select></Field>
        <Field label="SMTP 端口"><Input required type="number" min={1} max={65535} disabled={disabled} value={draft.smtp_port ?? 465} onChange={event => set('smtp_port', Number(event.target.value))} /></Field>
      </div>}
      {!account.id && <Checkbox label="保存后启用邮箱" checked={draft.enabled} disabled={disabled} onChange={value => set('enabled', value)} />}
      <div className="alcor-actions"><Button type="submit" variant="primary" disabled={disabled || !edited}>保存邮箱</Button>{account.id ? <><Button type="button" variant="ghost" disabled={busy} onClick={onRemove}>移除邮箱</Button>{edited && <Button type="button" variant="ghost" disabled={busy} onClick={reset}>撤销修改</Button>}</> : onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>取消添加</Button>}</div>
    </form>
    {account.id && <div className="alcor-mail-test"><Button variant="outline" disabled={disabled || edited} onClick={onToggle}>{account.enabled ? '停用邮箱' : '开启邮箱'}</Button><Button variant="outline" disabled={busy || !connected || !account.enabled || edited} data-state={checkState} aria-busy={checkState === 'checking'} title="测试收信与已配置的 SMTP 登录，不发送邮件" onClick={onCheck}>{checkState === 'checking' ? '正在测试…' : '测试连接'}</Button></div>}
    {checkError && <p className="mail-test-error" role="alert">{checkError}</p>}
  </section>
}

function Settings(props) {
  if (globalThis.__ALCOR_DEV__) return <section className="alcor-source-settings"><h2>邮箱</h2>
    <p>账号由正式版管理。请在「开发环境 → 邮箱」授权，或使用模拟邮箱。</p>
  </section>
  return <DailySettings {...props}/>
}

function DailySettings({ api, view, refreshVisibility, desk }) {
  const [state, setState] = useState(null)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [selected, setSelected] = useState(null)
  const [query, setQuery] = useState('')
  const [checks, setChecks] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function load() {
    const next = await readMail(api.state({}), '读取邮箱账号')
    setState(next)
    refreshVisibility()
    setSelected(current => current === 'new' || next.accounts.some(row => row.id === current)
      ? current : (next.accounts.find(row => mailboxKey(row) === desk?.active) ?? next.accounts[0])?.id ?? 'new')
    return next
  }
  async function run(work) { setBusy(true); setError(''); setNotice(''); try { return await work() } catch (failure) { setError(failure.message) } finally { setBusy(false) } }
  useEffect(() => {
    if (view === 'summary') return
    const refresh = () => void run(load)
    refresh()
    window.addEventListener('alcor:mail-access', refresh)
    return () => window.removeEventListener('alcor:mail-access', refresh)
  }, [api, view])
  if (view === 'summary') return '在对话中读取邮件、下载附件，并通过已配置的 SMTP 邮箱发信。'
  const save = (account, expectedRevision) => run(async () => { const next = await unwrap(api.save({ account, expectedRevision })); setState(next); refreshVisibility(); setAdding(false); setSelected(account.id ?? next.accounts.find(row => row.user === account.user && row.host === account.host && row.folder === account.folder)?.id ?? next.accounts[0]?.id); setNotice('已保存'); return next })
  const props = { revision: state?.revision, writable: state?.writable, busy, connected: state?.connected, onSave: save }
  const checkState = row => !row.enabled ? 'disabled' : checks[row.id]?.revision === state?.revision ? checks[row.id].status : 'unchecked'
  const check = row => run(async () => {
    setChecks(previous => ({ ...previous, [row.id]: { revision: state.revision, status: 'checking' } }))
    try {
      const result = await readMail(api.check({ id: row.id }), '测试连接', 36000)
      setChecks(previous => ({ ...previous, [row.id]: { revision: state.revision, status: result.status, smtp: result.smtp, error:result.status === 'ready' ? '' : checkMessage(result) } }))
    } catch (failure) {
      setChecks(previous => ({ ...previous, [row.id]: { revision: state.revision, status: 'query_failed', error:failure.message } }))
    }
  })
  const accounts = state?.accounts ?? []
  const visible = accounts.filter(row => `${row.user} ${row.host} ${row.folder}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  if (!state) return <section className="alcor-source-settings alcor-mail-settings">
    <h2>邮箱</h2>
    {error ? <><Notice tone="error" role="alert">{error}</Notice><Button variant="outline" disabled={busy} onClick={()=>run(load)}>重试</Button></> :
      <Notice role="status">正在读取…</Notice>}
  </section>
  if (!accounts.length && adding) return <section className="alcor-source-settings alcor-mail-settings">
    <MailAccount account={empty()} active {...props} onCancel={()=>{ setAdding(false); setError('') }}/>
    {error && <Notice tone="error" role="alert">{error}</Notice>}
  </section>
  if (!accounts.length) return <section className="alcor-source-settings alcor-mail-settings">
    <header className="alcor-mail-header"><h2>邮箱</h2>
      <Button variant="primary" disabled={busy || !state.writable} onClick={()=>{setAdding(true);setSelected('new')}}>
        <IconPlusOutlineRegular size={16}/>添加邮箱
      </Button>
    </header>
    <p className="alcor-mail-empty">{state.installed ? '添加邮箱后即可开始收信。' : '当前平台的内置邮件组件不可用。'}</p>
    {error && <Notice tone="error" role="alert">{error}</Notice>}
  </section>
  return <section className="alcor-source-settings alcor-mail-settings"><header className="alcor-mail-header"><h2>邮箱 <small>{accounts.length || ''}</small></h2><div className="alcor-actions"><Button variant="outline" aria-label="刷新状态" title="刷新状态" disabled={busy} onClick={() => run(load)}><IconRefreshOutlineRegular size={16} /></Button><Button variant="primary" disabled={busy || !state?.writable || adding || accounts.length >= 20} title={accounts.length >= 20 ? '最多添加 20 个邮箱' : undefined} onClick={() => { setAdding(true); setSelected('new'); setError(''); setNotice('') }}><IconPlusOutlineRegular size={16} />添加邮箱</Button></div></header>
    <div className="alcor-mail-layout"><aside className="alcor-mail-sidebar" aria-label="邮箱列表"><Input aria-label="搜索邮箱" icon={<IconSearchOutlineRegular size={16} />} placeholder="搜索邮箱" value={query} onChange={event => setQuery(event.target.value)} /><div className="alcor-mail-accounts">{visible.map(row => <button key={row.id} type="button" className="alcor-mail-account-row" aria-label={`选择邮箱：${row.user}`} aria-current={selected === row.id ? 'true' : undefined} disabled={busy} onClick={() => { setSelected(row.id); setError(''); setNotice('') }}><span><strong>{row.user}</strong><small>{row.host}</small></span><span className="alcor-mail-state-dot" data-state={checkState(row)} title={!row.enabled ? '已停用' : checkLabel(checkState(row))} /></button>)}{adding && <button type="button" className="alcor-mail-account-row" aria-current={selected === 'new' ? 'true' : undefined} onClick={() => setSelected('new')}>新邮箱</button>}{!!accounts.length && !visible.length && <p className="alcor-mail-empty">未找到邮箱</p>}</div></aside>
      <div className="alcor-mail-editor">{accounts.map(row => <MailAccount key={row.id} account={row} active={selected === row.id} checkState={checkState(row)} smtpState={checks[row.id]?.revision === state.revision ? checks[row.id].smtp : undefined} checkError={checks[row.id]?.revision === state.revision && checks[row.id].error} {...props} onRemove={() => setRemoving(row)} onToggle={() => run(async () => { await unwrap(api.save({ account: { ...row, enabled: !row.enabled, password: '' }, expectedRevision: state.revision })); await load(); setNotice(row.enabled ? '邮箱已停用' : '邮箱已开启') })} onCheck={() => check(row)} />)}
      {adding && <MailAccount account={empty()} active={selected === 'new'} {...props} onCancel={() => { setAdding(false); setSelected(accounts[0]?.id ?? null) }} />}
      {!state.installed && <Notice tone="warning" role="status">当前平台的内置邮件组件不可用。</Notice>}
      {state.installed && accounts.some(row=>row.enabled) && !state.connected && <Notice tone="error" role="alert">邮件服务未就绪，请刷新后重试。</Notice>}
      {error && <Notice tone="error" role="alert">{error}</Notice>}{notice && <Notice tone="success" role="status">{notice}</Notice>}</div>
    </div>
    <Modal open={!!removing} title="移除邮箱" onClose={() => { if (!busy) setRemoving(null) }}><Notice tone="warning">移除 {removing?.user}？已生成的简报保留。</Notice><div className="alcor-actions"><Button variant="outline" disabled={busy} onClick={() => setRemoving(null)}>取消移除</Button><Button variant="primary" disabled={busy} onClick={() => run(async () => { await unwrap(api.removeAccount({ id: removing.id, expectedRevision: state.revision })); await load(); setRemoving(null); setNotice('邮箱已移除') })}>确认移除邮箱</Button></div></Modal>
  </section>

}
function MailAiPage({api, desk}) {
  const [options,setOptions]=useState(null)
  const [key,choose]=useState(desk.active)
  const [failure,fail]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    let current=true
    fail('')
    Promise.all([readMail(api.state({}), '读取邮箱账号'), readMail(api.models({}), '读取模型')])
      .then(([state,models])=>{
        if (!current) return
        const sessions=state.accounts.filter(row=>row.enabled).map(row=>desk.session(row,state.revision))
        setOptions({sessions,models})
      }).catch(e=>{if(current)fail(e.message)})
    return ()=>{current=false}
  },[api,desk,attempt])
  if (failure) return <Notice role="alert" tone="error" actions={<Button onClick={()=>retry(attempt+1)}>重试</Button>}>{failure}</Notice>
  if (!options) return <Notice role="status">正在读取模型…</Notice>
  const {sessions,models}=options
  const owner=sessions.find(s=>s.key===key) ?? sessions[0]
  if (!owner) return <Notice>请先在「邮箱」中启用一个账号。</Notice>
  return <section className="mail-ai-settings" aria-label="邮件 AI 设置">
    <label>邮箱账号<select value={owner.key} onChange={e=>choose(e.target.value)}>
      {sessions.map(s=><option key={s.key} value={s.key}>{s.account.user} · {s.account.folder}</option>)}
    </select></label>
    <MailModelSettings key={owner.key} session={owner} models={models}/>
  </section>
}

function Inbox({ api, sharing, visibility, desk, organizer, navigate, refreshVisibility }) {
  const visible = useSyncExternalStore(visibility.subscribe, visibility.getSnapshot)
  const [settings,show]=useState(false)
  const heading=useRef(null)
  const returning=useRef(false)
  const gear=node=>{
    if (node&&returning.current) {
      node.focus()
      returning.current=false
    }
  }
  useEffect(()=>{if (settings) heading.current?.focus()},[settings])
  const [tab,setTab]=useState('accounts')
  const openSettings=()=>{setTab('accounts');show(true)}
  if (settings) return <div className="alcor-business alcor-inbox-settings">
    <AppHeader title="邮箱设置" icon={IconSettingsOutlineMedium} headingRef={heading}
      back={<HeaderAction label="返回邮件" icon={IconChevronLeftOutlineRegular} onClick={()=>{returning.current=true;show(false)}}/>}/>
    <div className="alcor-module-tabs">
      <SegmentedControl className="alcor-view-switch" id="mail-settings" label="邮箱设置选项" value={tab} onChange={setTab}
        options={[{value:'accounts',label:'邮箱'},{value:'ai',label:'邮件 AI'}]}/>
    </div>
    <div className="mail-settings-content">
      <div role="tabpanel" id="mail-settings-accounts-panel" aria-labelledby="mail-settings-accounts" hidden={tab!=='accounts'}>
        <Settings {...{api,refreshVisibility,desk}}/>
      </div>
      {tab==='ai'&&<div role="tabpanel" id="mail-settings-ai-panel" aria-labelledby="mail-settings-ai">
        <MailAiPage {...{api,desk}}/>
      </div>}
    </div>
  </div>
  return <LivePage api={sharing} service="email">
    {visible ? <MailPage {...{api,desk,organizer,navigate,openSettings,gear}}/> :
      <div className="alcor-business alcor-inbox-settings">
        <AppHeader title="邮件" icon={MailIcon}>
          <HeaderAction ref={gear} label="邮箱设置" icon={IconSettingsOutlineMedium} onClick={()=>openSettings()} />
        </AppHeader>
        <div className="mail-placeholder">
          <p>尚未启用邮箱</p>
          <Button variant="primary" onClick={openSettings}><IconPlusOutlineRegular size={16}/>管理邮箱</Button>
        </div>
      </div>}
  </LivePage>
}

export function mountMail(ctx, back, shared, navigate) {
  ctx.effect(() => {
    const element = document.createElement('style')
    element.textContent = style + connectionStyle + mailStyle + noticeStyle
    document.head.append(element)
    return () => element.remove()
  })
  const visibility = createMailVisibility()
  ctx.inject(['remote.alcorMail'], inner => {
    const desk = createMailDesk(inner.remote.alcorMail)
    const returnToMail = ({detail}) => {
      if (!detail?.mailbox || !detail.source_id) return
      desk.jump=detail
      navigate('alcor-mail')
    }
    const refreshVisibility = async () => {
      const visible = await visibility.refresh(() => inner.remote.alcorMail.visible({}))
      if (visible === false) desk.restrict([])
    }
    const inject = () => ({api:inner.remote.alcorMail, refreshVisibility})
    inner.effect(() => {
      // The client can remount before the Host publishes alcorMail.visible.
      // Listen before the first read so a late failure cannot hide a newer result.
      const changed = inner.remote.$on('plugin-manager/changed', refreshVisibility)
      const reset = inner.on('connection/reset', refreshVisibility)
      void refreshVisibility()
      window.addEventListener('alcor:clear-inbox',desk.clearInbox)
      window.addEventListener('focus',refreshVisibility)
      window.addEventListener('alcor:mail-source',returnToMail)
      window.addEventListener('alcor:mail-access',refreshVisibility)
      return () => {
        changed()
        reset()
        window.removeEventListener('alcor:clear-inbox',desk.clearInbox)
        window.removeEventListener('focus',refreshVisibility)
        window.removeEventListener('alcor:mail-source',returnToMail)
        window.removeEventListener('alcor:mail-access',refreshVisibility)
        visibility.dispose()
        desk.dispose()
      }
    })
    const id = 'alcor-mail'
    if (shared) {
      inner.slots.inject('settings.section', () => inner.slots.register({name:'settings.section',id:'alcor-network',order:27,label:()=> '网络',inject},NetworkSettings))
      inner.slots.inject('settings.section.icon', () => inner.slots.register({name:'settings.section.icon',id:'alcor-network'},NetworkIcon))
    }
    if (!shared) inner.slots.inject('settings.section', () => inner.slots.register({name:'settings.section',id,order:26,label:()=> '邮箱',inject},Settings))
    if (!shared) inner.slots.inject('settings.section.icon', () => inner.slots.register({name:'settings.section.icon',id},MailIcon))
    // The shared rail remains visible in both modes. Standalone shells use the native panel list.
    if (!shared) inner.slots.inject('sidebar.panellist', () => {
      let release
      function sync() {
        if (visibility.getSnapshot()) {
          release ??= inner.slots.register({name:'sidebar.panellist',id,label:()=> '邮件'},()=> <MailIcon size={18}/>)
        } else {
          release?.()
          release = null
        }
      }
      const stop = visibility.subscribe(sync)
      sync()
      return () => { stop(); release?.() }
    })
    inner.slots.inject('main', () => inner.slots.register({name:'main',key:id,inject:()=>({api:inner.remote.alcorMail,sharing:ctx.remote.alcorSecretary,visibility,refreshVisibility,desk,organizer:ctx.remote.alcorOrganizer,navigate})},Inbox))
    inner.slots.inject('main', () => inner.slots.register({name:'main',key:'alcor-mail-settings',inject},
      props => <div className="alcor-mail-from-briefing"><Button variant="ghost" onClick={back}>返回简报设置</Button><Settings {...props}/></div>))
  })
  return visibility
}
