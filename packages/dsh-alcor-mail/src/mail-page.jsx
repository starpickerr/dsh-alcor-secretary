import { exportMailShape } from './replay.js'
import { MailIcon } from './mail-icon.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { Button, Input, Modal, IconPlusOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'
import { Field } from '../../dsh-alcor-plugin-information/src/field.jsx'

async function unwrap(pending) {
  const result = await pending
  if (!result.ok) throw new Error(result.error?.message || '邮件操作未完成。')
  return result.value
}

const formatDate = value => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
}
const addressList = value => value.split(/[;,，；]+/).map(address => address.trim()).filter(Boolean)

function Composer({ api, account, revision, initial, open, close, onReceipt }) {
  const [draft, setDraft] = useState(initial)
  const [models, setModels] = useState([])
  const [model, setModel] = useState('')
  const [instruction, setInstruction] = useState('')
  const [assist, setAssist] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [locked, setLocked] = useState(false)
  const inFlight = useRef(false)
  const edit = (key, value) => setDraft(current => ({ ...current, [key]: value }))
  async function run(label, work) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(label)
    setError('')
    try { await work() } catch (failure) { setError(failure.message) }
    finally { inFlight.current = false; setBusy('') }
  }
  function toggleAssist() {
    setAssist(!assist)
    if (!assist && !models.length) void run('models', async () => {
      const list = await unwrap(api.models({}))
      setModels(list)
      if (list.length) setModel('0')
      else setError('请先在 DSH 设置中配置可用模型。')
    })
  }
  function send() {
    if (!account.smtp_host || locked || !draft.body.trim()) return
    void run('send', async () => {
      const result = await api.send({ revision, account_id: account.id, to: addressList(draft.to), subject: draft.subject, body: draft.body })
        .catch(() => null)
      const receipt = result ? await unwrap(result) : { status: 'unknown' }
      setLocked(true)
      onReceipt(receipt)
      if (receipt.status === 'submitted') close()
      else setError('发信结果未知。请先到原邮箱核对，不要重复发送。')
    })
  }
  return <Modal open={open} title={initial.source ? '回复邮件' : '写邮件'} onClose={() => { if (!inFlight.current) close() }}>
    <form className="mail-compose" onSubmit={event => event.preventDefault()}>
      <p className="mail-from">发件邮箱 <strong>{account.user}</strong></p>
      <Field label="收件人"><Input required placeholder="多个地址用逗号分隔" value={draft.to} disabled={!!busy || locked} onChange={event => edit('to', event.target.value)} /></Field>
      <Field label="主题"><Input required maxLength={998} value={draft.subject} disabled={!!busy || locked} onChange={event => edit('subject', event.target.value)} /></Field>
      <Field label="正文"><textarea required rows={8} maxLength={100000} value={draft.body} disabled={!!busy || locked} onChange={event => edit('body', event.target.value)} /></Field>
      {!account.smtp_host && <Notice>此邮箱尚未配置 SMTP，仍可写草稿。</Notice>}
      {assist && <div className="mail-assist">
        <Field label="模型"><select value={model} disabled={!!busy || locked} onChange={event => setModel(event.target.value)}>{!models.length && <option value="">没有可用模型</option>}{models.map((item, index) => <option key={item.provider + ':' + item.model} value={index}>{item.label} · {item.provider}</option>)}</select></Field>
        <Field label="写作要求"><Input value={instruction} maxLength={2000} disabled={!!busy || locked} placeholder="例如：礼貌拒绝，并提议下周二" onChange={event => setInstruction(event.target.value)} /></Field>
        <p>生成时只把写作要求、当前草稿和所回复的邮件片段发给所选模型。AI 不会发送邮件。</p>
        <Button type="button" size="sm" variant="outline" disabled={!models[Number(model)] || !instruction.trim() || !!busy || locked} onClick={() => void run('draft', async () => {
          const { provider, model: id } = models[Number(model)]
          const context = [draft.subject, initial.source, draft.body].filter(Boolean).join('\n\n').slice(0, 12000)
          const result = await unwrap(api.draft({ provider, model: id, instruction, context }))
          edit('body', result.body)
        })}>{busy === 'draft' ? '正在生成…' : draft.body ? '改写正文' : '生成草稿'}</Button>
      </div>}
      {error && <Notice tone={locked ? 'warning' : 'error'}>{error}</Notice>}
      <div className="mail-actions"><Button type="button" variant="ghost" disabled={!!busy || locked} onClick={toggleAssist}>{assist ? '收起 AI' : 'AI 起草'}</Button>
        <Button variant="primary" type="button" disabled={!!busy || locked || !account.smtp_host || !draft.body.trim()} onClick={event => {
          if (event.currentTarget.form?.reportValidity()) send()
        }}>{busy === 'send' ? '正在提交…' : '发送邮件'}</Button></div>
    </form>
  </Modal>
}

