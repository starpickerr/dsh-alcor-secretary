import React, { useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { candidates, searchContext } from './mail-context.js'

export function ReferencePicker({ session, state, organizer, draft, original, update }) {
  const [open,show]=useState(false)
  const [kind,choose]=useState('history')
  const [query,search]=useState('')
  const [found,setFound]=useState([])
  const [error,fail]=useState('')
  const [busy,wait]=useState(false)
  const selected=draft.references || []
  const active=item=>selected.some(row=>row.key===item.key)
  function toggle(item) {
    update({references:active(item)?selected.filter(row=>row.key!==item.key):[...selected,item]})
  }
  useEffect(()=>{
    if (!open) return
    let current=true
    fail('');setFound([])
    if (kind==='history') {
      setFound(candidates(state,query))
      wait(false)
      return
    }
    wait(true)
    const timer=setTimeout(()=>{
      void searchContext(organizer,session.owner(),{kind,query,source:original?.source_id})
        .then(rows=>{ if (current) setFound(rows) })
        .catch(e=>{ if (current) fail(e.message) })
        .finally(()=>{ if (current) wait(false) })
    },250)
    return ()=>{current=false;clearTimeout(timer)}
  },[open,kind,query,session,organizer,original,state.rows])
  return <>
    <button type="button" className="mail-link" onClick={()=>show(true)} disabled={draft.locked||!!draft.pending}>
      参考资料{selected.length?' · '+selected.length:''}
    </button>
    {open&&<Modal open title="选择参考资料" closeLabel="关闭" onClose={()=>show(false)} className="mail-review">
      <div className="mail-context">
        <p>生成建议时会向所选模型提供勾选的文字，最多 4 段。摘录仅供本次写作使用，随草稿保存的内容不含摘录。</p>
        <div className="mail-actions">
          <select aria-label="参考来源" value={kind} onChange={e=>{choose(e.target.value);search('')}}>
            <option value="history">当前邮箱</option>
            {organizer&&<option value="library">知识库</option>}
            {organizer&&original&&<option value="task">关联事务</option>}
          </select>
          {kind!=='task'&&<input type="search" maxLength={240} aria-label="查找参考资料" placeholder="输入关键词"
            value={query} onChange={e=>search(e.target.value)}/>}
        </div>
        {!!selected.length&&<div className="mail-actions">
          <Button size="sm" variant="ghost" onClick={()=>update({references:[]})}>清除所选</Button>
          <span>已选 {selected.length} 段</span>
        </div>}
        {error?<p role="alert">{error}</p>:busy?<p role="status">正在查找…</p>:
          kind==='library'&&!query.trim()?<p>输入关键词查找知识库资料。</p>:!found.length&&<p>暂无可用资料。</p>}
        <div className="mail-excerpts">
          {found.map(item=><label key={item.key}>
            <input type="checkbox" checked={active(item)} disabled={selected.length>=4&&!active(item)} onChange={()=>toggle(item)}/>
            <span><strong>{item.title}</strong>{item.text}</span>
          </label>)}
        </div>
        <div className="mail-actions"><Button variant="primary" onClick={()=>show(false)}>完成选择</Button></div>
      </div>
    </Modal>}
  </>
}
