import React, { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button, Modal, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import { markdownLabels } from './briefing-report.jsx'
import { Notice } from './notice.jsx'
import { outlineSections, safeMarkdown, tagList, readableChanges } from './knowledge-document.js'

const errorText=e=>e?.message||'操作未完成，请稍后重试。'

function Diagram({data,source}) {
  const id=useId().replace(/[^a-zA-Z0-9_-]/g,'')+'-arrow'
  const horizontal=data.horizontal
  const [raw,toggle]=useState(false)
  const byId=new Map(data.nodes.map(row=>[row.id,row]))
  return <figure className="alcor-document-chart">
    <figcaption>流程图 <Button size="sm" variant="ghost" onClick={()=>toggle(!raw)}>{raw?'查看图形':'查看图表源码'}</Button></figcaption>
    {raw?<pre>{source}</pre>:<svg role="img" aria-label={'流程图：'+data.nodes.map(n=>n.label).join('、')} width={data.width} height={data.height} viewBox={'0 0 '+data.width+' '+data.height}>
      <defs><marker id={id} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path fill="none" stroke="currentColor" d="M1 1L7 4L1 7"/></marker></defs>
      {data.edges.map(({from,to,label},index)=>{
        const a=byId.get(from), b=byId.get(to)
        const x=a.x+(horizontal?78:0), y=a.y+(horizontal?0:22)
        const u=b.x-(horizontal?78:0), v=b.y-(horizontal?0:22)
        return <g key={index}>
          <path d={'M'+x+' '+y+'L'+u+' '+v} stroke="currentColor" markerEnd={'url(#'+id+')'}/>
          {label&&<text x={(x+u)/2+ (horizontal?0:9)} y={(y+v)/2-5} textAnchor={horizontal?'middle':'start'}>{label}</text>}
        </g>
      })}
      {data.nodes.map(n=><g key={n.id}>
        <title>{n.label}</title>
        <rect x={n.x-78} y={n.y-22} width="156" height="44" rx="9"/>
        <text x={n.x} y={n.y+4} textAnchor="middle">{Array.from(n.label).length>11?Array.from(n.label).slice(0,10).join('')+'…':n.label}</text>
      </g>)}
    </svg>}
  </figure>
}

function FragmentText({part}) {
  if(part.diagram)return <Diagram data={part.diagram} source={part.text}/>
  return <MarkdownText text={safeMarkdown(part.text)} streaming={false} labels={markdownLabels} omitHtml/>
}

// Large documents mount the current section window, rather than a Markdown tree
// spanning all pages. Ordinary notes keep one parse for tables and footnotes.
export const ReadingText=memo(function ReadingText({text}) {
  const parts=useMemo(()=>outlineSections(text),[text])
  const [active,jump]=useState(0)
  const wrapper=useRef(null)
  const large=text.length>48000
  const index=Math.min(active,Math.max(0,parts.length-1))
  const sections=parts.filter(p=>p.title)
  const full=!large&&!parts.some(p=>p.diagram)
  function locate(value){
    if(large){jump(value);wrapper.current?.scrollIntoView({block:'nearest'});return}
    const node=full?wrapper.current?.querySelectorAll('h1,h2,h3,h4,h5,h6')[value]
      :wrapper.current?.querySelectorAll('[data-outline-heading]')[value]
    node?.scrollIntoView({block:'nearest'})
  }
  return <div ref={wrapper} className="alcor-document-text">
    {(sections.length>1||large)&&<div className="alcor-knowledge-meta alcor-document-outline">
      <select aria-label="章节目录" value={large?index:''} onChange={e=>locate(Number(e.target.value))}>
        {!large&&<option value="" disabled>章节目录 · {sections.length}</option>}
        {(large?parts:sections).map((part,i)=><option key={part.start} value={i}>{'　'.repeat(Math.max(0,part.level-1))}{part.title||'片段 '+(i+1)}</option>)}
      </select>
      {large&&<>
        <Button size="sm" variant="ghost" disabled={!index} onClick={()=>locate(index-1)}>上段</Button>
        <span>{index+1} / {parts.length}</span>
        <Button size="sm" variant="ghost" disabled={index===parts.length-1} onClick={()=>locate(index+1)}>下段</Button>
      </>}
    </div>}
    {large?<FragmentText part={parts[index]}/>:full?<FragmentText part={{text}}/>:parts.map(part=>
      <div key={part.start} data-outline-heading={part.title?'':undefined}><FragmentText part={part}/></div>)}
  </div>
})

export function DocumentDetails({source,call,close,show,changed,view}) {
  const history=view==='versions'
  const [data,set]=useState(null),[diff,compare]=useState(null),[version,choose]=useState(0)
  const [busy,wait]=useState(false),[error,fail]=useState(''),[retry,reload]=useState(0)
  const [tags,edit]=useState((source.tags||[]).join('、'))
  const [confirm,ask]=useState(false)
  const current=useRef(0)
  const id=source.id
  useEffect(()=>{
    let active=true
    fail('')
    call(history?'versions':'document_info',{id}).then(d=>{if(active)set(d)}).catch(e=>{if(active)fail(errorText(e))})
    return ()=>{active=false}
  },[id,history,retry])
  async function selectVersion(number){
    const token=++current.current
    choose(number);compare(null);ask(false);fail('')
    if(!number)return
    try {
      const reply=await call('diff',{id,from:number,to:source.revision})
      if(token===current.current)compare(reply)
    } catch(e){if(token===current.current)fail(errorText(e))}
  }
  async function save(method,args){
    if(busy)return
    fail('');wait(true)
    try{
      const saved=await call(method,{id,revision:source.revision,...args},crypto.randomUUID())
      changed(saved);close()
    }catch(e){fail(errorText(e))}finally{wait(false)}
  }
  return <Modal open title={history?'版本历史':'资料信息'} className="alcor-editor-dialog" closeLabel="关闭" onClose={()=>{if(!busy)close()}}>
    <div className="alcor-knowledge-form alcor-document-info">
      <strong>{source.title}</strong>
      {error&&<Notice tone="error" role="alert">{error} {!data&&<Button size="sm" onClick={()=>reload(n=>n+1)}>重试</Button>}</Notice>}
      {!data&&!error&&<span role="status">正在读取…</span>}
      {data&&(history?<><label>对比当前版本 #{source.revision}
        <select aria-label="选择历史版本" value={version} disabled={busy} onChange={e=>selectVersion(Number(e.target.value))}>
          <option value="0">选择历史版本</option>
          {data.items.filter(row=>!row.current).map(row=><option value={row.revision} key={row.revision}>#{row.revision} · {new Date(row.updated).toLocaleString()} · {row.title}</option>)}
        </select>
      </label>
      {data.items.length<=1&&<small>暂无旧版本</small>}
      {diff&&<>
        {diff.text?<div className="alcor-document-diff" role="region" aria-label="版本差异">
          {readableChanges(diff.text).map(({change,text},i)=><div key={i} data-change={change}>
            <small>{change==='add'?'新增':change==='remove'?'删除':''}</small><span>{text||' '}</span>
          </div>)}
        </div>:<small>当前文本无差异</small>}
        {diff.truncated&&<Notice>仅显示部分差异，可打开旧版查看。</Notice>}
        {confirm&&<Notice>将以版本 #{version} 创建新版本，保留现有历史。</Notice>}
        <div className="alcor-knowledge-actions">
          <Button variant="outline" disabled={busy} onClick={()=>show({id,title:source.title,revision:version})}>查看旧版</Button>
          {!source.archived&&<Button variant="primary" disabled={busy} onClick={()=>confirm?save('restore_version',{version}):ask(true)}>{confirm?'确认恢复':'恢复此版'}</Button>}
        </div>
      </>}
      </>:<>
        {data.summary&&<p>{data.summary}</p>}
        {!!data.keywords?.length&&<small>关键词：{data.keywords.join(' · ')}</small>}
        {data.provenance?.at&&<small>来源记录 · {new Date(data.provenance.at).toLocaleString()}</small>}
        {!source.archived&&<><label>标签<input value={tags} placeholder="用顿号分隔" onChange={e=>edit(e.target.value)}/></label>
          <div className="alcor-knowledge-actions"><Button size="sm" disabled={busy||tags===(source.tags||[]).join('、')} onClick={()=>save('set_tags',{tags:tagList(tags)})}>保存标签</Button></div></>}
        {data.warnings?.map((w,i)=><Notice key={i} tone="warning">{w.message}{w.id&&w.id!==source.id&&<Button size="sm" variant="ghost" onClick={()=>show(w)}>查看资料</Button>}</Notice>)}
        {!!data.related?.length&&<section><h3>相关资料</h3>{data.related.map(r=>
          <button type="button" className="alcor-document-related" key={r.id} onClick={()=>show(r)}>{r.title}<small>{r.reason}</small></button>)}</section>}
      </>)}
    </div>
  </Modal>
}

export function LibraryBatch({call,items,archived,folders,close,done}){
  const [action,set]=useState(archived?'restore':'add_tags'),[destination,move]=useState(''),[tags,edit]=useState('')
  const [busy,wait]=useState(false),[error,fail]=useState('')
  async function save(){
    wait(true);fail('')
    try {
      const extra=action==='move'?{collection:destination}:action.endsWith('tags')?{tags:tagList(tags)}:{}
      done(await call('batch',{items,action,...extra},crypto.randomUUID()))
    }catch(e){fail(errorText(e))}finally{wait(false)}
  }
  return <Modal open title={'批量整理 · '+items.length+' 份'} closeLabel="关闭" className="alcor-editor-dialog" onClose={()=>{if(!busy)close()}}>
    <div className="alcor-knowledge-form">
      <label>操作<select value={action} disabled={busy} onChange={e=>set(e.target.value)}>
        {archived?<option value="restore">恢复</option>:<>
          <option value="add_tags">追加标签</option><option value="set_tags">替换标签</option>
          <option value="move">移动</option><option value="archive">归档</option>
        </>}
      </select></label>
      {action==='move'&&<label>移动到<select value={destination} onChange={e=>move(e.target.value)}>
        <option value="">顶层</option>{folders.map(path=><option key={path} value={path}>{path}</option>)}
      </select></label>}
      {action.endsWith('tags')&&<label>标签<input value={tags} onChange={e=>edit(e.target.value)} placeholder="用顿号分隔"/></label>}
      {action==='set_tags'&&<Notice>替换选中资料的原有标签。留空将清除标签。</Notice>}
      {error&&<Notice tone="error" role="alert">{error}</Notice>}
      <div className="alcor-knowledge-actions"><Button variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button variant="primary" disabled={busy||action==='add_tags'&&!tagList(tags).length} onClick={save}>确认整理</Button></div>
    </div>
  </Modal>
}
