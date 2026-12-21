import { readingEvents, eventDeadline, readingLinks } from './briefing-reading.js'
import { sourceName } from './briefing-source-selection.js'

export const saved = row => ['completed','partial'].includes(row.status)
export const clock = (value,timeZone,seconds=false) => Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',...(seconds?{second:'2-digit'}:{}),timeZone:timeZone||undefined}) : '—'
export const localDay = (value,timeZone) => new Date(value).toLocaleDateString('sv-SE',{timeZone:timeZone||undefined})
export const dayName = day => new Date(day+'T12:00Z').toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long',timeZone:'UTC'})
export function choicesFor(detail) {
  const rows = (detail.revisions || []).filter(saved).sort((a,b)=>b.number-a.number)
  const current = rows[0]
  if (!current && saved(detail.briefing)) return [{number:0,created_at:detail.briefing.generated_at}]
  return rows.map(row=>({...row,number:row===current && saved(detail.briefing)?0:row.number}))
}
export function filteredRuns(rows,status,days,today,zone) {
  const floor = new Date(Date.parse(today)-(days-1)*86400000).toISOString().slice(0,10)
  return rows.filter(row=>{
    const date=localDay(row.createdAt,zone)
    return date>=floor && date<=today && (status==='all' || (status==='failed'
      ? ['failed','interrupted','cancelled'].includes(row.phase) : row.phase==='completed'))
  })
}

const emailAddress = label => label?.match(/[^\s<>()，,;]+@[^\s<>()，,;]+/u)?.[0]
export function accountLabel(sources,row) {
  const source=sources.find(s=>s.source===row.source && s.accountId===row.account_id)
  return emailAddress(row.name) || emailAddress(source?.label) || emailAddress(row.account_id) || row.name || source?.label || row.account_id
}
export function evidenceFor(detail,sources) {
  const windows=Object.entries(detail.briefing.source_windows||{}).map(([key,w])=>({...w,source:w.source||key.split(':')[0]}))
  const snapshots=detail.mail||[]
  const all=[...windows,...snapshots,...detail.items]
  const ranges=new Set(windows.map(w=>JSON.stringify([w.start,w.end])))
  const groups=Array.from(new Set(all.map(w=>w.source).filter(Boolean)),source=>{
    const rows=snapshots.filter(w=>w.source===source)
    const periods=windows.filter(w=>w.source===source)
    const accounts=new Map()
    if(source==='email') for(const row of [...periods,...rows,...detail.items.filter(r=>r.source===source)]) {
      const key=row.account_id||row.name
      if(key && !accounts.has(key))accounts.set(key,{...row,label:accountLabel(sources,row)})
    }
    const name=source==='email'?'邮箱':source==='elearning'?'eLearning':sourceName(sources.find(s=>s.source===source)||{source,label:periods[0]?.name})
    return {source,name,periods,accounts:[...accounts.values()],rows,candidate:rows.length,
      selected:rows.filter(r=>r.category==='selected').length,filtered:rows.filter(r=>r.category==='filtered').length}
  })
  const shared=ranges.size===1 && windows[0].start && windows[0].end && groups.every(g=>g.periods.length) ? windows[0]:null
  return {shared,groups,incomplete:detail.briefing.status!=='completed'||windows.some(w=>w.uncovered||w.error)}
}

export function originTarget(row,sources) {
  const url=readingLinks([row]).originals[0]?.url
  if(url) return {url}
  if(row.source==='email' && row.source_id) {
    const mailbox=sources.find(s=>s.source==='email'&&s.accountId===row.account_id)?.arguments?.account_id
    if(mailbox)return {mailbox,account_id:row.account_id,source_id:row.source_id}
  }
}

