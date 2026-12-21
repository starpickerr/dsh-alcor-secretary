import { FinderPanel, FinderReader } from './knowledge-finder.jsx'
import React, { useEffect, useId, useRef, useState, useMemo, useSyncExternalStore } from 'react'
import {
  Button,
  Modal,
  Menu, MenuItemButton, IconEllipsisOutlineRegular, IconLinkOutlineRegular, IconCopyOutlineRegular,
  SegmentedControl,
  IconRefreshOutlineRegular, IconSettingsOutlineMedium,
  IconInfoOutlineRegular,
  IconClockOutlineRegular,
  IconArchiveOutlineRegular,
  IconUnarchiveOutlineRegular,
  IconChecklistOutlineRegular,
  IconSearchOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconDeliverDocRegular,
  IconDownloadOutlineRegular,
  IconEditOutlineRegular,
  IconFolderOpenRegular,
  IconPlusOutlineRegular,
  IconProjectAddOutlineRegular,
  IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { ReadingText, DocumentDetails, LibraryBatch } from './knowledge-document-panels.jsx'
import { documentPlacement, replaceRange, scopedLibrary, tagList, workspaceSubscription, completedTurn, turnStatus, turnCandidates, verifiedSources, referenceExcerpt, copyRequest } from './knowledge-document.js'
import { KnowledgeGraph } from './knowledge-graph.jsx'
import { Notice } from './notice.jsx'
import { AppHeader, HeaderAction, ModuleSettings } from './app-header.jsx'
import { Empty } from './business-pages.jsx'

const isMarkdownFile = (source) => source?.kind === 'text' && /\.md$/i.test(source.filename)
const labels = { finder:'本机文件', note: '笔记', web: '网页', pdf: 'PDF', image: '图片', text: '文档' }
const parentFolder = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const folderName = (path) => path.slice(path.lastIndexOf('/') + 1) || path
const displayLocation = (path) => path ? path.replaceAll('/', ' / ') : '顶层'
const inFolder = (path, folder) => path === folder || path.startsWith(folder + '/')

async function call(api, method, args, requestId) {
  const result = await api.business({
    domain: 'knowledge',
    method,
    arguments: args,
    ...(requestId ? { requestId } : {}),
  })
  if (!result.ok) throw new Error(result.error?.message || '知识库操作未完成，请重试。')
  return result.value
}
const message = (error) => error?.message || '读取失败，请重试。'

function readFile(file) {
  if (!file.size || file.size > 5 * 1024 * 1024) throw new Error('托管导入支持 5 MB 以内的非空文件，更大文件请用「本机索引」。')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = () => reject(new Error('无法打开所选文件。'))
    reader.readAsDataURL(file)
  })
}

function ReferencePicker({ api, onPick, exclude }) {
  const [query, setQuery] = useState(''),
    [items, setItems] = useState(null)
  const [error, setError] = useState(''),
    [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setItems(null)
    setError('')
    const timer = setTimeout(
      () =>
        call(api, 'search', { query, grouped: true, limit: 8 })
          .then((data) => {
            if (active) setItems(data.items.filter((row) => row.id !== exclude && row.kind!=='finder'))
          })
          .catch((reason) => {
            if (active) setError(message(reason))
          }),
      120
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, query, exclude, retry])
  return (
    <div className="alcor-reference-picker">
      <input
        aria-label="查找要引用的资料"
        placeholder="查找要引用的资料"
        type="search"
        autoFocus
        maxLength={240}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {error ? (
        <Notice tone="error">
          {error}{' '}
          <Button type="button" onClick={() => setRetry((n) => n + 1)}>
            重试
          </Button>
        </Notice>
      ) : !items ? (
        <small role="status">正在查找…</small>
      ) : items.length ? (
        items.map((row) => (
          <button type="button" key={row.id} onClick={() => onPick(row)}>
            <strong>{row.title}</strong>{' '}
            <small>
              {labels[row.kind]} · {row.snippet}
            </small>
          </button>
        ))
      ) : (
        <small>没有可引用的资料</small>
      )}
    </div>
  )
}

function GraphTitleFinder({ api, collection, revision, onLocate, disabled }) {
  const listId = useId()
  const list = useRef(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [result, setResult] = useState(null)
  const term = query.trim()
  const show = open && !!term && !disabled
  const key = JSON.stringify([collection, revision, term])
  const current = result?.key === key ? result : null
  const items = current?.items ?? []
  const choice = items[Math.min(active, items.length - 1)]
  const optionId = (row) => listId + '-' + row.id
  useEffect(() => {
    if (!show) return
    let live = true
    const timer = setTimeout(() => {
      call(api, 'graph_titles', { query: term, collection: collection || null }).then((rows) => {
        if (live) setResult({ key, items: rows })
      }).catch((error) => {
        if (live) setResult({ key, error: message(error) })
      })
    }, 140)
    return () => { live = false; clearTimeout(timer) }
  }, [api, show, term, collection, key])

  function pick(row) {
    setOpen(false)
    onLocate(row)
  }
  function keys(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !show) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === 'Enter' && choice) {
      event.preventDefault()
      pick(choice)
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && items.length) {
      event.preventDefault()
      const index = Math.min(active, items.length - 1)
      const next = (index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
      setActive(next)
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    }
  }
  return (
    <div className="alcor-graph-finder" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <input type="search" role="combobox" aria-label="在图谱中查找资料" aria-autocomplete="list"
        aria-expanded={show && items.length > 0}
        aria-controls={show && items.length ? listId : undefined}
        aria-activedescendant={show && choice ? optionId(choice) : undefined}
        placeholder="输入标题定位资料" maxLength={240} value={query} disabled={disabled}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={keys}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
          setOpen(true)
        }} />
      {show && <div className="alcor-graph-matches">
        {items.length ? (
          <ul id={listId} ref={list} role="listbox" aria-label="匹配的资料">
            {items.map((row) => (
              <li key={row.id} id={optionId(row)} role="option" aria-selected={row === choice}
                onMouseDown={(event) => event.preventDefault()} onClick={() => pick(row)}>
                <strong title={row.title}>{row.title}</strong>
                <small title={displayLocation(row.collection)}>{displayLocation(row.collection)}</small>
              </li>
            ))}
          </ul>
        ) : <p role="status">{current?.error ?? (current ? '没有匹配的资料' : '正在查找…')}</p>}
      </div>}
    </div>
  )
}

function DocumentText({ text, links, open, target, source, page }) {
  const mark =
    target?.snippet &&
    target.page === page &&
    target.revision === source.revision &&
    target.section === 'page' && Array.from(text).slice(target.start,target.start+Array.from(target.snippet).length).join('')===target.snippet
  if (!mark && !links?.length) return text
  const letters = Array.from(text)
  let spans = [...(links || [])]
  if (mark) {
    const end = target.start + Array.from(target.snippet).length
    // Reproduce a versioned citation exactly, even when its excerpt intersects a link.
    spans = spans.filter((span) => span.start >= end || span.end <= target.start)
    spans.push({ start: target.start, end })
    spans.sort((a, b) => a.start - b.start)
  }
  const parts = []
  let from = 0
  for (const span of spans) {
    parts.push(letters.slice(from, span.start).join(''))
    parts.push(
      span.id ? (
        <button
          type="button"
          className="alcor-knowledge-inline-link"
          key={span.start}
          onClick={() => open(span)}
        >
          {span.label}
        </button>
      ) : span.label ? (
        <span key={span.start} title={source?.historical ? '历史版本中的引用' : '此引用当前无法打开'}>
          {span.label}
        </span>
      ) : (
        <mark
          key={span.start}
          ref={(el) => {
            if (el && ['note', 'text', 'web'].includes(source.kind)) el.scrollIntoView({ block: 'nearest' })
          }}
        >
          {letters.slice(span.start, span.end).join('')}
        </mark>
      )
    )
    from = span.end
  }
  parts.push(letters.slice(from).join(''))
  return parts
}

function DocumentLinks({ api, id, open }) {
  const [offset, setOffset] = useState(0),
    [data, setData] = useState(null)
  const [error, setError] = useState(''),
    [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setError('')
    setData(null)
    call(api, 'links', { id, offset })
      .then((rows) => {
        if (active) setData(rows)
      })
      .catch((reason) => {
        if (active) setError(message(reason))
      })
    return () => {
      active = false
    }
  }, [api, id, offset, retry])
  if (error)
    return (
      <Notice tone="error">
        {error} <Button onClick={() => setRetry((n) => n + 1)}>重试</Button>
      </Notice>
    )
  if (!data) return null
  return (
    <div className="alcor-document-links">
      {[
        ['outgoing', '引用了'],
        ['incoming', '被引用'],
      ].map(
        ([key, label]) =>
          data[key].length > 0 && (
            <section aria-label={label} key={key}>
              <h3>{label}</h3>
              {data[key].map((row) => (
                <Button size="sm" variant="outline" key={row.id} onClick={() => open(row)}>
                  {row.title}
                </Button>
              ))}
            </section>
          )
      )}
      {(offset > 0 || data.next_offset != null) && (
        <div className="alcor-knowledge-actions">
          <Button disabled={!offset} onClick={() => setOffset((n) => n - 25)}>
            上一组引用
          </Button>
          <Button disabled={data.next_offset == null} onClick={() => setOffset(data.next_offset)}>
            下一组引用
          </Button>
        </div>
      )}
    </div>
  )
}