export function MailPage({ api }) {
  const [state, setState] = useState(null)
  const [id, setId] = useState('')
  const [rows, setRows] = useState([])
  const [selection, setSelection] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(null)
  const [query, setQuery] = useState('')
  const [revision, refresh] = useState(0)
  const [composer, setComposer] = useState(null)
  const composeGeneration = useRef(0)
  const [composeOpen, setComposeOpen] = useState(false)
  const accounts = state?.accounts.filter(item => item.enabled) ?? []
  const account = accounts.find(item => item.id === id) ?? accounts[0]
  useEffect(() => {
    let active = true
    setLoading(true); setRows([]); setSelection(null); setError('')
    async function load() {
      const next = await unwrap(api.state({}))
      if (!active) return
      setState(next)
      const enabled = next.accounts.filter(item => item.enabled)
      const selected = enabled.find(item => item.id === id) ?? enabled[0]
      if (!selected) return
      const result = await unwrap(api.inbox({ account_id: selected.id }))
      if (!active) return
      if (result.requiresUpdate) throw Error('当前邮件组件不支持限量读取，未加载收件箱。请升级 Alcor 及配套邮件组件后重试。')
      setRows(result.items)
      if (result.partial) setNotice({ text: '有邮件未能读取，已显示可用内容。', tone: 'warning' })
    }
    void load().catch(failure => { if (active) setError(failure.message) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [api, id, revision])
  const visible = rows.filter(row => [row.title, row.sender, row.sender_email, row.snippet].some(value => value.toLowerCase().includes(query.toLowerCase())))
  function exportPreview() {
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([exportMailShape(selection)],{type:'application/json'}))
    link.download='alcor-mail-snapshot.json'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  }
  const preview=globalThis.__ALCOR_DEV__ && selection?.source_id==='dev-mail-replay'
  function start(message) {
    const subject = message?.title ?? ''
    setComposer({ key: ++composeGeneration.current, account, revision: state.revision, draft: {
      to: message?.sender_email || '', subject: message && !/^re:/i.test(subject) ? 'Re: ' + subject : subject,
      body: '', source: message ? [message.title, message.payload.body || message.snippet].join('\n').slice(0,10000) : '',
    } })
    setComposeOpen(true)
  }
  return <section className="mail-workspace" aria-label="邮件工作台">
    <header className="mail-toolbar"><h1><MailIcon size={20} />邮件</h1><div className="mail-actions">
      {accounts.length > 0 && <select aria-label="选择邮箱" value={account?.id ?? ''} onChange={event => { setId(event.target.value); setRows([]); setSelection(null); setNotice(null) }}>
        {accounts.map(item => <option key={item.id} value={item.id}>{item.user} · {item.folder}</option>)}</select>}
      <Button variant="ghost" size="sm" aria-label="刷新邮件" title="刷新邮件" disabled={loading} icon={<IconRefreshOutlineRegular size={16} />} onClick={() => { setNotice(null); refresh(value => value + 1) }} />
      {composer && !composeOpen && <Button variant="ghost" onClick={() => setComposeOpen(true)}>草稿</Button>}
      <Button variant="primary" disabled={!account} icon={<IconPlusOutlineRegular size={16} />} onClick={() => start()}>写邮件</Button>
    </div></header>
    {(error || notice) && <div className="mail-feedback"><Notice tone={error ? 'error' : notice?.tone} role={error ? 'alert' : 'status'}>{error || notice?.text}</Notice></div>}
    <div className="mail-columns" data-reading={!!selection || undefined}>
      <aside className="mail-list" aria-label="邮件列表">
        <Input aria-label="搜索已读取的邮件" placeholder="搜索邮件" value={query} onChange={event => setQuery(event.target.value)} />
        <div className="mail-rows">
          {loading ? <Notice role="status">正在读取邮件…</Notice> : !account ? <Notice>请在Alcor 邮箱设置中添加或开启邮箱。</Notice> : !visible.length && !error ? <Notice>{query ? '未找到匹配邮件。' : '近 30 天没有可读邮件。'}</Notice> : null}
          {visible.map(row => <button key={row.source_id} type="button" className="mail-row" aria-current={selection?.source_id === row.source_id ? 'true' : undefined} onClick={() => setSelection(row)}>
            <span><strong>{row.sender || row.sender_email}</strong><time>{formatDate(row.occurred_at)}</time></span>
            <b>{row.title || '（无主题）'}</b><small>{row.snippet}</small>
          </button>)}
        </div>
      </aside>
      <article className="mail-reading" aria-label="邮件正文">{selection ? <>
        <Button className="mail-back" variant="ghost" onClick={() => setSelection(null)}>返回邮件列表</Button>
        <header><div><h2>{selection.title || '（无主题）'}</h2><p>{selection.sender_email} · {formatDate(selection.occurred_at)}</p></div>
          {!globalThis.__ALCOR_DEV__ && <Button variant="ghost" size="sm" title="仅导出排版和附件数量，不含原文" onClick={exportPreview}>导出脱敏快照</Button>}
          {preview ? <small>模拟回放</small> : <Button variant="outline" onClick={() => start(selection)}>回复</Button>}</header>
        <div className="mail-body">{selection.payload.body || selection.snippet || '（无正文）'}</div>
        {(selection.payload.attachments ?? []).map(file => <Button key={file.attachment_id} disabled={!!preview} size="sm" variant="outline" onClick={async () => {
          try { const saved = await unwrap(api.attachment({ account_id: account.id, attachment_id: file.attachment_id })); setNotice({ text: '附件已保存：' + saved.path, tone: 'success' }) }
          catch (failure) { setNotice({ text: failure.message, tone: 'error' }) }
        }}>下载 {file.filename}</Button>)}</> : <p className="mail-placeholder">选择一封邮件阅读</p>}</article>
    </div>
    {composer && <Composer key={composer.key} api={api} open={composeOpen} close={() => setComposeOpen(false)} initial={composer.draft}
      account={composer.account} revision={composer.revision} onReceipt={receipt => {
        if (receipt.status === 'unknown') setNotice({ text: '发信结果未知，请在原邮箱核对后再处理。', tone: 'warning' })
        else {
          setComposer(null); setComposeOpen(false)
          setNotice({ text: `SMTP 已接收 ${receipt.accepted.length} 个地址。` + (receipt.refused.length ? `未接收：${receipt.refused.join('、')}` : ''), tone: receipt.refused.length ? 'warning' : 'success' })
        }
      }} />}
  </section>
}
