import React, { useEffect, useRef, useState } from 'react'
import { Button, Input, Modal, SegmentedControl, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconChevronRightOutlineRegular, IconSearchOutlineRegular, IconEditOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from './notice.jsx'
import { BriefingToggle as Toggle } from './briefing-toggle.jsx'
import { buckets, memoryArgs, memoryCall, memoryDraft, origins, pageSize, scopes, statuses,
  tokenRows, types, updateFor } from './memory-view.js'

const tabs = [{value:'preferences',label:'偏好'},{value:'records',label:'记忆'},{value:'usage',label:'用量'}]
const policies = [
  ['enabled','长期记忆'],
  ['autoCapture','自动提取和保存记忆'],
  ['autoRecall','自动召回相关记忆'],
  ['history','历史会话检索'],
  ['autoArchive','知识成果自动归档'],
  ['temporary','临时对话模式'],
]
const actions = {recall:'召回',capture:'提取',save:'保存',update:'更新',forget:'删除',clear:'清空',
  history:'会话检索',knowledge:'知识检索',archive:'归档',inject:'引用',model:'模型调用'}
const date = value=>value ? new Date(value).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'}) : '—'
const count = n=>n==null?'—':n.toLocaleString('zh-CN')
const options = choices=>Object.entries(choices).map(([v,label])=><option key={v} value={v}>{label}</option>)

function Preferences({value,busy,change}) {
  const blocked=value.blockedTypes||[]
  const [expanded,expand]=useState(false)
  return <>
    {policies.map(([key,title])=><div key={key} className="am-line">
      <div><strong>{title}</strong>
        {key==='enabled'&&!value.enabled&&<small>已暂停自动读写，保留已有记忆</small>}
        {key==='temporary'&&value.temporary&&<small>已暂停记忆、历史检索与自动归档</small>}
      </div>
      <Toggle label={title} checked={value[key]} disabled={busy || (key!=='temporary' && value.temporary)
        || (!value.enabled && ['autoCapture','autoRecall','history'].includes(key))}
        onChange={enabled=>change({[key]:enabled})}/>
    </div>)}
    <button className="am-category" type="button" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
      <span>不再记忆的类别</span><small>{blocked.length?blocked.length+' 类':'未设置'}</small>
      <IconChevronRightOutlineRegular size={16}/>
    </button>
    {expanded&&<fieldset disabled={busy || value.temporary} className="am-types" aria-label="不再记忆的类别">
      {Object.entries(types).map(([key,title])=><label key={key}>
        <input type="checkbox" checked={blocked.includes(key)} onChange={e=>change({blockedTypes:e.target.checked?
          [...blocked,key]:blocked.filter(v=>v!==key)})}/>{title}</label>)}
    </fieldset>}
  </>
}

function Editor({row,busy,onSave,onClose,canOpen,openSource,problem}) {
  const [form,setForm]=useState(()=>memoryDraft(row))
  const field=key=>({value:form[key],onChange:e=>setForm({...form,[key]:e.target.value})})
  return <Modal open title={row?'编辑记忆':'新增记忆'} closeLabel="关闭" onClose={onClose} className="alcor-editor-dialog am-dialog">
    <form className="am-form" onSubmit={e=>{e.preventDefault();onSave(form)}}>
      <label>内容<textarea autoFocus required maxLength={2000} rows={4} placeholder="每次保存一条，勿填写密码或密钥" {...field('text')}/></label>
      <div className="am-grid">
        <label>类别<select {...field('type')}>{options(types)}</select></label>
        <label>作用范围<select {...field('scopeKind')}>
          {Object.entries(scopes).filter(([key])=>key!=='session'||row?.scope?.startsWith('session:'))
            .map(([key,title])=><option key={key} value={key}>{title}</option>)}
        </select></label>
        {['course','project'].includes(form.scopeKind)&&<label>{scopes[form.scopeKind]}名称
          <Input required {...field('scopeName')}/></label>}
        <label>{form.type==='temporary'?'有效期至':'有效期至（可选）'}<input type="datetime-local" required={form.type==='temporary'} {...field('expiry')}/></label>
      </div>
      {row&&['conflict','inferred'].includes(row.status)&&<label className="am-inline"><input type="checkbox" checked={!!form.confirmed}
        onChange={e=>setForm({...form,confirmed:e.target.checked})}/>已核对，确认为有效记忆</label>}
      <label className="am-inline"><input type="checkbox" checked={form.pinned}
        onChange={e=>setForm({...form,pinned:e.target.checked})}/>固定记忆</label>
      {row&&<div className="am-origin"><span>来源：{origins[row.source]||'其他'} · {date(row.createdAt)}</span>
        {row.sourceId&&(canOpen?<Button type="button" size="sm" variant="ghost" onClick={openSource}>查看来源会话</Button>:<span>来源会话不可用</span>)}
      </div>}
      {problem&&<Notice tone="error" role="alert">{problem}</Notice>}
      <footer><Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" disabled={busy||!form.text.trim()}>保存记忆</Button></footer>
    </form>
  </Modal>
}

function Usage({data}) {
  const model=data.totals.model
  return <div className="am-usage">
    <h3>上下文用量</h3>
    <div className="am-inline">实测输入 <strong>{count(model?.actualInputTokens)}</strong> · 实测输出 <strong>{count(model?.actualOutputTokens)}</strong> Token</div>
    <p>— 表示未上报，不计为零。</p>
    <div className="am-table" role="region" aria-label="上下文统计" tabIndex={0}>
      <table><thead><tr>{['来源','估算 Token','实测 Token','缓存命中','模型调用'].map(k=><th key={k} scope="col">{k}</th>)}</tr></thead>
        <tbody>{tokenRows(data.totals).map(row=><tr key={row.bucket}><th scope="row">{row.label}</th>
          <td>{count(row.estimatedTokens)}</td><td>{count(row.actualTokens)}</td><td>{count(row.cacheHits)}</td><td>{count(row.modelCalls)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <h3>最近使用</h3>
    {!data.recent.length?<p>暂无使用记录</p>:data.recent.map((r,i)=><div className="am-line" key={i}>
      <div><strong>{buckets[r.bucket]||'其他'} · {actions[r.action]||'使用'}</strong>
        <small>{date(r.at)} · {count(r.count)} 条 · 缓存 {count(r.cacheHits)} · 调用 {count(r.modelCalls)}</small>
        {r.bucket==='model'&&<small>实测输入 {count(r.actualInputTokens)} · 实测输出 {count(r.actualOutputTokens)}</small>}</div>
      <span>{r.actualTokens==null?'估算 '+count(r.estimatedTokens):'实测 '+count(r.actualTokens)} Token</span>
    </div>)}
  </div>
}

function WorkspacePanel({api,space,tab,settings,canOpen,openSource}) {
  const [filters,setFilters]=useState({query:'',type:'',status:'',offset:0})
  const [dialog,setDialog]=useState(null)
  const [data,setData]=useState(null)
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  const [problem,setProblem]=useState('')
  const [notice,setNotice]=useState('')
  const [serial,refresh]=useState(0)
  const usage=tab==='usage'
  const call=(method,args)=>memoryCall(api,method,args,space.id,settings)
  const filter=patch=>{setData(null);setFilters({...filters,offset:0,...patch});setNotice('')}
  useEffect(()=>{
    let cancelled=false
    setData(null)
    setProblem('')
    const timer=setTimeout(async()=>{
      try {
        const value=await call(usage?'usage':'list',usage?{limit:30}:memoryArgs(filters))
        if (cancelled) return
        if (!usage && filters.offset && filters.offset>=value.total) {
          filter({offset:Math.max(0,filters.offset-pageSize)})
        } else setData(value)
      } catch(error) { if (!cancelled) setProblem(error.message) }
    },filters.query?220:0)
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[api,space,serial,filters,usage])
  async function run(task,message) {
    if (lock.current) return
    lock.current=true;setBusy(true);setProblem('');setNotice('')
    try {
      const value=await task()
      setDialog(null);setNotice(message(value));refresh(n=>n+1)
    } catch (error) { setProblem(error.message) }
    finally { lock.current=false;setBusy(false) }
  }
  const close=()=>{if(!lock.current){setProblem('');setDialog(null)}}
  const select=(key,choices,all)=><select aria-label={all} value={filters[key]} onChange={e=>filter({[key]:e.target.value})}>
    <option value="">{all}</option>{options(choices)}</select>
  const row=dialog?.row
  const clear=dialog?.action==='clear'
  const edit=dialog?.action==='edit'
  const confirm=()=>clear ? run(()=>call('clear',{confirm:true}),v=>'已清空 '+v.deleted+' 条记忆。')
    : run(()=>call('forget',{id:row.id,version:row.version}),()=> '已删除记忆。')
  return <>
    {!usage&&<div className="am-toolbar">
        <Input aria-label="搜索记忆" placeholder="搜索记忆" icon={<IconSearchOutlineRegular size={16}/>}
          value={filters.query} onChange={e=>filter({query:e.target.value})}/>
        {select('type',types,'全部类别')}{select('status',statuses,'全部状态')}
        <Button variant="primary" size="sm" disabled={busy} onClick={()=>setDialog({action:'edit'})}>
          <IconPlusOutlineRegular size={16}/>新增记忆</Button>
    </div>}
    {problem&&!dialog&&<Notice tone="error" role="alert">{problem}</Notice>}
    {notice&&<Notice tone="success" role="status">{notice}</Notice>}
    {!data&&!problem&&<p role="status">正在读取…</p>}
    {data&&(usage?<Usage data={data}/>:<>
      {data.items.length===0&&<p role="status">{filters.query||filters.status||filters.type?'没有符合条件的记忆。':'此工作区暂无记忆。'}</p>}
      {data.items.map(item=><div className="am-line am-record" key={item.id}>
        <div><p>{item.text}</p>
          <small>{types[item.type]} · {statuses[item.status]} · {origins[item.source]||'其他'} · {scopes[item.scope]||
            (item.scope.startsWith('session:')?'原会话':item.scope.replace(/^course:/,'课程：').replace(/^project:/,'项目：'))}
            {item.expiresAt?' · 有效期至 '+date(item.expiresAt):''}</small>
        </div>
        <div className="am-inline">
          <Button size="sm" variant="ghost" disabled={busy} aria-pressed={item.pinned}
            onClick={()=>run(()=>call('update',{id:item.id,version:item.version,pinned:!item.pinned}),()=>item.pinned?'已取消固定。':'已固定。')}>
            {item.pinned?'取消固定':'固定'}</Button>
          <Button variant="ghost" size="sm" disabled={busy} aria-label="编辑记忆" title="编辑记忆"
            onClick={()=>setDialog({action:'edit',row:item})}><IconEditOutlineRegular size={16}/></Button>
          <Button variant="ghost" size="sm" disabled={busy} aria-label="删除记忆" title="删除记忆"
            onClick={()=>setDialog({action:'forget',row:item})}><IconTrashOutlineRegular size={16}/></Button>
        </div>
      </div>)}
      <footer className="am-list-footer"><span>共 {data.total} 条</span>
        {data.total>pageSize&&<>
          <Button size="sm" variant="ghost" disabled={busy||!filters.offset} onClick={()=>filter({offset:filters.offset-pageSize})}>上一页</Button>
          <Button size="sm" variant="ghost" disabled={busy||filters.offset+pageSize>=data.total} onClick={()=>filter({offset:filters.offset+pageSize})}>下一页</Button>
        </>}
        <Button size="sm" variant="ghost" disabled={busy||!data.total} onClick={()=>setDialog({action:'clear'})}>清空此工作区</Button>
      </footer>
    </>)}
    {edit&&<Editor row={row} busy={busy} onClose={close} problem={problem}
      canOpen={row?.sourceId&&canOpen(space.id,row.sourceId)}
      openSource={async()=>{try{await openSource(space.id,row.sourceId)} catch {setProblem('来源会话已不可用。')}}}
      onSave={draft=>run(()=>call(row?'update':'save',updateFor(draft,row)),saved=>saved.status==='conflict'?'存在冲突，核对已有记忆后再确认。':'记忆已保存。')}/>}
    {dialog&&!edit&&<Modal open title={clear?'清空此工作区的全部记忆？':'删除这条记忆？'} closeLabel="关闭" onClose={close}>
      <p>{clear?'将清空「'+space.title+'」下全部记忆和用量记录，包括筛选之外的内容，不影响其他工作区。此操作不可撤销。':row.text}</p>
      {problem&&<Notice tone="error" role="alert">{problem}</Notice>}
      <footer className="am-confirm"><Button variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button variant="primary" disabled={busy} onClick={confirm}>{clear?'确认清空全部记忆':'确认删除记忆'}</Button>
      </footer>
    </Modal>}
  </>
}

export function MemorySettings({api,currentWorkspace,canOpen,openSource}) {
  const [settings,setSettings]=useState(null)
  const [spaces,setSpaces]=useState(null)
  const [active,setActive]=useState('')
  const [tab,setTab]=useState('preferences')
  const [busy,setBusy]=useState(false)
  const [problem,setProblem]=useState('')
  const [epoch,refresh]=useState(0)
  const saving=useRef(false)
  const space=spaces?.find(v=>v.id===active)
  const manage=tab!=='preferences'
  const refreshLabel=tab==='records'?'刷新记忆':tab==='usage'?'刷新用量':'刷新设置'
  function selectTab(id) {
    if (!busy&&id!==tab) { setSpaces(null);setTab(id) }
  }
  useEffect(()=>{
    let cancelled=false
    setProblem('');setBusy(true)
    async function read() {
      const value=await memoryCall(api,'settings')
      if (cancelled) return
      setSettings(value)
      if (!manage||value.temporary) return
      const {items}=await memoryCall(api,'workspaces')
      if (cancelled) return
      setSpaces(items)
      const current=currentWorkspace()
      setActive(id=>items.some(v=>v.id===id)?id:items.some(v=>v.id===current)?current:items.length===1?items[0].id:'')
    }
    read().catch(e=>{if(!cancelled){setSpaces(null);setProblem(e.message)}}).finally(()=>{if(!cancelled)setBusy(false)})
    return ()=>{cancelled=true}
  },[api,epoch,tab])
  async function change(patch) {
    if (saving.current) return
    setProblem('');setBusy(true);saving.current=true
    try { setSettings(await memoryCall(api,'configure',{patch,revision:settings.revision})) }
    catch (error) { setProblem(error.message) }
    finally { saving.current=false;setBusy(false) }
  }
  return <div className="alcor-settings-content alcor-personal-memory">
    <header><h2>记忆管理</h2>
      <Button variant="ghost" size="sm" title={refreshLabel} aria-label={refreshLabel} disabled={busy}
        onClick={()=>refresh(n=>n+1)}><IconRefreshOutlineRegular size={16}/></Button>
    </header>
    <SegmentedControl id="alcor-memory-tabs" label="记忆管理视图" options={tabs} value={tab}
      onChange={selectTab}/>
    {problem&&<Notice tone="error" role="alert">{problem}</Notice>}
    {!settings&&busy&&<p role="status">正在读取…</p>}
    {settings&&(!manage?<Preferences value={settings} busy={busy} change={change}/>:
      settings.temporary?<Notice actions={<Button variant="ghost" size="sm" disabled={busy}
        onClick={()=>selectTab('preferences')}>前往偏好</Button>}>临时对话模式下暂停记忆访问。</Notice>:
      spaces?<><label className="am-scope">工作区<select disabled={busy} value={active} onChange={e=>setActive(e.target.value)}>
        <option value="" disabled>选择工作区</option>{spaces.map(v=><option key={v.id} value={v.id}>{v.title}</option>)}
      </select></label>
      {!spaces.length&&<p role="status">没有可用工作区。</p>}
      {space&&<WorkspacePanel key={space.id+':'+tab} api={api} space={space} tab={tab} settings={settings} canOpen={canOpen} openSource={openSource}/>}</>
        :busy&&<p role="status">正在读取工作区…</p>)}
  </div>
}
