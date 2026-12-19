import React,{useEffect,useState} from 'react'
import {Button,Checkbox,IconRefreshOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from './notice.jsx'
import {sourceKey,sourceName,briefingScope,mergeSources,selectCourseScope,sourceOwner,canonicalPackage} from './briefing-source-selection.js'
const call = async (api, method, args = {}) => {
  const result = await api.business({ domain: 'briefing', method, arguments: args })
  if (!result.ok) throw new Error(result.error?.message || '读取来源失败，请重试。')
  return result.value
}

function LegacyBriefingSourceControls({ api, owner, disabled = false }) {
  const [catalog, setCatalog] = useState(null)
  const [saved, setSaved] = useState([])
  const [selected, setSelected] = useState([])
  const [scope, setScope] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function run(work) { setBusy(true); setError(''); setNotice(''); try { await work() } catch (error) { setError(error.message) } finally { setBusy(false) } }
  async function load() {
    const [value, sources] = await Promise.all([call(api, 'discover_sources'), call(api, 'source_preferences')])
    setCatalog(value); setSaved(sources); setSelected(sources); setScope(null)
  }
  useEffect(() => { void run(load) }, [api])
  const rows = mergeSources([...saved, ...selected], catalog?.sources || []).filter(source => sourceOwner(source) === canonicalPackage(owner))
  const available = new Set((catalog?.sources || []).map(sourceKey))
  async function editScope(source) {
    await run(async () => { const options = await call(api, 'source_options', { source }); setScope({ key: sourceKey(source), items: options, all: !source.arguments?.course_ids?.length, ids: source.arguments?.course_ids || [] }) })
  }
  async function save() {
    const scoped = rows.find(source => scope?.key === sourceKey(source))
    const base = scoped && !selected.some(source => sourceKey(source) === sourceKey(scoped)) ? [...selected, scoped] : selected
    const next = base.map(source => scope?.key === sourceKey(source) ? selectCourseScope(source, scope.all, scope.ids) : source)
    const value = await call(api, 'configure_sources', { sources: next, expectedSources: saved })
    setSaved(value); setSelected(value); setScope(null); setNotice(canonicalPackage(owner) === '@starpickerr/dsh-fudan-elearning' ? '课程范围已保存。' : '简报来源已保存。')
  }
  return <section className="alcor-briefing-source-settings" data-briefing-source-controls={owner}><fieldset disabled={disabled} className="alcor-source-control-fields">
    <Notice>所选内容将在生成简报时发送给模型。</Notice>
    <div className="alcor-actions"><Button className="alcor-icon-action" variant="ghost" aria-label="刷新来源" title="刷新来源" disabled={busy} onClick={() => run(load)}><IconRefreshOutlineRegular size={16} /></Button></div>
    {!catalog && !error && <Notice role="status">正在发现来源…</Notice>}
    {catalog?.errors.map(message => <Notice role="status" key={message}>{message}</Notice>)}
    {catalog && rows.map(source => {
      const key = sourceKey(source); const included = source.source === 'elearning' || selected.some(item => sourceKey(item) === key)
      return <div className="alcor-briefing-source-option" key={key}><div className="alcor-briefing-source-choice">{source.source === 'elearning' ? <strong>{sourceName(source)}</strong> : <Checkbox label={sourceName(source)} checked={included} disabled={busy || (!available.has(key) && !included)} onChange={enabled => { setSelected(current => enabled ? [...current, source] : current.filter(item => sourceKey(item) !== key)); if (!enabled && scope?.key === key) setScope(null) }} />}{available.has(key) ? <span className="alcor-muted">{briefingScope(source)}</span> : <Notice tone="warning">插件或账号不可用，可取消选择</Notice>}</div>
        {source.source === 'elearning' && <Button variant="ghost" size="sm" disabled={busy || !included || !available.has(key)} onClick={() => editScope(source)}>选择课程</Button>}
        {scope?.key === key && <fieldset className="alcor-briefing-course-scope"><legend>课程范围</legend><Checkbox label="全部可访问课程" checked={scope.all} disabled={busy} onChange={all => setScope({ ...scope, all })} />{scope.items.map(course => <Checkbox key={course.id} label={course.name} checked={scope.all || scope.ids.includes(course.id)} disabled={busy || scope.all} onChange={checked => setScope({ ...scope, ids: checked ? [...scope.ids, course.id] : scope.ids.filter(id => id !== course.id) })} />)}{!scope.items.length && <Notice>当前没有可选课程。</Notice>}</fieldset>}
      </div>
    })}
    {canonicalPackage(owner) === '@starpickerr/dsh-alcor-secretary' && <Notice>定时简报仅使用所选本机来源。</Notice>}
    <Button variant="primary" disabled={busy || !catalog} onClick={() => run(save)}>{canonicalPackage(owner) === '@starpickerr/dsh-fudan-elearning' ? '保存范围' : '保存来源'}</Button>
    {error && <Notice tone="error" role="alert">{error}</Notice>}{notice && <Notice tone="success" role="status">{notice}</Notice>}
  </fieldset></section>
}

function SchoolCourseControls({ api, disabled }) {
  const [catalog, setCatalog] = useState(null)
  const [scope, setScope] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const source = catalog?.sources.find(row => row.source === 'elearning')
  const managed = source && Object.hasOwn(source.arguments ?? {}, 'course_ids')
  async function run(work) {
    setBusy(true); setError(''); setNotice('')
    try { await work() } catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  async function load() {
    const access = await call(api,'course_access_source')
    setCatalog({sources:access ? [access] : [],errors:[]})
    setScope(null)
  }
  useEffect(() => { void run(load) }, [api])
  async function editScope() {
    const items = await call(api, 'source_options', { source })
    const ids = source.arguments?.course_ids ?? null
    setScope({ items, all: ids === null, ids: ids ?? [], expected: ids })
  }
  async function save() {
    const selected = selectCourseScope(source, scope.all, scope.ids)
    await call(api, 'configure_course_scope', { source,
      courseIds: selected.arguments.course_ids ?? null, expectedCourseIds: scope.expected })
    await load()
    setNotice('课程范围已保存。')
  }
  if (source && !managed) return <LegacyBriefingSourceControls api={api} owner="@starpickerr/dsh-fudan-elearning" disabled={disabled} />
  return <fieldset disabled={disabled} className="alcor-source-control-fields">
    <Notice>选择允许模型查看的课程。启用 eLearning 简报来源后，简报使用相同的课程范围。</Notice>
    <div className="alcor-actions"><Button className="alcor-icon-action" variant="ghost" aria-label="刷新课程范围" title="刷新课程范围" disabled={busy} onClick={() => run(load)}><IconRefreshOutlineRegular size={16} /></Button></div>
    {!catalog && !error && <Notice role="status">正在读取课程范围…</Notice>}
    {catalog?.errors.map(message => <Notice role="status" key={message}>{message}</Notice>)}
    {catalog && !source && <Notice>请先连接 eLearning 账号。</Notice>}
    {source && <div className="alcor-briefing-source-option">
      <div className="alcor-briefing-source-choice"><strong>{sourceName(source)}</strong><span className="alcor-muted">{briefingScope(source)}</span></div>
      <Button variant="ghost" size="sm" disabled={busy || !managed} onClick={() => run(editScope)}>选择课程</Button>
      {scope && <fieldset className="alcor-briefing-course-scope"><legend>允许查看的课程</legend>
        <Checkbox label="全部可访问课程" checked={scope.all} disabled={busy} onChange={all => setScope({ ...scope, all })} />
        {scope.items.map(course => <Checkbox key={course.id} label={course.name} checked={scope.all || scope.ids.includes(course.id)}
          disabled={busy || scope.all} onChange={checked => setScope({ ...scope, ids: checked ? [...scope.ids, course.id] : scope.ids.filter(id => id !== course.id) })} />)}
        {!scope.items.length && <Notice>当前没有可选课程。</Notice>}
      </fieldset>}
    </div>}
    {scope && <Button variant="primary" disabled={busy} onClick={() => run(save)}>保存范围</Button>}
    {error && <Notice tone="error" role="alert">{error}</Notice>}{notice && <Notice tone="success" role="status">{notice}</Notice>}
  </fieldset>
}

export function PluginBriefingSources({ api, subject }) {
  if (subject.kind !== 'bundle' || canonicalPackage(subject.pkg.name) !== '@starpickerr/dsh-fudan-elearning') return null
  return <section className="alcor-plugin-briefing" data-plugin-briefing={subject.pkg.name}><h2>课程范围</h2><SchoolCourseControls api={api} disabled={!subject.pkg.enabled} /></section>
}