function FolderLocationSelect({ folders, value, onChange }) {
  const locations = value && !folders.includes(value) ? [...folders, value] : folders
  return (
    <label>
      保存位置
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">顶层</option>
        {locations.map((path) => <option key={path} value={path}>{displayLocation(path)}</option>)}
      </select>
    </label>
  )
}

function Editor({ api, source, file, collections = [], initialCollection = '', onClose, onSaved }) {
  const [title, setTitle] = useState(source?.title ?? file?.name ?? '')
  const [text, setText] = useState(source?.note ?? '')
  const [collection, setCollection] = useState(source?.collection ?? initialCollection)
  const [url, setUrl] = useState(source?.url ?? '')
  const [tags, setTags] = useState((source?.tags ?? []).join('、'))
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const attempt = useRef(null),
    body = useRef(null)
  const [picking, setPicking] = useState(false)
  const insertion = useRef([0, 0])
  async function save(event) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const args = { title, text, url, collection, tags: tagList(tags) }
      if (source) Object.assign(args, { id: source.id, revision: source.revision })
      if (file) Object.assign(args, { filename: file.name, content: await readFile(file) })
      const draft = JSON.stringify([title, text, url, collection, tags])
      if (attempt.current?.draft !== draft) attempt.current = { draft, key: crypto.randomUUID() }
      const saved = await call(api, source ? 'edit' : file ? 'import' : 'create_note', args, attempt.current.key)
      onSaved(collection, saved)
    } catch (reason) {
      setError(message(reason))
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      title={source ? '编辑资料' : file ? '导入文件' : '新建文件'}
      closeLabel="关闭"
      className="alcor-editor-dialog"
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <form className="alcor-knowledge-form" onSubmit={save}>
        {file && <small>导入会把原件复制到知识库，随本机业务数据备份。仅保留位置请改用「关联文件」。</small>}
        <label>
          标题
          <input
            required
            autoFocus
            maxLength={240}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>标签<input placeholder="用顿号分隔" value={tags} onChange={e=>setTags(e.target.value)}/></label>
        <FolderLocationSelect folders={collections} value={collection} onChange={setCollection} />
        {!file && !source?.filename && (
          <label>
            来源网址
            <input
              type="url"
              placeholder="https://"
              maxLength={2048}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
        )}
        <label>
          {file || source?.filename || url ? '文字摘录' : '笔记'}
          <textarea
            ref={body}
            placeholder={file || source?.filename || url ? '输入正文，可用 [[资料标题]] 引用收藏' : '输入 Markdown，可用 [[资料标题]] 引用收藏'}
            rows={6}
            maxLength={64000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="alcor-reference-editor">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={picking}
            onClick={() => {
              insertion.current = [body.current.selectionStart, body.current.selectionEnd]
              setPicking(!picking)
            }}
          >
            {picking ? '取消选择' : '插入资料引用'}
          </Button>
          {picking && (
            <ReferencePicker
              api={api}
              exclude={source?.id}
              onPick={(row) => {
                const [start, end] = insertion.current
                const label = row.title.replace(/[[\]\r\n]/g, ' ').trim() || '资料'
                const token = '[[id:' + row.id + '|' + label + ']]'
                const next = text.slice(0, start) + token + text.slice(end)
                if (next.length > 64000) {
                  setError('正文过长，请缩短后再插入引用。')
                  return
                }
                setText(next)
                setPicking(false)
                requestAnimationFrame(() => {
                  body.current?.focus()
                  body.current?.setSelectionRange(start + token.length, start + token.length)
                })
              }}
            />
          )}
        </div>
        {file && (
          <small>
            {file.name} · {(file.size / 1024).toFixed(0)} KB
          </small>
        )}
        {error && (
          <Notice role="alert" tone="error">
            {error}
          </Notice>
        )}
        <div className="alcor-knowledge-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !title.trim()}
          >
            {busy ? '保存中…' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function useOriginal(api, source) {
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const id = source?.filename || source?.kind === 'note' ? source.id : undefined
  const revision = source?.revision
  const noteText = source?.kind === 'note' ? source.text : undefined
  useEffect(() => {
    let active = true, objectUrl
    setError('')
    if (!id) return
    if (noteText !== undefined) {
      objectUrl = URL.createObjectURL(new Blob([noteText], { type: 'text/markdown;charset=utf-8' }))
      setResult({ id, revision, url: objectUrl, text: noteText })
      return () => URL.revokeObjectURL(objectUrl)
    }
    call(api, 'original', { id, revision })
      .then((row) => {
        if (!active) return
        const markdown = isMarkdownFile(row)
        const type = row.kind === 'pdf' ? 'application/pdf'
          : markdown ? 'text/markdown;charset=utf-8'
          : /\.(docx|xlsx|pptx)$/i.test(row.filename) ? 'application/octet-stream'
          : row.kind === 'text' ? 'text/plain;charset=utf-8'
          : /\.png$/i.test(row.filename) ? 'image/png' : 'image/jpeg'
        const bytes = Uint8Array.from(atob(row.content), (c) => c.charCodeAt(0))
        const text = markdown ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : undefined
        objectUrl = URL.createObjectURL(new Blob([bytes], { type }))
        setResult({ id, revision, url: objectUrl, text })
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [api, id, revision, retry, noteText])
  const current = id && result?.id === id && result.revision === revision ? result : null
  return { ...current, error, retry: () => setRetry((n) => n + 1) }
}

function NotePreview({ text, references, onOpen }) {
  if (!references?.length) return <ReadingText text={text}/>
  const characters = Array.from(text)
  const links = new Map()
  let markdown = '', start = 0
  for (const reference of references) {
    const label = reference.label.replace(/[\\`*_{}\[\]()<>#+!|~]/g, '\\$&')
    markdown += characters.slice(start, reference.start).join('')
    if (reference.id) {
      // Only links resolved by the library may open local documents.
      const href = 'https://alcor-knowledge.invalid/reference/' + reference.start
      links.set(href, reference)
      markdown += `[${label}](${href})`
    } else markdown += label
    start = reference.end
  }
  markdown += characters.slice(start).join('')
  return <div onClickCapture={(event) => {
    const anchor = event.target.closest('a')
    const target = links.get(anchor?.getAttribute('href'))
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    onOpen(target)
  }}><ReadingText text={markdown}/></div>
}

function MarkdownReader({ api, source, original, drafts, onSaved, onOpen, editDetails, target }) {
  const [view, setView] = useState('preview')
  const [draft, setDraft] = useState(() => source.historical ? null : drafts.get(source.id) ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const note = source.kind === 'note'
  const text = note ? source.text : original.text
  function change(next) {
    if (next) drafts.set(source.id, next)
    else drafts.delete(source.id)
    setDraft(next)
  }
  const [auto, setAuto] = useState(false)
  const [picking, setPicking] = useState(false)
  const selection = useRef([0,0])
  const editor = useRef(null)
  const readOnly = !!source.historical || !!source.archived
  const canLocate=target?.revision===source.revision && target?.section!=='source' && Number.isInteger(target?.start)
    && Number.isInteger(target?.page) && !draft && text!==undefined
  function locate() {
    if(!canLocate)return
    const start=Array.from(text).slice(0,(target.page-1)*48000+(target.match_start??target.start)).join('').length
    const length=target.match_start!=null?1:Math.max(1,target.stop-target.start || target.snippet?.length || 1)
    const end=start+Array.from(text.slice(start,start+length*2)).slice(0,length).join('').length
    setView('source')
    requestAnimationFrame(()=>{
      const field=editor.current
      if(!field)return
      field.focus()
      field.setSelectionRange(start,end)
      const priorLines=text.slice(0,start).split('\n').length
      field.scrollTop=Math.max(0,(priorLines-3)*(parseFloat(getComputedStyle(field).lineHeight)||20))
    })
  }
  function insert(prefix, suffix='', range) {
    const element=editor.current
    if (!element || busy || readOnly) return
    const [start,end]=range || [element.selectionStart,element.selectionEnd]
    const next=replaceRange(element.value,start,end,prefix,suffix)
    change({revision:draft?.revision??source.revision,text:next.value})
    requestAnimationFrame(()=>{element.focus();element.setSelectionRange(next.start,next.end)})
  }
  async function save(automatic=false) {
    if (!draft || busy || readOnly || draft.revision !== source.revision) return
    setBusy(true)
    setError('')
    try {
      const saved = await call(api, 'edit', {
        id: source.id, revision: draft.revision, title: source.title,
        ...(note ? { text: draft.text } : { text: source.note, markdown: draft.text }),
      }, crypto.randomUUID())
      change(null)
      onSaved(saved, draft.text)
      if (!automatic) setView('preview')
    } catch (reason) {
      setError(message(reason))
    } finally {
      setBusy(false)
    }
  }
  const stale = draft && draft.revision !== source.revision
  useEffect(()=>{
    if (!auto || !draft || stale || readOnly || busy || error || view!=='source') return
    const timer=setTimeout(()=>{void save(true)},1800)
    return ()=>clearTimeout(timer)
  },[auto,draft,stale,readOnly,busy,error,view])
  return (
    <div className="alcor-markdown-reader">
      <div className="alcor-knowledge-meta">
        <div className="alcor-library-views" role="group" aria-label="Markdown 视图">
          <button type="button" aria-pressed={view === 'preview'} onClick={() => setView('preview')}>预览</button>
          <button type="button" aria-pressed={view === 'source'} onClick={() => setView('source')}>源码</button>
        </div>
        {canLocate&&(target.passage||target.chapter||target.match_start!=null||target.stop>0&&target.section==='page')&&
          <Button size="sm" variant="ghost" onClick={locate}>定位原文</Button>}
        {view==='source'&&!readOnly&&<label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/> 自动保存</label>}
        {draft && <span role="status">{busy?'正在保存…':'未保存'}</span>}
      </div>
      {error && <Notice tone="error" role="alert">{error}</Notice>}
      {original.error ? <Original source={source} original={original} /> :
        text === undefined ? <p role="status">正在读取原件…</p> :
        view === 'preview' ? (
          <div className="alcor-markdown-preview">
            {text.trim() ? <NotePreview text={text} references={note||source.page_count===1 ? source.body_links : null} onOpen={onOpen} />
              : <p>{note ? '笔记为空' : '文件为空'}</p>}
          </div>
        ) : <>
          {!readOnly&&<div role="toolbar" aria-label="Markdown 编辑" className="alcor-document-toolbar">
            {[['标题','## '],['加粗','**','**'],['列表','- '],['代码','`','`'],['公式','$','$'],['链接','[','](https://)']].map(([name,prefix,suffix])=>
              <Button key={name} variant="ghost" size="sm" disabled={busy} onClick={()=>insert(prefix,suffix)}>{name}</Button>)}
            <Button variant="ghost" size="sm" disabled={busy} aria-expanded={picking} onClick={()=>{
              selection.current=[editor.current.selectionStart,editor.current.selectionEnd]
              setPicking(!picking)
            }}>插入资料引用</Button>
          </div>}
          {picking&&<ReferencePicker api={api} exclude={source.id} onPick={row=>{
            const label=row.title.replace(/[[\]\r\n]/g,' ').trim()||'资料'
            insert('[[id:'+row.id+'|'+label+']]','',selection.current)
            setPicking(false)
          }}/>}
          <textarea ref={editor} onKeyDown={e=>{
            if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
              e.preventDefault()
              if(!readOnly&&!e.nativeEvent.isComposing)void save()
            }
          }} aria-label="Markdown 源码" rows={14} readOnly={readOnly || busy}
            value={draft?.text ?? text} onChange={(event) => {
              const value = event.target.value
              setError('')
              change(value === text ? null : { revision: draft?.revision ?? source.revision, text: value })
            }} />
          {stale && <Notice tone="error">资料已有新版本。请先复制草稿，或放弃修改后重新编辑。</Notice>}
          {!readOnly && (
            <div className="alcor-knowledge-actions">
              <Button variant="outline" disabled={!!draft || busy} onClick={editDetails}>资料属性</Button>
              {draft && <Button variant="outline" disabled={busy} onClick={() => { change(null); setError('') }}>放弃修改</Button>}
              <Button variant="primary" disabled={!draft || !!stale || busy} onClick={()=>save()}>{busy ? '保存中…' : '保存'}</Button>
            </div>
          )}
        </>}
    </div>
  )
}

function Original({ source, original }) {
  const { url, error, retry } = original
  if (error)
    return (
      <Notice tone="error">
        {error} <Button onClick={retry}>重试</Button>
      </Notice>
    )
  if (!url) return <p role="status">正在读取原件…</p>
  if (source.kind === 'text') return null
  return (
    <div className="alcor-knowledge-original">
      {source.kind === 'image' && <img src={url} alt={source.title} />}
      {source.kind === 'pdf' && (
        <object data={url + '#page=' + source.page} type="application/pdf" aria-label={source.title}>
          <p>请下载原件查看 PDF。</p>
        </object>
      )}
    </div>
  )
}

function SourceReader({ target, drafts, ...props }) {
  const localDrafts = useRef(new Map())
  const [trail, setTrail] = useState([])
  const current = trail.at(-1) || target
  if(current.id?.startsWith('f-'))return <FinderReader key={current.id+':'+current.revision} target={current}
    call={call} api={props.api} inline={props.inline} close={props.close}/>
  return (
    <Reader
      key={current.id}
      {...props}
      target={current}
      drafts={drafts ?? localDrafts.current}
      onOpen={(row) => setTrail((items) => [...items, row])}
      back={trail.length ? () => setTrail((items) => items.slice(0, -1)) : null}
    />
  )
}

function DeleteLibraryEntry({ api, entry, onClose, onDeleted }) {
  const [plan, setPlan] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path = entry.path
  useEffect(() => {
    if (!path) return
    let active = true
    call(api, 'plan_folder_delete', { path }).then((result) => {
      if (active) setPlan(result)
    }).catch((reason) => {
      if (active) setError(message(reason))
    })
    return () => { active = false }
  }, [api, path])
  async function erase() {
    if (busy || error || (path && !plan)) return
    setBusy(true)
    try {
      if (path) await call(api, 'delete_folder', { path, fingerprint: plan.fingerprint })
      else await call(api, 'delete', { id: entry.id, revision: entry.revision })
      onDeleted()
    } catch (reason) {
      setError(message(reason))
      setBusy(false)
    }
  }
  return (
    <Modal open title={path ? '永久删除文件夹' : '永久删除资料'}
      closeLabel="取消删除" className="alcor-editor-dialog" onClose={() => !busy && onClose()}>
      {path ? <>
        <p>删除「{displayLocation(path)}」？</p>
        {plan ? <p>其中 {plan.documents} 份资料和 {plan.folders} 个子文件夹也会一并删除。</p>
          : !error && <p role="status">正在检查文件夹内容…</p>}
      </> : <p>删除「{entry.title}」及其历史版本？旧对话中的此条引用也将无法打开。</p>}
      <p>这会删除知识库内的资料和不再使用的托管副本。Mac 上的外部原件会保留。</p>
      {error && <Notice tone="error" role="alert">{error}</Notice>}
      <div className="alcor-knowledge-actions">
        <Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={busy || !!error || (!!path && !plan)} onClick={erase}>
          {busy ? '删除中…' : '永久删除'}
        </Button>
      </div>
    </Modal>
  )
}

function Reader({ api, target, close, onChange, collections, onOpen, back, inline, libraryRevision, drafts, destination }) {
  const [version, setVersion] = useState(inline ? undefined : target.revision)
  const [confirmErase, setConfirmErase] = useState(false)
  const [page, setPage] = useState(target.page || 1),
    [source, setSource] = useState(null)
  const [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [editing, setEditing] = useState(false)
  const [savedMarkdown, setSavedMarkdown] = useState(null)
  const [panel, setPanel] = useState(null)
  const [changing,setChanging] = useState(false)
  const [menu,showMenu] = useState(false)
  const [copy,setCopy]=useState(null)
  const [copied,setCopied]=useState(null)
  const request=copyRequest(source,inline&&destination?.workspaceId)
  const [unlink,setUnlink]=useState(false)
  async function linked(method){
    if(changing || !source?.linked_file)return
    setChanging(true)
    setError('')
    try {
      const updated=await call(api,method,{id:source.id,revision:source.revision,link:source.linked_file.key})
      if(updated && method!=='reveal_file')setRetry(n=>n+1)
    } catch(reason){setError(message(reason))} finally {setChanging(false);setUnlink(false)}
  }
  async function confirmCopy(){
    if(changing||!request||!copy)return
    if(copy.id!==request.id||copy.revision!==request.revision||copy.workspaceId!==destination.workspaceId) {
      setError('资料或工作区已变化，请重新核对。');setCopy(null);return
    }
    setChanging(true);setError('')
    try {
      const result=await call(api,'copy_to_workspace',request,copy.key)
      if(!result?.id||result.id===request.id||typeof result.existing!=='boolean')throw Error('请刷新后核对目标工作区。')
      setCopied(result)
      onChange?.()
    } catch(reason){setError(message(reason))}finally{setChanging(false);setCopy(null)}
  }
  async function archive() {
    if (changing || !source) return
    setChanging(true);setError('')
    try {
      const saved=await call(api,source.archived?'restore':'archive',{id:source.id,revision:source.revision},crypto.randomUUID())
      onChange?.(saved)
      close()
    } catch(reason){setError(message(reason))}finally{setChanging(false)}
  }
  const original = useOriginal(api, source)
  const markdown = source?.kind === 'note' || isMarkdownFile(source)
  function markdownSaved(saved, text) {
    setVersion(undefined)
    if (saved.kind !== 'note') setSavedMarkdown({ revision: saved.revision, text })
    setSource((row) => ({ ...row, ...saved, ...(saved.kind === 'note' && { text: saved.note, body_links: [] }) }))
    setRetry((n) => n + 1)
    onChange?.(saved)
  }
  useEffect(() => setSource(null), [api, target.id, page])
  useEffect(() => {
    let active = true
    setError('')
    call(api, 'read', { id: target.id, page, include_links: true, ...(version ? { revision: version } : {}) })
      .then((row) => {
        if (active) setSource(row)
      })
      .catch((e) => {
        if (active) {
          setSource(null)
          setError(message(e))
        }
      })
    return () => {
      active = false
    }
  }, [api, target.id, page, retry, version, libraryRevision])
  if (confirmErase && source)
    return <DeleteLibraryEntry api={api} entry={source} onClose={() => setConfirmErase(false)} onDeleted={() => {
      onChange?.()
      close()
    }} />
  if (editing)
    return (
      <Editor
        api={api}
        source={source}
        collections={collections}
        onClose={() => setEditing(false)}
        onSaved={(_, saved) => {
          setEditing(false)
          setVersion(undefined)
          setRetry((n) => n + 1)
          onChange?.(saved)
        }}
      />
    )
  const title = source?.title || target.title || '查看资料'
  const downloadName = source?.kind === 'note'
    ? title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.md$/i, '') + '.md'
    : source?.filename
  const downloadLabel = source?.kind === 'note' ? '下载 .md' : '下载原件'
  const actions = source && (downloadName || source.url || !source.historical) && (
    <div className="alcor-library-tools" role="group" aria-label="资料操作">
      {downloadName && (original.url ? (
        <a className="alcor-library-icon-link" href={original.url} download={downloadName} aria-label={downloadLabel} title={downloadLabel}>
          <IconDownloadOutlineRegular size={18} aria-hidden="true" />
        </a>
      ) : <Button size="sm" variant="ghost" disabled aria-label={downloadLabel} title={downloadLabel}>
        <IconDownloadOutlineRegular size={18} aria-hidden="true" />
      </Button>)}
      {source.url && <a className="alcor-library-icon-link" href={source.url} target="_blank"
        rel="noopener noreferrer" aria-label="打开原网页" title="打开原网页"><IconLinkOutlineRegular size={18} aria-hidden="true"/></a>}
      {!source.historical&&<>
        <LibraryIconButton icon={IconClockOutlineRegular} label="版本历史" onClick={()=>setPanel('versions')}/>
        <Menu open={menu} onClose={()=>showMenu(false)} portal autoFocus align="end"
          anchor={<Button variant="ghost" size="sm" aria-label="更多" title="更多" aria-haspopup="menu" aria-expanded={menu}
            onClick={()=>showMenu(value=>!value)}><IconEllipsisOutlineRegular size={18} aria-hidden="true"/></Button>}>
          <MenuItemButton icon={<IconInfoOutlineRegular size={16}/>} onSelect={()=>{showMenu(false);setPanel('info')}}>资料信息</MenuItemButton>
          {request&&<MenuItemButton icon={<IconCopyOutlineRegular size={16}/>} disabled={changing}
            onSelect={()=>{showMenu(false);setCopied(null);setCopy({...request,workspaceId:destination.workspaceId,key:crypto.randomUUID()})}}>
            复制到当前工作区
          </MenuItemButton>}
          {!markdown&&!source.archived&&<MenuItemButton icon={<IconEditOutlineRegular size={16}/>} onSelect={()=>{showMenu(false);setEditing(true)}}>编辑</MenuItemButton>}
          <MenuItemButton disabled={changing} icon={source.archived?<IconUnarchiveOutlineRegular size={16}/>:<IconArchiveOutlineRegular size={16}/>}
            onSelect={()=>{showMenu(false);void archive()}}>{source.archived?'恢复资料':'归档'}</MenuItemButton>
          {!source.archived&&<MenuItemButton danger separatorBefore icon={<IconTrashOutlineRegular size={16}/>}
            onSelect={()=>{showMenu(false);setConfirmErase(true)}}>删除资料</MenuItemButton>}
        </Menu>
      </>}
    </div>
  )
  const content = (
    <>
      {!inline && actions}
      {!inline && source?.linked_file && !source.archived && <div className="alcor-knowledge-actions">
        <small style={{overflowWrap:'anywhere'}}>{unlink?'仅移除关联，保留原件和笔记。':'Mac 原件 · '+source.linked_file.name}</small>
        {unlink ? <>
          <Button size="sm" variant="ghost" disabled={changing} onClick={()=>setUnlink(false)}>取消</Button>
          <Button size="sm" variant="outline" disabled={changing} onClick={()=>linked('unlink_file')}>确认解除</Button>
        </> : <>
          <Button size="sm" variant="outline" disabled={changing} onClick={()=>linked('reveal_file')}>在访达中显示</Button>
          <Button size="sm" variant="ghost" disabled={changing} onClick={()=>linked('link_file')}>重新关联</Button>
          <Button size="sm" variant="ghost" disabled={changing} onClick={()=>setUnlink(true)}>解除关联</Button>
        </>}
      </div>}
      {copy&&source&&<Modal open title="复制到当前工作区" closeLabel="关闭" className="alcor-editor-dialog"
        onClose={()=>{if(!changing)setCopy(null)}}>
        <div className="alcor-knowledge-form">
          <p>将「{source.title}」已保存的版本复制到「{destination.title||'当前工作区'}」？</p>
          <small>原件保留。副本可由该工作区的 Alcor 对话检索，已有副本不会被覆盖。</small>
          <div className="alcor-knowledge-actions">
            <Button variant="outline" disabled={changing} onClick={()=>setCopy(null)}>取消</Button>
            <Button variant="primary" disabled={changing||!request} onClick={confirmCopy}>{changing?'正在复制…':'确认复制'}</Button>
          </div>
        </div>
      </Modal>}
      {copied&&<Notice role="status" actions={<Button size="sm" variant="ghost" onClick={()=>{setCopied(null);onOpen(copied)}}>打开副本</Button>}>
        {copied.existing?'已有副本，未覆盖。':'已复制到当前工作区，原件保留。'}
      </Notice>}
      {panel&&source&&<DocumentDetails source={source} view={panel} call={(...args)=>call(api,...args)}
        close={()=>setPanel(null)} changed={saved=>{setVersion(undefined);setRetry(n=>n+1);onChange?.(saved)}}
        show={row=>{setPanel(null);if(row.id===source.id){setPage(1);setVersion(row.revision)}else onOpen(row)}}/>}
      {error && (
        <Notice tone="error" role="alert">
          {error} <Button onClick={() => setRetry((n) => n + 1)}>重新读取</Button>
        </Notice>
      )}
      {!source && !error && <p role="status">正在打开资料…</p>}
      {source && (
        <div className="alcor-knowledge-reader">
          <div className="alcor-knowledge-meta">
            {back && (
              <Button size="sm" variant="ghost" onClick={back}>
                ← 返回上一份资料
              </Button>
            )}
            <span className="alcor-library-location">
              <span>{labels[source.kind]}</span>
              {source.collection.split('/').filter(Boolean).map((folder, index) => (
                <React.Fragment key={index}>
                  <IconChevronRightOutlineRegular size={12} aria-hidden="true" />
                  <span>{folder}</span>
                </React.Fragment>
              ))}
            </span>
            {!markdown && source.page_count > 1 && (
              <div className="alcor-library-pages" role="group" aria-label="文档分页">
                <Button size="sm" disabled={page === 1} onClick={() => setPage((n) => n - 1)}>
                  上一页
                </Button>{' '}
                <span>第 {page} / {source.page_count} 页</span>
                <input type="number" className="alcor-page-input" key={page} defaultValue={page} min={1} max={source.page_count}
                  aria-label="跳转页码" onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
                  onBlur={e=>{const n=e.target.valueAsNumber;if(Number.isInteger(n)&&n>0&&n<=source.page_count)setPage(n);else e.target.value=page}}/>
                <Button size="sm" disabled={page === source.page_count} onClick={() => setPage((n) => n + 1)}>
                  下一页
                </Button>
              </div>
            )}
          </div>
          {!markdown&&source.outline?.length>0&&<select aria-label="章节目录" className="alcor-document-select" value=""
            onChange={e=>{const item=source.outline[Number(e.target.value)];if(item)setPage(item.page)}}>
            <option value="" disabled>章节目录</option>{source.outline.map((entry,i)=><option key={i} value={i}>第 {entry.page} 页 · {entry.title}</option>)}
          </select>}
          {source.historical && (
            <Notice>
              这是引用时的版本。{' '}
              <Button size="sm" onClick={() => {setPage(1);setVersion(undefined)}}>
                查看当前版本
              </Button>
            </Notice>
          )}
          {markdown ? <MarkdownReader key={source.historical ? source.revision : 'current'}
            api={api} source={source} target={target} drafts={drafts}
            original={original.text === undefined && savedMarkdown?.revision === source.revision
              ? { ...original, text: savedMarkdown.text } : original}
            onSaved={markdownSaved} onOpen={onOpen} editDetails={() => setEditing(true)} />
            : source.filename && <Original source={source} original={original} />}
          {!markdown && source.text && (
            <div className="alcor-knowledge-text">
              <DocumentText
                text={source.text}
                links={source.body_links}
                open={onOpen}
                target={referenceExcerpt(source,target,page)??target}
                source={source}
                page={page}
              />
            </div>
          )}
          {source.filename && source.note && (
            <blockquote>
              <DocumentText text={source.note} links={source.note_links} open={onOpen} />
            </blockquote>
          )}
          {!source.historical && !source.archived && (
            <DocumentLinks key={source.revision} api={api} id={source.id} open={onOpen} />
          )}
          {source.index_notice && <Notice>{source.index_notice}</Notice>}
        </div>
      )}
    </>
  )
  if (inline) return (
    <article aria-label="资料详情" className="alcor-library-document">
      <header><h2>{title}</h2>{actions}</header>
      {content}
    </article>
  )
  return (
    <Modal open title={title} closeLabel="关闭" className="alcor-editor-dialog alcor-knowledge-dialog"
      onClose={close}>{content}</Modal>
  )
}

function sessionKey(source,fallback) {
  if(!source)return fallback?.()
  const snapshot=source.getSnapshot()
  return snapshot.props?.sessionId??snapshot.key
}

function usePlacement(api,sessionSource,currentSession,workspaces,chosen) {
  const sessionId=useSyncExternalStore(listen=>sessionSource?.subscribe(listen)??(()=>{}),
    ()=>sessionKey(sessionSource,currentSession),()=>undefined)
  const registry=useMemo(()=>workspaceSubscription(workspaces),[workspaces])
  const items=useSyncExternalStore(registry.subscribe,registry.getSnapshot).items
  const placement=documentPlacement(items,sessionId,chosen)
  const workspaceId=placement?.workspaceId
  const library=useMemo(()=>scopedLibrary(api,placement,()=>documentPlacement(
    workspaces.getSnapshot().items,sessionKey(sessionSource,currentSession),chosen)),
    [api,workspaceId,sessionId,chosen,sessionSource,currentSession,workspaces])
  return {sessionId,workspaceId,items,library,key:JSON.stringify([workspaceId,sessionId])}
}

// DSH may retain hidden conversation components. Drop their entire reader
// subtree, including note drafts and object URLs, when scope changes.
export function KnowledgeSessionTail({api,sessionSource,workspaces,sessionId,chat,turn,useKnowledgeCalls}) {
  const binding=usePlacement(api,sessionSource,null,workspaces)
  if(!sessionId || binding.sessionId!==sessionId || !binding.workspaceId)return null
  return <KnowledgeArchiveButton key={JSON.stringify([binding.key,turn.turn])} api={api} sessionId={sessionId}
    chat={chat} turn={turn} library={binding.library} useKnowledgeCalls={useKnowledgeCalls}/>
}

// A single row merges explicit tool results and the current completed turn's
// retrieval/archiving receipt. Neither source implies that the model cited it.
export function KnowledgeArchiveButton({api,sessionId,chat,turn,library,useKnowledgeCalls}) {
  const calls=useKnowledgeCalls(String(turn.turn))
  const turnNumber=useSyncExternalStore(listener=>chat?.subscribe?.(listener)??(()=>{}),
    ()=>completedTurn(chat,turn),()=>null)
  const [receipt,setReceipt]=useState(null),[verified,setVerified]=useState(null)
  const [expanded,toggle]=useState(false),[selected,open]=useState(null)
  useEffect(()=>{
    setReceipt(null);setVerified(null);toggle(false);open(null)
    if(turnNumber===null)return
    let active=true
    // Chained to DSH's turn closure, not to mount or the beginning of streaming.
    const timer=setTimeout(async()=>{
      try{
        const value=await turnStatus(api,sessionId,turnNumber)
        if(active&&completedTurn(chat,turn)===turnNumber)setReceipt({turnNumber,value})
      }catch{ /* No verified receipt: do not display a cached one. */ }
    },350)
    return ()=>{active=false;clearTimeout(timer)}
  },[api,sessionId,turnNumber,chat])
  const status=receipt&&receipt.turnNumber===turnNumber?receipt.value:null
  const signature=turnNumber===null||receipt?.turnNumber!==turnNumber?'[]':JSON.stringify(turnCandidates(calls,status))
  useEffect(()=>{
    if(turnNumber===null||signature==='[]')return
    let active=true
    const rows=JSON.parse(signature)
    const items=rows.map(({id,revision,page})=>({id,revision,page}))
    call(library,'resolve_references',{items,turn:turnNumber}).then(result=>{
      if(active&&completedTurn(chat,turn)===turnNumber)setVerified({signature,turnNumber,rows:verifiedSources(rows,result)})
    }).catch(()=>{if(active)setVerified(null)})
    return ()=>{active=false}
  },[signature,library,turnNumber,chat])
  if(turnNumber===null||signature==='[]'||verified?.turnNumber!==turnNumber||verified.signature!==signature||!verified.rows.length)return null
  const items=verified.rows
  const current=items.find(row=>row.key===selected)
  return <div className="alcor-knowledge-citations" role="group" aria-label="本轮知识来源">
    {items[0].confirmation&&<span role="status">已保留原稿，待确认更新或另存。</span>}
    {(expanded?items:items.slice(0,2)).map(row=><Button key={row.key} size="sm" variant="outline"
      onClick={()=>open(row.key)}>{row.confirmation?'查看原稿 · ':row.archivedResult?'已归档 · ':'检索到 · '}{row.title}{row.kind==='pdf'?' · 第 '+row.page+' 页':''}</Button>)}
    {items.length>2&&<Button size="sm" variant="ghost" aria-expanded={expanded}
      onClick={()=>toggle(!expanded)}>{expanded?'收起':'另 '+(items.length-2)+' 条'}</Button>}
    {current&&<SourceReader key={current.key} api={library} target={current} close={()=>open(null)}/>}
  </div>
}

function LibraryIconButton({ icon: Icon, label, title = label, onClick, ...attrs }) {
  return <Button type="button" size="sm" variant="ghost" aria-label={label} title={title} {...attrs}
    onClick={onClick}>
    <Icon size={16} aria-hidden="true" />
  </Button>
}

function LibraryActions({ className, name, onCreateFile, onCreateFolder, onRename, onDelete }) {
  return <div className={className} role="group" aria-label={name ? name + '的操作' : '目录操作'}>
    <LibraryIconButton icon={IconPlusOutlineRegular} label={name ? '在' + name + '中新建文件' : '新建文件'}
      title="新建文件" onClick={onCreateFile} />
    <LibraryIconButton icon={IconProjectAddOutlineRegular} label={name ? '在' + name + '中新建文件夹' : '新建文件夹'}
      title="新建文件夹" onClick={onCreateFolder} />
    {onRename && <LibraryIconButton icon={IconEditOutlineRegular} label={'重命名文件夹：' + name}
      title="重命名文件夹" onClick={onRename} />}
    {onDelete && <LibraryIconButton icon={IconTrashOutlineRegular} label={'删除文件夹：' + name}
      title="删除文件夹" onClick={onDelete} />}
  </div>
}

function FolderDocuments({ api, path, revision, renderDocument, onRetry }) {
  const [offset, setOffset] = useState(0)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    call(api, 'search', { collection: path, offset }).then((data) => {
      if (!active) return
      if (offset && !data.items.length) { setOffset(0); return }
      setResult(data)
    }).catch((reason) => { if (active) setError(message(reason)) })
    return () => { active = false }
  }, [api, path, revision, offset])
  if (error) return <li role="alert">{error} <Button size="sm" onClick={onRetry}>重试</Button></li>
  if (!result) return <li className="alcor-library-status" role="status">正在读取…</li>
  return <>
    {result.items.map(renderDocument)}
    {(offset > 0 || result.next_offset != null) && <li className="alcor-library-pagination">
      <Button size="sm" disabled={!offset} onClick={() => setOffset((n) => Math.max(0, n - 25))}>上一批</Button>
      <Button size="sm" disabled={result.next_offset == null} onClick={() => setOffset(result.next_offset)}>下一批</Button>
    </li>}
  </>
}

function LibraryNameDialog({ api, entry, folders, onClose, onSaved }) {
  const creating = entry.parent !== undefined
  const oldName = entry.path ? folderName(entry.path) : entry.title || ''
  const [name, setName] = useState(oldName)
  const [parent, setParent] = useState(entry.path ? parentFolder(entry.path) : entry.parent)
  const title = creating ? '新建文件夹' : entry.path ? '重命名文件夹' : '重命名文件'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const moving=entry.path && parent!==parentFolder(entry.path)
  const canSave = !busy && !!name.trim() && (moving || name.trim() !== oldName)
  async function save(event) {
    event.preventDefault()
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      let saved
      if (creating) saved = await call(api, 'create_folder', { parent, name })
      else if (moving) saved=await call(api,'move_folder',{path:entry.path,parent},crypto.randomUUID())
      else if (entry.path) saved = await call(api, 'rename_folder', { path: entry.path, name })
      else saved = await call(api, 'rename', { id: entry.id, revision: entry.revision, name })
      onSaved(saved)
    } catch (reason) {
      setError(message(reason))
      setBusy(false)
    }
  }
  return (
    <Modal open title={title} closeLabel="关闭" className="alcor-editor-dialog" onClose={() => !busy && onClose()}>
      <form className="alcor-knowledge-form" onSubmit={save}>
        <label>{entry.id ? '文件名称' : '文件夹名称'}<input required autoFocus maxLength={entry.id ? 240 : 100} disabled={!!moving}
          value={name} onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)} /></label>
        {creating && <FolderLocationSelect folders={folders} value={parent} onChange={setParent} />}
        {entry.path&&name===oldName&&<FolderLocationSelect folders={folders.filter(path=>!inFolder(path,entry.path))} value={parent} onChange={setParent}/>}
        {error && <Notice role="alert" tone="error">{error}</Notice>}
        <div className="alcor-knowledge-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={!canSave}>{creating ? '新建' : moving ? '移动' : '保存'}</Button>
        </div>
      </form>
    </Modal>
  )
}

export function KnowledgePage({ api, currentSession, sessionSource, workspaces }) {
  const [chosen,choose]=useState('')
  const {sessionId,workspaceId,items,library,key}=usePlacement(api,sessionSource,currentSession,workspaces,chosen)
  if(!workspaceId)return <main className="alcor-knowledge alcor-business">
    <AppHeader title="知识库" icon={IconFolderOpenRegular}/>
    <div className="alcor-knowledge-form">{sessionId||!items.length?
      <Notice>当前会话暂无可用工作区，请先在工作区中打开会话。</Notice>:
      <label>工作区<select value={chosen} onChange={event=>choose(event.target.value)}>
        <option value="">选择要打开的工作区</option>
        {items.map(row=><option key={row.workspaceId} value={row.workspaceId}>{row.title||row.workspaceId}</option>)}
      </select></label>}
    </div>
  </main>
  return <ScopedKnowledgePage key={key} api={library} destination={items.find(row=>row.workspaceId===workspaceId)}
    chooseWorkspace={!sessionId&&items.length>1?()=>choose(''):null}/>
}

function ScopedKnowledgePage({api,chooseWorkspace,destination}) {
  const [query, setQuery] = useState(''),
    [offset, setOffset] = useState(0)
  const [collections, setCollections] = useState([]),
    [collection, setCollection] = useState('')
  const [revision, setRevision] = useState(0),
    [result, setResult] = useState(null),
    [error, setError] = useState('')
  const [target, setTarget] = useState(null),
    [editor, setEditor] = useState(null)
  const markdownDrafts = useRef(new Map())
  const [naming, setNaming] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [expanded, setExpanded] = useState(new Set())
  const [movePending, setMovePending] = useState(false)
  const [moveMessage, setMoveMessage] = useState(null)
  const [indexOpen,setIndexOpen]=useState(false)
  const [settings,showSettings]=useState(false)
  const [adding,showAdd]=useState(false)
  const gear=useRef(null)
  function returnToLibrary() {
    showSettings(false)
    requestAnimationFrame(()=>gear.current?.focus({preventScroll:true}))
  }
  const [linking,setLinking]=useState(false)
  async function linkFile(){
    setLinking(true)
    try{
      const row=await call(api,'link_file',{collection},crypto.randomUUID())
      if(!row)return
      setGraph(false)
      showArchive(false)
      setTarget(row)
      refresh()
      setMoveMessage({text:'原件留在 Mac，仅检索标题和笔记。'})
    } catch(reason){setMoveMessage({text:message(reason),error:true})} finally {setLinking(false)}
  }
  const [dropTarget, setDropTarget] = useState(null)
  const [showTopDrop, setShowTopDrop] = useState(false)
  const dragging = useRef(null)
  const moveInFlight = useRef(false)
  const detail = useRef(null)
  const picker = useRef(null)
  const locateGraphNode = useRef(null)
  const [graph, setGraph] = useState(false)
  const [graphFolder, setGraphFolder] = useState('')
  const [graphTrail, setGraphTrail] = useState([])
  const overviewCamera = useRef(null)
  const graphFocus = graphTrail.at(-1)
  const paths = new Set()
  for (const path of collections) {
    for (let part = path; part; part = parentFolder(part)) paths.add(part)
  }
  const folders = [...paths].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const foldersByParent = new Map()
  for (const path of folders) {
    const parent = parentFolder(path)
    if (!foldersByParent.has(parent)) foldersByParent.set(parent, [])
    foldersByParent.get(parent).push(path)
  }
  const [filters,filter]=useState(false)
  const [scope,setScope]=useState('all')
  const [tag,setTag]=useState('')
  const [archiveOnly,showArchive]=useState(false)
  const [options,setOptions]=useState([])
  const [picking,setPicking]=useState(false)
  const [selected,select]=useState(new Map())
  const [batch,manage]=useState(false)
  const searching=!!query.trim()||archiveOnly||!!tag
  function changeArchive() {
    showArchive(!archiveOnly);setTarget(null);setOffset(0);setResult(null);select(new Map())
  }
  useEffect(()=>{
    if(!filters)return
    let active=true
    call(api,'tags',{}).then(rows=>{if(active)setOptions(rows)}).catch(e=>{if(active)setError(message(e))})
    return ()=>{active=false}
  },[api,filters,revision])
  useEffect(() => {
    let active = true
    call(api, 'collections', {})
      .then((rows) => {
        if (active) setCollections(rows)
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [api, revision])
  useEffect(() => {
    if (!graph && !searching) return
    let active = true
    setResult(null)
    setError('')
    const timer = setTimeout(
      () =>
        call(api, graph ? 'graph_view' : 'search', graph
          ? graphFocus ? { focus_id: graphFocus.id } : { collection: graphFolder || null }
          : { query, offset, grouped: true, archived:archiveOnly,scope,...(tag?{tag}:{}) })
          .then((data) => {
            if (active) setResult(data)
          })
          .catch((e) => {
            if (active) setError(message(e))
          }),
      !graph && query ? 150 : 0
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, query, offset, revision, graph, graphFolder, graphFocus, searching, scope,tag,archiveOnly])
  useEffect(() => {
    if (detail.current) detail.current.scrollTop = 0
  }, [target?.id])
  function refresh() {
    setOffset(0)
    setRevision((n) => n + 1)
  }
  function openGraphDocument(node, camera) {
    if (graphFocus) {
      setGraphTrail((trail) => [...trail.slice(0, -1), { ...trail.at(-1), camera }])
    } else {
      overviewCamera.current = camera
    }
    revealFolder(node.collection ?? '')
    setQuery('')
    setOffset(0)
    setResult(null)
    setGraph(false)
    setTarget(node)
  }
  function exploreGraph(node, camera) {
    if (graphFocus?.id === node.id) return
    if (!graphFocus) overviewCamera.current = camera
    setResult(null)
    setGraphTrail((trail) => {
      const previous = trail.at(-1)
      const next = { id: node.id, title: node.title }
      if (previous?.id === node.id) return trail
      return previous ? [...trail.slice(0, -1), { ...previous, camera }, next] : [next]
    })
  }
  function leaveGraphFocus(toOverview) {
    setResult(null)
    setGraphTrail((trail) => toOverview ? [] : trail.slice(0, -1))
  }
  function documentChanged(saved) {
    if (saved && target?.id === saved.id) {
      setTarget((row) => row?.id === saved.id ? {
        ...row, revision: saved.revision, title: saved.title, collection: saved.collection,
      } : row)
      if (saved.collection !== collection) revealFolder(saved.collection)
    }
    refresh()
  }
  function openFolder(path) {
    revealFolder(path)
    setTarget(null)
    setQuery('')
    setOffset(0)
    setGraph(false)
  }
  function revealFolder(path) {
    setExpanded((value) => {
      const next = new Set(value)
      for (let part = path; part; part = parentFolder(part)) next.add(part)
      return next
    })
    setCollection(path)
  }
  async function moveSource(source, destination, undo = false) {
    if (moveInFlight.current || destination === source.collection) return
    moveInFlight.current = true
    setMovePending(true)
    try {
      const saved = await call(api, 'move', {
        id: source.id, revision: source.revision, from: source.collection, collection: destination,
      })
      documentChanged(saved)
      if (target?.id !== saved.id) revealFolder(destination)
      setMoveMessage({ text: undo ? '已撤销移动' : '已移到 ' + displayLocation(destination), undo: undo ? null : { source: saved, path: source.collection } })
    } finally {
      moveInFlight.current = false
      setMovePending(false)
    }
  }
  function moveFromBrowser(source, destination, undo = false) {
    moveSource(source, destination, undo).catch((error) => {
      setMoveMessage({ text: message(error), error: true })
      refresh()
    })
  }
  function finishDrag() {
    dragging.current = null
    setShowTopDrop(false)
    setDropTarget(null)
  }
  function folderDrop(path) {
    return {
      'data-drop-target': dropTarget === path || undefined,
      onDragOver(event) {
        if (!dragging.current || dragging.current.collection === path || moveInFlight.current) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setDropTarget(path)
      },
      onDragLeave() { setDropTarget((value) => value === path ? null : value) },
      onDrop(event) {
        const source = dragging.current
        if (!source) return
        event.preventDefault()
        finishDrag()
        moveFromBrowser(source, path)
      },
    }
  }
  function selectDocument(row) {
    setCollection(row.collection ?? '')
    setTarget(row)
  }
  function documentRow(row) {
    return (
      <li key={row.id} className="alcor-library-row alcor-library-file-row">
        {picking&&row.kind!=='finder'&&<input type="checkbox" aria-label={'选择资料：'+row.title} checked={selected.has(row.id)} onChange={event=>{
          const next=new Map(selected)
          if(event.target.checked)next.set(row.id,{id:row.id,revision:row.revision})
          else next.delete(row.id)
          select(next)
        }}/>}
        <button type="button" className="alcor-library-entry" draggable={row.kind!=='finder'&&!movePending&&!row.archived&&!picking}
          aria-current={target?.id === row.id ? 'page' : undefined}
          aria-label={labels[row.kind] + ' ' + row.title} title={row.title}
          onClick={() => selectDocument(row)}
          onDragStart={(event) => {
            dragging.current = row
            setShowTopDrop(!!row.collection)
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('application/x-alcor-knowledge-document', row.id)
          }}
          onDragEnd={finishDrag}>
          <IconDeliverDocRegular size={17} aria-hidden="true" />
          <span><strong>{row.title}</strong>{searching && <small>{row.kind==='finder'?row.chapter:displayLocation(row.collection)}{row.kind === 'pdf' ? ' · 第 ' + row.page + ' 页' : ''}</small>}</span>
        </button>
        {row.kind!=='finder'&&!row.archived&&!picking&&<div className="alcor-library-row-tools">
          <LibraryIconButton icon={IconEditOutlineRegular} label={`重命名文件：${row.title}`}
            title="重命名文件" onClick={() => setNaming(row)} />
          <LibraryIconButton icon={IconTrashOutlineRegular} label={`删除文件：${row.title}`}
            title="删除文件" onClick={() => setDeleting(row)} />
        </div>}
      </li>
    )
  }
  function renderFolder(path) {
    const isOpen = expanded.has(path)
    const name = folderName(path)
    return (
      <li key={path}>
        <div className="alcor-library-row alcor-library-folder-row" {...folderDrop(path)}>
          <button type="button" className="alcor-library-entry" title={displayLocation(path)}
            aria-expanded={isOpen} aria-current={!target && collection === path ? 'location' : undefined}
            onClick={() => {
              setCollection(path)
              setTarget(null)
              setExpanded((value) => {
                const next = new Set(value)
                if (next.has(path)) next.delete(path)
                else next.add(path)
                return next
              })
            }}>
            {isOpen ? <IconChevronDownOutlineRegular size={12} aria-hidden="true" /> : <IconChevronRightOutlineRegular size={12} aria-hidden="true" />}
            <IconFolderOpenRegular size={17} aria-hidden="true" />
            <span>{name}</span>
          </button>
          <LibraryActions className="alcor-library-row-tools" name={name}
            onCreateFile={() => setEditor({ initialCollection: path })}
            onCreateFolder={() => setNaming({ parent: path })}
            onRename={() => setNaming({ path })}
            onDelete={() => setDeleting({ path })} />
        </div>
        {isOpen && <ul className="alcor-library-tree">
          {(foldersByParent.get(path) ?? []).map(renderFolder)}
          <FolderDocuments api={api} path={path} revision={revision} renderDocument={documentRow} onRetry={refresh} />
        </ul>}
      </li>
    )
  }
  if (settings) return <ModuleSettings name="知识库" onBack={returnToLibrary}>
    {chooseWorkspace && <div className="alcor-module-setting">
      <strong>工作区</strong><Button variant="outline" onClick={chooseWorkspace}>切换工作区</Button>
    </div>}
    <div className="alcor-module-setting">
      <div><strong>本机索引</strong><p>管理 Mac 上的文件夹来源和索引状态。</p></div>
      <Button variant="outline" aria-label="本机索引" onClick={()=>setIndexOpen(true)}>管理索引</Button>
    </div>
    {indexOpen&&<FinderPanel api={api} call={call} close={()=>{setIndexOpen(false);refresh()}}
      changed={()=>{setTarget(null);refresh()}} open={row=>{setTarget(row);setIndexOpen(false);returnToLibrary();refresh()}}/>}
  </ModuleSettings>
  return (
    <main className="alcor-knowledge alcor-business">
      <AppHeader title="知识库" icon={IconFolderOpenRegular}>
        <HeaderAction label="刷新知识库" icon={IconRefreshOutlineRegular} onClick={refresh}/>
        <HeaderAction ref={gear} label="知识库设置" icon={IconSettingsOutlineMedium} onClick={()=>showSettings(true)}/>
        <Menu open={adding} onClose={()=>showAdd(false)} portal autoFocus align="end"
          anchor={<HeaderAction primary label={linking?'请选择原件…':'添加资料'} disabled={linking}
            aria-haspopup="menu" aria-expanded={adding} onClick={()=>showAdd(!adding)}/>}>
          <MenuItemButton icon={<IconDownloadOutlineRegular size={16}/>} aria-label="导入文件" onSelect={()=>{showAdd(false);picker.current.click()}}>
            导入文件 · 复制原件并建立全文索引
          </MenuItemButton>
          <MenuItemButton icon={<IconLinkOutlineRegular size={16}/>} aria-label="关联文件" onSelect={()=>{showAdd(false);void linkFile()}}>
            关联文件 · 原件留在 Mac，仅检索标题和笔记
          </MenuItemButton>
        </Menu>
      </AppHeader>
      <div className="alcor-module-tabs">
        <SegmentedControl className="alcor-view-switch" id="knowledge-view" label="知识库视图"
          value={graph ? 'graph' : 'documents'}
          options={[{ value: 'documents', label: '文档' }, { value: 'graph', label: '图谱' }]}
          onChange={value => {
            setResult(null)
            setTarget(null)
            setGraph(value === 'graph')
          }} />
      </div>
      <input
        hidden
        type="file"
        ref={picker}
        accept=".pdf,.png,.jpg,.jpeg,.txt,.md,.docx,.pptx,.xlsx"
        onChange={(e) => {
          const file = e.target.files[0]
          e.target.value = ''
          if (file) setEditor({ file })
        }}
      />
      {moveMessage && <div className="alcor-page-feedback">
        <Notice tone={moveMessage.error ? 'error' : undefined} role={moveMessage.error ? 'alert' : 'status'} actions={<>
          {moveMessage.undo && <Button size="sm" variant="ghost" disabled={movePending}
            onClick={() => moveFromBrowser(moveMessage.undo.source, moveMessage.undo.path, true)}>撤销</Button>}
          <Button size="sm" variant="ghost" aria-label="关闭提示" onClick={() => setMoveMessage(null)}>
            <IconCloseOutlineRegular size={14} aria-hidden="true" />
          </Button>
        </>}>{moveMessage.text}</Notice>
      </div>}
      {graph ? (
        <div className="alcor-knowledge-graph-view" id="knowledge-view-graph-panel" role="tabpanel" aria-labelledby="knowledge-view-graph">
          <div className="alcor-knowledge-toolbar alcor-graph-filters">
            {graphFocus ? <>
              {graphTrail.length > 1 && <Button variant="outline" onClick={() => leaveGraphFocus(false)}>返回上一步</Button>}
              <Button variant="outline" onClick={() => leaveGraphFocus(true)}>返回全局图谱</Button>
              <span title={graphFocus.title}>局部图谱 · {graphFocus.title}</span>
            </> : <>
              <GraphTitleFinder key={graphFolder} api={api} collection={graphFolder} revision={revision}
                disabled={!result} onLocate={(row) => locateGraphNode.current?.(row)} />
              {folders.length > 0 && <select aria-label="筛选图谱文件夹" title={graphFolder ? displayLocation(graphFolder) : '全部文件夹'} value={graphFolder}
                onChange={(event) => {
                  overviewCamera.current = null
                  setResult(null)
                  setGraphFolder(event.target.value)
                }}>
                <option value="">全部文件夹</option>
                {folders.map((path) => <option key={path} value={path}>{displayLocation(path)}</option>)}
              </select>}
            </>}
          </div>
          {error ? <Notice tone="error" role="alert">{error} <Button onClick={refresh}>重试</Button></Notice>
            : result ? <KnowledgeGraph data={result} onOpen={openGraphDocument} onFocus={exploreGraph}
              focusId={graphFocus?.id} locateRef={locateGraphNode}
              camera={graphFocus ? graphFocus.camera : overviewCamera.current} />
              : <p role="status">正在读取资料…</p>}
        </div>
      ) : (
        <div className="alcor-library-split" id="knowledge-view-documents-panel" role="tabpanel" aria-labelledby="knowledge-view-documents" data-reading={target ? '' : undefined}>
          <nav aria-label="知识库目录" className="alcor-library-sidebar">
            <div className="alcor-library-directory-bar">
              <div className="alcor-knowledge-toolbar">
                <input type="search" aria-label="搜索知识库" placeholder="搜索资料" maxLength={240} value={query}
                  onChange={(event) => { setQuery(event.target.value); setResult(null); setOffset(0) }} />
              </div>
              <LibraryActions className="alcor-library-directory-tools"
                onCreateFile={() => setEditor({ initialCollection: collection })}
                onCreateFolder={() => setNaming({ parent: collection })} />
              {showTopDrop && <div className="alcor-library-top-drop" {...folderDrop('')}>移到顶层</div>}
            </div>
            <div className="alcor-document-toolbar alcor-library-filter">
              <LibraryIconButton icon={IconSearchOutlineRegular} label={tag||scope!=='all'?'筛选中':'筛选'} aria-expanded={filters} onClick={()=>filter(!filters)}/>
              <LibraryIconButton icon={archiveOnly?IconUnarchiveOutlineRegular:IconArchiveOutlineRegular} label={archiveOnly?'返回文档':'已归档'} aria-pressed={archiveOnly} onClick={changeArchive}/>
              <LibraryIconButton icon={IconChecklistOutlineRegular} label={picking?'取消多选':'多选'} aria-pressed={picking} onClick={()=>{setPicking(!picking);select(new Map())}}/>
              {!picking&&(archiveOnly||tag)&&<span className="alcor-document-tag">{archiveOnly?'已归档':('#'+tag)}</span>}
              {picking&&<Button size="sm" variant="outline" disabled={!selected.size} onClick={()=>manage(true)}>整理 {selected.size}</Button>}
            </div>
            {filters&&<div className="alcor-library-filter-options">
              <select aria-label="检索范围" value={scope} onChange={e=>{setScope(e.target.value);setOffset(0)}}>
                {Object.entries({all:'综合检索',title:'标题',summary:'摘要',passage:'片段',chapter:'章节',fulltext:'全文',folder:'文件夹'}).map(([key,value])=><option key={key} value={key}>{value}</option>)}
              </select>
              <select aria-label="按标签筛选" value={tag} onChange={e=>{setTag(e.target.value);setOffset(0)}}>
                <option value="">全部标签</option>{options.map(t=><option key={t} value={t}>{t}</option>)}
              </select>
            </div>}
            {batch&&<LibraryBatch call={(...args)=>call(api,...args)} items={[...selected.values()]} archived={archiveOnly} folders={folders}
              close={()=>manage(false)} done={result=>{
                manage(false);setPicking(false);select(new Map());setTarget(null);refresh()
                setMoveMessage({text:'已整理 '+result.updated+' 份资料'})
              }}/>}
            <div className="alcor-library-scroll">
              {searching ? <>
                {error ? <Notice tone="error" role="alert">{error} <Button onClick={refresh}>重试</Button></Notice>
                  : !result ? <p role="status">正在读取资料…</p>
                    : !result.items.length ? <p role="status">没有找到匹配资料</p>
                      : <ul className="alcor-library-tree">{result.items.map(documentRow)}</ul>}
                {(offset > 0 || result?.next_offset != null) && <div className="alcor-library-pagination">
                  <Button size="sm" disabled={!offset} onClick={() => setOffset((n) => Math.max(0, n - 25))}>上一批</Button>
                  <Button size="sm" disabled={result?.next_offset == null} onClick={() => setOffset(result.next_offset)}>下一批</Button>
                </div>}
              </> : (
                <ul className="alcor-library-tree">
                  {(foldersByParent.get('') ?? []).map(renderFolder)}
                  <FolderDocuments api={api} path="" revision={revision} renderDocument={documentRow} onRetry={refresh} />
                </ul>
              )}
            </div>
          </nav>
          <section className="alcor-library-detail" aria-label="知识库阅读区" ref={detail}>
            {target ? <>
              <Button className="alcor-library-back" size="sm" variant="ghost" onClick={() => setTarget(null)}>返回目录</Button>
              <SourceReader key={target.id + ':' + (target.page ?? 1)} target={target} api={api} inline destination={destination}
                collections={folders} close={() => setTarget(null)} onChange={documentChanged}
                libraryRevision={revision} drafts={markdownDrafts.current} />
            </> : <Empty title={collection ? folderName(collection) : '选择资料'} icon={<IconDeliverDocRegular size={28} />} />}
          </section>
        </div>
      )}
      {deleting && <DeleteLibraryEntry api={api} entry={deleting} onClose={() => setDeleting(null)}
        onDeleted={() => {
          setDeleting(null)
          if (deleting.path) {
            if (inFolder(collection, deleting.path)) setCollection(parentFolder(deleting.path))
            if (target && inFolder(target.collection ?? '', deleting.path)) setTarget(null)
            setExpanded((value) => new Set([...value].filter((path) => !inFolder(path, deleting.path))))
          } else if (deleting.id === target?.id) {
            setTarget(null)
          }
          refresh()
        }} />}
      {naming && <LibraryNameDialog api={api} entry={naming} folders={folders} onClose={() => setNaming(null)}
        onSaved={(saved) => {
          setNaming(null)
          if (naming.id) {
            setGraphTrail((trail) => trail.map((step) => step.id === saved.id ? { ...step, title: saved.title } : step))
            setMoveMessage(null)
            documentChanged(saved)
            return
          }
          if (naming.path) {
            const remap = (path) => inFolder(path, naming.path) ? saved.path + path.slice(naming.path.length) : path
            setExpanded((value) => new Set([...value].map(remap)))
            setCollection(remap)
            setGraphFolder(remap)
            setTarget((row) => row ? { ...row, collection: remap(row.collection ?? '') } : row)
            setMoveMessage(null)
          } else {
            openFolder(saved.path)
          }
          refresh()
        }} />}
      {editor && (
        <Editor
          {...editor}
          initialCollection={editor.initialCollection ?? (graph ? '' : collection)}
          collections={folders}
          api={api}
          onClose={() => setEditor(null)}
          onSaved={(path) => {
            setEditor(null)
            openFolder(path)
            refresh()
          }}
        />
      )}
    </main>
  )
}
