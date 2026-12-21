import { cardsFor, clock } from './briefing-cards.js'
import { Evidence, SourceIcon } from './briefing-evidence.jsx'
import { OriginalPanel } from './briefing-panel.jsx'
import { sourceName } from './briefing-source-selection.js'
import { Notice } from './notice.jsx'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, IconChevronRightOutlineRegular, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'


export const markdownLabels = { code: { copyLabel: '复制', copiedLabel: '已复制', toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消换行' } }, footnotes: '脚注' }
const preview = text => <MarkdownText text={text || ''} streaming={false} labels={markdownLabels} />
// Keep references, lists and code in one Markdown document unless the model
// explicitly ended the issue with the optional secondary-news section.
export function splitEdition(body) {
  const lines = body.split('\n')
  let fence = '', cut = -1
  lines.forEach((line,index) => {
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().slice(fence.length).split(fence[0]).join('')) fence = ''
      return
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] || ''
    if (/^#{1,2}\s/.test(line)) cut = /^##\s+其他动态\s*$/.test(line) ? index : -1
  })
  const more = cut > 0 ? lines.slice(cut+1).join('\n').trim() : ''
  return more ? { main:lines.slice(0,cut).join('\n').trim(), more } : { main:body, more:'' }
}

async function hash(value) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('')
}

// Compare source facts, not model prose, ranking, or regenerated item IDs.
export function editionSnapshot(items, profile) {
  return Promise.all(items.map(row => {
    const meta = row.payload || {}
    const identity = [profile,row.source,row.account_id,meta.entity_id || row.thread_id || row.source_id || row.source_item_id || row.id]
    const members = (meta._briefing_members || []).map(m => [m.id,m.title,m.occurred_at]).sort()
    return Promise.all([hash(identity),hash([identity,row.title,row.snippet,row.occurred_at,meta.source_updated_at,
      meta.due_at,meta.start_at,meta.end_at,meta.status,members])])
  }))
}

export function changesSinceRead(previous, latest) {
  if (!Array.isArray(previous)) return []
  const before = new Map(previous)
  return latest.flatMap(([id,signature],index) => before.get(id) === signature ? [] :
    [{ index,kind:before.has(id) ? 'updated' : 'new' }])
}

const sessionMarkers = new Map()
function useReadChanges(node, report, items, enabled) {
  const [updates, setUpdates] = useState([])
  useEffect(() => {
    if (!enabled || !node.current || !globalThis.crypto?.subtle || !globalThis.IntersectionObserver) return
    const profile = globalThis.__ALCOR_BRIEFING_PROFILE__
    let disposed = false, inView = false, timer, commit
    function schedule() {
      clearTimeout(timer)
      if (commit && inView && document.visibilityState === 'visible') timer = setTimeout(commit, 1200)
    }
    const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; schedule() })
    observer.observe(node.current)
    document.addEventListener('visibilitychange',schedule)
    async function compare() {
      const key = 'alcor:edition:'+await hash([profile,report.id])
      const current = await editionSnapshot(items,profile)
      if (disposed) return
      let previous = sessionMarkers.get(key)
      try { if (profile) previous = JSON.parse(localStorage.getItem(key)) || previous } catch { /* Session only. */ }
      setUpdates(changesSinceRead(previous,current))
      commit = () => {
        if (disposed || !inView || document.visibilityState !== 'visible') return
        sessionMarkers.set(key,current)
        try { if (profile) localStorage.setItem(key,JSON.stringify(current)) } catch { /* Quota or disabled storage. */ }
        commit = null
      }
      schedule()
    }
    compare().catch(() => {}) // An unavailable or malformed marker must never block reading.
    return () => {
      disposed = true
      observer.disconnect()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',schedule)
    }
  }, [enabled,report.id,report.generated_at])
  return updates
}

