import React, { useEffect, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'

const status={waiting:'等待索引',indexing:'正在索引',ready:'已扫描',offline:'无法访问',paused:'已暂停',revoked:'已解除'}
export function FinderPanel({api,call,close,changed,open}) {
  const [roots,setRoots]=useState(null), [busy,setBusy]=useState(false)
  const [error,setError]=useState(''), [remove,confirm]=useState('')
  const [refresh,reload]=useState(0)
  useEffect(()=>{
    let active=true,timer
    async function poll(){
      try {
        const rows=await call(api,'finder_list',{})
        if(active)setRoots(rows)
      } catch(e){if(active)setError(e.message)}
      finally {if(active)timer=setTimeout(poll,1600)}
    }
    poll()
    return ()=>{active=false;clearTimeout(timer)}
  },[api,call,refresh])
  async function act(method,args){
    if(busy)return
    setBusy(true);setError('');confirm('')
    try {
      if(await call(api,'finder_'+method,args))changed()
      reload(n=>n+1)
    } catch(e){setError(e.message)}
    finally {setBusy(false)}
  }
  return <Modal open title="本机索引" closeLabel="关闭" onClose={()=>!busy&&close()} className="alcor-editor-dialog">
    <div className="alcor-knowledge-form alcor-finder">
      <small>原件留在 Mac，请单独备份。当前工作区可检索所选文件及目录中的正文，相关摘录可随 DSH 对话发送给模型。仅选择允许使用的资料。</small>
      <div className="alcor-knowledge-actions">
        <Button variant="primary" disabled={busy} onClick={()=>act('choose',{folder:true})}>选择目录</Button>
        <Button variant="outline" disabled={busy} onClick={()=>act('choose',{folder:false})}>选择文件</Button>
      </div>
      <small>支持 PDF、图片、文本、Markdown、DOCX、PPTX 和 XLSX，每份最多 64 MiB。每个目录最多 5000 份。暂停后停止读取，解除后清除专属正文索引，保留批注。</small>
      {error&&<p role="alert">{error}</p>}
      {!roots?<p role="status">正在读取…</p>:!roots.length?<p>尚未添加来源</p>:roots.map(root=>{
        const {id,state,folder}=root
        return <section key={id}>
          <strong>{root.name}</strong>
          <div role="status">{status[state]} {root.progress}</div>
          <div className="alcor-knowledge-actions">
            {state!=='revoked'&&<>
              {['ready','waiting','indexing'].includes(state)&&<Button size="sm" disabled={busy} onClick={()=>act('pause',{id})}>暂停</Button>}
              {!['waiting','indexing'].includes(state)&&<Button size="sm" disabled={busy} onClick={()=>act('retry',{id})}>{state==='paused'?'继续索引':'重新扫描'}</Button>}
              {remove===id?<><Button size="sm" disabled={busy} onClick={()=>confirm('')}>取消</Button>
                <Button size="sm" disabled={busy} onClick={()=>act('revoke',{id})}>确认解除</Button></>:
                <Button size="sm" disabled={busy} onClick={()=>confirm(id)}>解除授权</Button>}
            </>}
            <Button size="sm" disabled={busy} onClick={()=>act('choose',{id,folder})}>{state==='revoked'?'重新授权':'重新定位'}</Button>
          </div>
          <details><summary>文件与批注 · {root.docs.length}</summary>
            {root.docs.map(doc=><div key={doc.id} className="alcor-finder-file">
              <Button size="sm" variant="ghost" disabled={busy||!['ready','indexing'].includes(state)}
                onClick={()=>open({id:doc.id,kind:'finder',revision:doc.revision,title:doc.name})}>{doc.name}</Button>
              {doc.issue&&<small>{doc.issue}</small>}
              {doc.note&&<small>批注 · {doc.note}</small>}
            </div>)}
          </details>
        </section>
      })}
    </div>
  </Modal>
}

export function FinderReader({api,call,target,close,inline}) {
  const [page,go]=useState(target.page||1), [source,set]=useState(null)
  const [saved,save]=useState(null), [note,edit]=useState(''), [busy,wait]=useState(false)
  const [error,fail]=useState(''), mark=useRef(null)
  const {id,revision}=target
  useEffect(()=>{
    let active=true,timer
    set(null);fail('')
    async function load(){
      try {
        const row=await call(api,'read',{id,revision,page})
        if(!active)return
        set(row)
        fail('')
        save(prev=>prev??row.note)
      } catch(e){if(active){set(null);fail(e.message)}}
      if(active)timer=setTimeout(load,4000)
    }
    load()
    return ()=>{active=false;clearTimeout(timer)}
  },[api,id,revision,page,call])
  useEffect(()=>{if(saved!=null)edit(saved)},[saved])
  useEffect(()=>{if(source)mark.current?.scrollIntoView({block:'center'})},[source?.id,page])
  async function act(method){
    if(busy)return
    wait(true);fail('')
    try {
      const writing=method==='finder_note'
      await call(api,method,{id,revision,...(writing&&{text:note,previous:saved})})
      if(writing)save(note)
    } catch(e){fail(e.message)}
    finally{wait(false)}
  }
  const body=Array.from(source?.text||'')
  const start=target.page===page?target.start??0:0
  const stop=target.page===page?target.stop??start:0
  const content=<div className="alcor-knowledge-reader alcor-finder">
    {inline&&<strong>{target.title}</strong>}
    {error&&<p role="alert">{error}</p>}
    {!source&&!error&&<p role="status">正在核对原件…</p>}
    {source&&<>
      <div className="alcor-knowledge-actions">
        <Button size="sm" disabled={page<=1} onClick={()=>go(page-1)}>上一处</Button>
        <span>{source.location} · {page}/{source.page_count}</span>
        <Button size="sm" disabled={page>=source.page_count} onClick={()=>go(page+1)}>下一处</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={()=>act('finder_reveal')}>在访达中显示</Button>
      </div>
      {source.index_notice&&<small>{source.index_notice}</small>}
      <div className="alcor-knowledge-text">{body.slice(0,start).join('')}{stop>start&&<mark ref={mark}>{body.slice(start,stop).join('')}</mark>}{body.slice(stop).join('')}</div>
      <label>本机批注<textarea aria-label="本机批注" maxLength={20000} value={note} onChange={e=>edit(e.target.value)}/></label>
      <Button size="sm" variant="outline" disabled={busy||saved===null||note===saved} onClick={()=>act('finder_note')}>保存批注</Button>
    </>}
  </div>
  return inline?content:<Modal open title={target.title} closeLabel="关闭" className="alcor-editor-dialog alcor-knowledge-dialog" onClose={close}>{content}</Modal>
}
