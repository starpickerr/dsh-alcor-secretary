import { Notice } from './notice.jsx'
import { BriefingToggle } from './briefing-toggle.jsx'
import { briefingSourceGroup, briefingGroupEnabled } from '../../dsh-alcor-organizer/src/source-groups.js'
import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { Button, Checkbox, IconRefreshOutlineRegular, IconChevronRightOutlineRegular, IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { sourceKey, briefingSourceCards, canonicalPackage } from './briefing-source-selection.js'

const call = async (api, method, args = {}) => {
  const result = await api.business({ domain: 'briefing', method, arguments: args })
  if (!result.ok) throw new Error(result.error?.message || '读取来源失败，请重试。')
  return result.value
}

export function loadBriefingSourceOverview(api, selectedSources) {
  return Promise.all([
    call(api, 'discover_sources'), selectedSources ?? call(api, 'list_sources'),
    call(api, 'source_preferences'), call(api, 'source_groups'),
  ]).then(([catalog, saved, retained, groups]) => ({ catalog, saved, retained, groups }))
}

export { PluginBriefingSources } from './briefing-legacy-settings.jsx'

export function BriefingPluginReturn({ subject, navigation, onReturn }) {
  const visit = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot)
  if (!visit || visit.returning || !visit.view?.settings || !subject.pkg
    || visit.packageName && canonicalPackage(visit.packageName) !== canonicalPackage(subject.pkg.name)) return null
  return <Button variant="outline" size="sm" onClick={onReturn}><IconChevronLeftOutlineRegular size={16} />返回简报设置</Button>
}

function ProviderSettings({api,card,value,onDone,onClose}) {
  const [draft,setDraft]=useState(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    let active=true
    const entries=value.catalog.sources.filter(row=>briefingSourceGroup(row)===card.key)
    const saved=value.retained.filter(row=>briefingSourceGroup(row)===card.key)
    Promise.all(entries.map(async row=>{
      const provider=card.providers.find(p=>p.source===row.source && p.accountId===row.accountId)
      const previous=saved.find(p=>p.source===row.source && p.accountId===row.accountId)
      const fields=provider.filters.some(f=>f.lazy) ? await call(api,'source_options',{source:row}) : provider.filters
      const filters={...row.arguments.filters,...previous?.arguments?.filters}
      for (const field of fields) {
        if(filters[field.key]) filters[field.key]=filters[field.key].filter(id=>field.options.some(o=>o.id===id))
      }
      return {row,fields,enabled:!saved.length || !!previous,filters}
    })).then(rows=>{if(active)setDraft(rows)},()=>{if(active)setError('来源范围暂时不可用，请检查连接。')})
    return ()=>{active=false}
  },[api,value,card.key])
  function update(row,patch){setDraft(current=>current.map(item=>item===row?{...item,...patch}:item))}
  async function save(){
    setBusy(true);setError('')
    try {
      const rows=draft.filter(item=>item.enabled).map(({row,filters})=>{
        if(Object.values(filters).some(ids=>!ids.length)) throw Error('每个范围至少保留一项，或在来源列表关闭整个来源。')
        return {...row,arguments:{...row.arguments,...(Object.keys(filters).length?{filters}:{})}}
      })
      if(!rows.length) throw Error('请至少保留一项，或在来源列表关闭整个来源。')
      const sources=[...value.retained.filter(row=>briefingSourceGroup(row)!==card.key),...rows]
      // Saving a filter on an unconfigured provider must not implicitly opt in.
      if (value.groups[card.key]===undefined && !briefingGroupEnabled(card.key,value.retained,value.groups,true)) {
        await call(api,'configure_source_groups',{groups:{...value.groups,[card.key]:false},expectedGroups:value.groups})
      }
      await call(api,'configure_sources',{sources,expectedSources:value.retained})
      await onDone()
    }catch(e){setError(e.message);setBusy(false)}
  }
  return <section className="alcor-briefing-source-settings">
    <div className="alcor-source-overview-toolbar">
      <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}><IconChevronLeftOutlineRegular size={16}/>返回信息来源</Button>
      <Button variant="primary" size="sm" disabled={busy || !draft} onClick={save}>保存范围</Button>
    </div>
    <h2>{card.title}</h2>
    <p className="alcor-muted">仅限已授权范围，所选内容将在生成简报时发送给模型。</p>
    {!draft && !error && <Notice role="status">正在读取配置…</Notice>}
    {draft?.map(item=><div className="alcor-briefing-policy" key={sourceKey(item.row)}>
      {draft.length>1 && <Checkbox label={item.row.label} checked={item.enabled} disabled={busy} onChange={enabled=>update(item,{enabled})}/>}
      {item.enabled && item.fields.map(field=>{
        const ids=item.filters[field.key] ?? field.options.map(o=>o.id)
        const change=(id,on)=>update(item,{filters:{...item.filters,[field.key]:on?[...ids,id]:ids.filter(old=>old!==id)}})
        return <div key={field.key} role="group" aria-label={field.label}>
          <div className="alcor-rule-toolbar"><strong>{field.label}</strong><span className="alcor-muted">已选择 {ids.length} 项</span></div>
          {field.options.length ? <div className="alcor-briefing-policy-list">
            {field.options.map(choice=><div className="alcor-briefing-policy-row" key={choice.id}>
              <div><strong>{choice.label}</strong></div>
              <BriefingToggle label={choice.label} checked={ids.includes(choice.id)} disabled={busy} onChange={on=>change(choice.id,on)}/>
            </div>)}
          </div> : <Notice>暂无已授权的可选范围。</Notice>}
        </div>
      })}
    </div>)}
    {error && <Notice tone="error" role="alert">{error}</Notice>}
  </section>
}