function Edition({ detail, sources, timeZone, revision, busy, renderActions, createTask, openCalendarDay, picker, headline, modal, progress, onProcessing }) {
  const [focused,setFocused]=useState(null),[full,setFull]=useState(false),[narrow,setNarrow]=useState(false)
  const [more,setMore]=useState(false),[checked,setChecked]=useState(null)
  const [batchBusy,setBatchBusy]=useState(false),[error,setError]=useState('')
  const shell=useRef(),paper=useRef(),buttons=useRef([]),batchButton=useRef(),scroll=useRef()
  const report=detail.briefing
  const cards=useMemo(()=>cardsFor(detail,timeZone),[detail,timeZone])
  const updates=useReadChanges(paper,report,detail.items,!revision&&!detail.scopeChanged&&report.status==='completed')
  const selecting=checked!==null
  const split=focused!==null
  const overlay=split&&(full||narrow)
  const primary=cards.filter(c=>!c.other),secondary=cards.slice(primary.length)
  const eligible=cards.filter(c=>c.canCreate)
  const chosen=eligible.filter(c=>checked?.includes(c.target.id))
  const disabled=busy||batchBusy||!!revision
  useEffect(()=>()=>{
    if(batchBusy)onProcessing(false)
  },[batchBusy,onProcessing])
  function close(){
    const button=buttons.current[focused]
    const top=scroll.current.scrollTop
    setFocused(null);setFull(false)
    requestAnimationFrame(()=>{scroll.current?.scrollTo({top});button?.focus({preventScroll:true})})
  }
  function move(i){
    if(cards[i].other)setMore(true)
    setFocused(i)
    requestAnimationFrame(()=>buttons.current[i]?.scrollIntoView({block:'nearest'}))
  }
  function toggleBatch(){
    setFocused(null);setFull(false);setError('')
    setChecked(selecting?null:[])
    if(selecting)batchButton.current?.focus({preventScroll:true})
  }
  useEffect(()=>{
    const resize=new ResizeObserver(([entry])=>setNarrow(entry.contentRect.width<840))
    resize.observe(shell.current)
    return ()=>resize.disconnect()
  },[])
  useEffect(()=>{
    function escape(e){
      if(e.key!=='Escape'||e.defaultPrevented||modal||batchBusy||shell.current?.querySelector('.br-popup'))return
      if(!split&&!selecting)return
      e.stopPropagation();e.preventDefault()
      if(selecting)toggleBatch()
      else if(full&&!narrow)setFull(false)
      else close()
    }
    document.addEventListener('keydown',escape,true)
    return ()=>document.removeEventListener('keydown',escape,true)
  })
  async function batch(){
    if(batchBusy)return
    onProcessing(true);setBatchBusy(true);setError('')
    const failures=[]
    for(const card of chosen){
      try{await createTask({...card.target,title:card.title})
        setChecked(prev=>prev.filter(id=>id!==card.target.id))
      }catch(e){failures.push(card.title+' · '+e.message)}
    }
    setBatchBusy(false);onProcessing(false)
    if(failures.length)setError(failures.join('。'))
    else {setChecked(null);setError('已建立 '+chosen.length+' 件事务')}
  }
  function renderCard(card){
    const i=cards.indexOf(card), first=card.originals[0],id=card.target?.id
    const selected=selecting?checked.includes(id):focused===i
    const names=[...new Set(card.originals.map(r=>sourceName(['elearning','email'].includes(r.source)?{source:r.source}:sources.find(s=>s.source===r.source)||r)))]
    const emails=card.originals.filter(r=>r.source==='email').length
    const badges=[...new Set(card.rows.flatMap(row=>updates.filter(u=>detail.items[u.index]===row).map(u=>u.kind==='new'?'新增':'有变化')))]
    return <button type="button" key={i} ref={el=>{buttons.current[i]=el}} className="alcor-event-card" data-selected={selected}
      role={selecting?'checkbox':undefined} aria-checked={selecting?selected:undefined} aria-pressed={selecting?undefined:selected}
      disabled={selecting?(disabled||!card.canCreate):!first}
      onClick={()=>{
        if(!selecting){setFocused(i);return}
        setChecked(prev=>selected?prev.filter(n=>n!==id):[...prev,id])
      }}>
      <span aria-hidden="true" className={selecting?'br-check':'alcor-event-number'}>{selecting?(selected?'✓':''):String(i+1).padStart(2,'0')}</span>
      <span className="br-copy"><span className="br-title"><b>{card.title}</b>{card.deadline&&<time>{card.deadline}</time>}</span>
        {card.summary&&card.summary!==card.title&&<span>{card.summary}</span>}
        {card.changes.map((change,n)=><span key={n}>{change}</span>)}
        {card.advice&&<span className="br-advice"><b>AI 建议</b>　{card.advice}</span>}
        <span className="br-meta">{first&&<SourceIcon source={first.source}/>}
          {[names.join('、'),emails>1&&emails+' 封',first?.sender||first?.metadata.course_name,
            first?.occurred_at&&clock(first.occurred_at,timeZone),...badges].filter(Boolean).join(' · ')}</span>
      </span>
      {!selecting&&<IconChevronRightOutlineRegular size={16}/>}
    </button>
  }
  return <section ref={shell} className="alcor-edition" aria-label="简报正文" data-full={overlay}>
    <div className="br-paper" inert={overlay||undefined}>
      <div className="br-scroll" ref={scroll}>
        <div className="br-page" ref={paper}>
          {progress}
          <div className="br-toolbar">{picker}
            {!revision&&!!cards.length&&<button className="br-pill" ref={batchButton} disabled={busy||batchBusy||(!selecting&&!eligible.length)}
              onClick={toggleBatch}>{selecting?'取消选择':'批量处理'}</button>}
          </div>
          <h2 className="alcor-edition-headline">{headline}</h2>
          <Evidence {...{detail,sources,timeZone,preview}} count={cards.length}/>
          {report.error_message&&!detail.scopeChanged&&<Notice tone="warning" role="status">{report.error_message}</Notice>}
          {detail.scopeChanged&&<Notice>来源已更改，请更新简报。</Notice>}
          <h3>今日重点 <small>{primary.length}</small></h3>
          {primary.map(renderCard)}
          {!primary.length&&(!cards.length&&report.body?<div className="alcor-edition-body">{preview(report.body)}</div>:<p className="alcor-muted">暂无重点事项</p>)}
          {!!secondary.length&&<>
            <button className="br-other" aria-expanded={selecting||more} disabled={selecting} onClick={()=>{
              if(more&&focused>=primary.length&&focused!==null){setFocused(null);setFull(false)}
              setMore(!more)
            }}>
              <b>其他动态</b><small>{secondary.length}</small><span>{!more&&!selecting&&secondary.map(c=>c.title).join('、')}</span><IconChevronRightOutlineRegular size={16}/>
            </button>
            {(more||selecting)&&secondary.map(renderCard)}
          </>}
        </div>
      </div>
      {error&&<Notice role="status">{error}</Notice>}
      {selecting&&<div className="br-batch">
        <label><input type="checkbox" checked={eligible.length>0&&chosen.length===eligible.length} disabled={disabled||!eligible.length}
          onChange={e=>setChecked(e.target.checked?eligible.map(c=>c.target.id):[])}/>全选</label>
        <span aria-live="polite">已选 {chosen.length} 件</span>
        <Button variant="primary" disabled={disabled||!chosen.length} onClick={batch}>{batchBusy?'正在建立…':'建立事务'}</Button>
      </div>}
    </div>
    {split&&cards[focused]&&<OriginalPanel key={focused} card={cards[focused]} index={focused} total={cards.length} full={overlay}
      toggleFull={()=>setFull(!full)} {...{narrow,move,close,sources,detail,revision,renderActions,timeZone,openCalendarDay,preview}}/>}
  </section>
}

export function BriefingReport(props) {
  const {briefing,scopeChanged}=props.detail
  return <Edition key={JSON.stringify([briefing.id,props.revision,briefing.generated_at,scopeChanged])} {...props}/>
}