const plain = text => (text||'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[*#`]/g,'').trim()
const summary = text => plain(text).split('\n').find(line=>line.trim())?.slice(0,155)||''
const sortTime = (a,b) => Date.parse(b.occurred_at)-Date.parse(a.occurred_at)||String(a.id).localeCompare(String(b.id))

// Join by snapshot identity. Equal subjects or a similar model summary are not evidence of identity.
function documents(rows,mail) {
  const docs=new Map()
  for(const row of rows) {
    const members=row.payload?._briefing_members || []
    const refs=members.length?[...members]:[{id:row.source_item_id||row.id}]
    if(row.source_item_id&&!refs.some(m=>m.id===row.source_item_id))refs.push({id:row.source_item_id})
    for(const ref of refs) {
      const snapshot=mail.get(ref.id)
      const own=ref.id===row.source_item_id || ref.id===row.id
      const base=own?row:{source:row.source,account_id:row.account_id}
      const doc={...base,...ref,...snapshot}
      docs.set(ref.id,{...doc,metadata:{...base.payload,...snapshot?.metadata},
        body:snapshot?.body || snapshot?.metadata?.body || base.payload?.body || ref.body || ref.summary || base.payload?._briefing_report || doc.snippet || '',
        event:snapshot?.decision?.summary || ref.summary || doc.snippet})
    }
  }
  return [...docs.values()].sort(sortTime)
}

export function cardsFor(detail,timeZone) {
  const {items,briefing,actions={}}=detail
  const columns=readingEvents(briefing.body||'',items)
  const mail=new Map((detail.mail||[]).map(r=>[r.id,r]))
  const seen=new Set(), cards=[]
  function append(parts,other) {
    const rows=[...new Set(parts.flatMap(part=>part.items||[part.item]).filter(Boolean))]
    if(!rows.length)return
    rows.forEach(row=>seen.add(row))
    const first=parts[0]
    const originals=documents(rows,mail)
    const linked=rows.find(row=>actions[row.id]?.todo?.target_id||actions[row.id]?.todo?.business)
    const target=linked||rows.filter(row=>!row.payload?._preview_only).sort((a,b)=>a.id.localeCompare(b.id))[0]
    const title=parts.length>1?'核对 '+originals.length+' 条账号安全提醒':
      first.title || (rows.length>1 && first.text.length<=36 ? plain(first.text) : first.item?.title) || summary(first.text)
    const text=parts.map(p=>summary(p.text.includes('\n') ? p.item?.snippet || p.text:p.text)).join(' · ')
    const snippets=[...new Set(rows.map(r=>summary(r.snippet)).filter(Boolean))].join('、').slice(0,155)
    const deadline=parts.map(p=>eventDeadline(p,timeZone)).find(Boolean)
      || rows.map(item=>eventDeadline({item,text:''},timeZone)).find(Boolean)
    const advice=parts.map(p=>p.advice).filter(Boolean).join(' ')
    cards.push({title,other,rows,target,originals,deadline,advice,summary:text===title?snippets:text,
      changes:parts.map(p=>p.change).filter(Boolean),canCreate:!!target&&!linked&&!rows.some(r=>{
        const a=actions[r.id]?.todo
        return ['detached','deleted'].includes(a?.state)||a?.result?.operation==='matching_required'
      })})
  }
  for(const group of [...(columns?.focus||[]),...(columns?.schedule||[])])append(group,false)
  for(const group of columns?.other||[])append(group,true)
  for(const item of items)if(!seen.has(item))append([{item,title:item.title,text:item.payload?._briefing_report||item.snippet||''}],item.section==='fyi')
  const result=combine(cards.sort((a,b)=>Number(a.other)-Number(b.other)),detail)
  // Unstructured legacy editions may have no source anchors. Keep the complete
  // document accessible without guessing which paragraph belongs to a card.
  if(!columns && result.length && !detail.scopeChanged)result[0].legacyBody=briefing.body
  return result
}

// A model can explicitly bind several ids to one entry. Saved editions can also
// contain separate entries for the same provider permalink (e.g. course + email).
function identities(row) {
  const p=row.metadata||{}
  const keys=[]
  const urls=[row.url,p.url,p.event_url,p.assignment_url,...(row.body||'').match(/https?:\/\/[^\s<>"）)，。]+/gu)||[]]
  for(const raw of urls){
    const url=URL.parse(raw)
    if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)continue
    const path=url.pathname.replace(/\/$/,'')
    if(/\/(?:assignments|events|announcements|quizzes|calendar_events|discussion_topics|issues|pull)\/[\w-]+$/i.test(path))
      keys.push(url.origin+path)
  }
  return [...new Set(keys)]
}
function combine(cards,detail) {
  const output=[], owners=new Map()
  for(const card of cards) {
    const keys=[...new Set(card.originals.flatMap(identities))]
    // A digest referencing several assignments is not itself one of them.
    if(keys.length>1){output.push(card);continue}
    const prior=owners.get(keys[0])
    if(prior && !card.originals.some(doc=>prior.originals.some(old=>old.source===doc.source))){
      prior.originals.push(...card.originals)
      prior.rows.push(...card.rows)
      prior.deadline ||= card.deadline
      if(card.summary&&card.summary!==prior.summary)prior.summary=[prior.summary,card.summary].filter(Boolean).join(' · ').slice(0,180)
      prior.advice=[...new Set([prior.advice,card.advice].filter(Boolean))].join(' ')
      prior.changes.push(...card.changes)
      prior.target=prior.rows.find(row=>detail.actions?.[row.id]?.todo?.target_id)||prior.target||card.target
      prior.canCreate=prior.canCreate && card.canCreate
    } else {
      output.push(card)
      for(const key of keys)owners.set(key,card)
    }
  }
  return output
}