export function BriefingSources({ api, openPlugins }) {
  const [editing,setEditing]=useState(null)
  const [value, setValue] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function load() {
    setBusy(true); setError('')
    try {
      setValue(await loadBriefingSourceOverview(api))
    } catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  async function toggle(card, enabled) {
    setBusy(true); setError('')
    try { await call(api, 'configure_source_groups', { groups: { ...value.groups, [card.key]: enabled }, expectedGroups: value.groups }); await load() }
    catch (error) { setError(error.message); setBusy(false) }
  }
  useEffect(() => { void load() }, [api])
  if (editing) return <ProviderSettings api={api} card={editing} value={value} onClose={()=>setEditing(null)} onDone={async()=>{setEditing(null);await load()}}/>
  return <div className="alcor-source-overview">
    <div className="alcor-source-overview-toolbar"><Button className="alcor-icon-action" variant="ghost" aria-label="刷新来源" title="刷新来源" disabled={busy} onClick={load}><IconRefreshOutlineRegular size={16} /></Button><Button variant="ghost" size="sm" onClick={() => openPlugins()}>管理插件</Button></div>
    {value?.catalog.errors?.map((e,i)=><Notice key={i} tone="warning">{e}</Notice>)}
    {!value && busy && <Notice role="status">正在读取来源…</Notice>}
    {value && <div className="alcor-source-cards">{briefingSourceCards(value.saved, value.catalog, value.retained).map(card => {
      const state = ['unconfigured', 'disconnected', 'unavailable'].includes(card.connection) ? 'unavailable' : card.unavailable ? 'unavailable' : card.selected ? 'selected' : 'idle'
      const label = card.connection === 'disabled' ? '已停用' : card.connection === 'unconfigured' ? '待配置' : state === 'unavailable' ? '需检查' : card.selected ? '已开启' : '未开启'
      const checked = briefingGroupEnabled(card.key, value.retained, value.groups,!!card.providers)
      const activeCount = value.catalog.sources.filter(source => briefingSourceGroup(source) === card.key).length
      const description = card.providers ? card.providers[0].description || activeCount+' 个来源' : card.key === 'email' ? ({unconfigured:'添加邮箱并授权',disconnected:'连接失败，请检查邮箱设置',disabled:'邮箱已停用',unavailable:'无法读取邮箱，请重试'}[card.connection] || `${activeCount} 个邮箱已开启`) : card.key === 'elearning' ? '课程、作业、公告与文件' : card.key === 'calendar_agenda' ? '未来 24 小时日程' : card.key === 'alcor_tasks' ? '未归档事务' : card.key === 'alcor_bills' ? '未归档账单' : `${card.count} 个来源`
      return <div className="alcor-source-card" key={card.key} data-source-card={card.key}><button type="button" className="alcor-source-card-open" aria-label={`管理来源：${card.title}`} onClick={() => card.providers ? setEditing(card) : openPlugins(card.package)}><div><strong>{card.key === 'email' ? '邮箱' : card.title}</strong></div><p>{description}</p>{state === 'unavailable' && <small>{label}</small>}<IconChevronRightOutlineRegular size={16} /></button><BriefingToggle label={`启用来源：${card.title}`} checked={checked} disabled={busy} onChange={enabled => toggle(card, enabled)} /></div>
    })}</div>}
    {error && <Notice tone="error" role="alert">{error}</Notice>}
  </div>
}
