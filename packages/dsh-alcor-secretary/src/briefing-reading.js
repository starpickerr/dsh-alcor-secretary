// New editions use a small Markdown vocabulary. Keep older free-form documents
// intact when splitting could break a list, reference, or code sample.
const sections = new Map([
  ['上次记录（本次未更新）','other'],['需要关注','focus'],['信息更新','other'],
  ['今日重点','focus'],['今日安排','schedule'],['近期安排','schedule'],['明日预告','schedule'],
  ['重要变化','schedule'],['AI 建议','advice'],['AI建议','advice'],['值得留意','other'],['其他动态','other'],
])
const timing = /^(?:(?:今天|今日|明天|明日|后天|今晚|明早|明晚|上午|中午|下午|晚上|早上|早晨|今早|明晨|周[一二三四五六日天]|\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2})\s*)*(?:(?:[01]?\d|2[0-3])[:：][0-5]\d(?:\s*[-–至]\s*\d{1,2}[:：]\d{2})?|\d{1,2}点(?:半|\d{1,2}分)?|全天)?(?:\s*(?:之前|以前|前|截止))?$/u
function splitRow(line, heading) {
  let text = line.replace(/^[-*+]\s+/, '').trim(), time = '', change = ''
  const bold = /^\*\*(.+?)\*\*[\s：:，、|｜—-]+(.+)$/u.exec(text)
  const plain = /^(.{1,25}?)(?:\s+[|｜—]\s*|[：，、]|\s+)(.+)$/u.exec(text)
  const candidate = bold || plain
  if (candidate && timing.test(candidate[1]) && !/^(?:之前|以前|前|截止)$/.test(candidate[1])) {
    time = candidate[1].trim()
    text = candidate[2].trim()
    if (time && /^(前|之前|截止)\s+/.test(text)) {
      time += ' ' + text.split(/\s/)[0]
      text = text.replace(/^\S+\s+/,'')
    }
  }
  if (heading === '明日预告' && !/^(明|后天|周|\d+月)/.test(time)) time = ('明天 ' + time).trim()
  const note = /^(.+?)(?:　\*([^*]+)\*|[，。；\s]+(原定.+|原计划.+|原时间.+))$/u.exec(text)
  if (note) { text = note[1]; change = note[2] || note[3] }
  return { time, text, change }
}

function order({ time }) {
  const match = /(\d{1,2})(?:[:：](\d{2})|点(半)?)/.exec(time)
  const date = /(\d{1,2})月(\d{1,2})日/.exec(time)
  const day = date ? 10+Number(date[1])*31+Number(date[2]) : /^后天/.test(time) ? 2 : /^明/.test(time) ? 1 : 0
  const period = /晚/.test(time) ? 19 : /下午/.test(time) ? 15 : /中午/.test(time) ? 12 : /早|晨|上午/.test(time) ? 8 : 0
  const hour = match ? Number(match[1]) + (period >= 12 && Number(match[1]) < 12 ? 12 : 0) : period
  return time ? day*1440 + hour*60 + Number(match?.[2] ?? (match?.[3] ? 30 : 0)) : Infinity
}

export function readingColumns(markdown, bind) {
  if (!markdown || /^ {0,3}(?:```|~~~|\[.+?\]:|#(?!# )|\|)/m.test(markdown)) return null
  const parts = markdown.replace(/\r\n/g,'\n').split(/^##[ \t]+([^\n]+)\n/gm)
  if (parts.length === 1) return null
  const result = { lead:parts[0].trim(), focus:[], schedule:[], advice:[], other:'' }
  const other = []
  for (let i=1; i<parts.length; i+=2) {
    const heading = parts[i].trim(), key = sections.get(heading)
    if (!key) return null
    let position = 0, last
    for (const raw of parts[i+1].split(/\n\s*\n|\n(?=[-*+]\s|>\s*\*\*AI)/)) {
      const line = raw.trim()
      if (!line) continue
      const suggestion = /^>\s*\*\*AI\s*建议\*\*\s*[:：]\s*(.+)$/u.exec(line)
      if (suggestion || key === 'advice') {
        result.advice.push(suggestion?.[1] || line)
        if (suggestion && last) last.advice = suggestion[1]
      }
      else {
        const value = bind?.(heading,position++,line) ?? line
        last = key === 'other' ? {text:value} : splitRow(value,heading)
        if (key === 'other') other.push(last)
        else result[key].push(last)
      }
    }
  }
  result.schedule.sort((a,b)=>order(a)-order(b))
  result.secondary = other
  result.other = other.map(row=>row.text).join('\n\n')
  return result
}

export function readingLinks(items, actions, timeZone) {
  const urls = new Map(), days = new Set()
  for (const row of items) {
    const url = URL.parse(row.url)
    if (url && ['http:','https:'].includes(url.protocol) && !url.username && !url.password && !urls.has(url.href)) {
      urls.set(url.href,{title:row.title,url:url.href})
    }
    const source = row.source === 'calendar_agenda' && row.payload?.alcor_calendar_event_id ? row.payload : null
    const link = actions?.[row.id]?.calendar
    const target = source || (link?.target_id && !link.business?.unresolved && !['deleted','detached'].includes(link.state) ? link.business : null)
    const start = target?.start_at
    if (typeof start !== 'string' || !/^\d{4}-\d\d-\d\d/.test(start) || !Number.isFinite(Date.parse(start))) continue
    days.add(target.all_day || start.length === 10 ? start.slice(0,10) : new Date(start).toLocaleDateString('sv-SE',{timeZone}))
  }
  return { originals:[...urls.values()], days:[...days].sort() }
}

// The stored edition mixes single-paragraph editorial entries with complete
// Markdown reports. Protect the latter before reading headings or splitting rows.
function protectReports(body, items) {
  let marker = '\uE000'
  while (body.includes(marker)) marker += marker
  const byTitle = new Map()
  for (const item of items) {
    if (!item.title) continue
    const report = (item.payload?._briefing_report || item.snippet || '').replace(/\r\n/g,'\n').trim()
    if (!report) continue
    const list = byTitle.get(item.title) || []
    list.push({item,report})
    byTitle.set(item.title,list)
  }
  const matches = new Map()
  const anchors = /^(?:\*\*([^\n]+?)\*\*[　 \t]+|### ([^\n]+)\n)/gm
  let start = 0, output = '', match
  while ((match = anchors.exec(body))) {
    const choices = byTitle.get(match[1] || match[2])
    if (!choices) continue
    const offset = anchors.lastIndex
    const found = choices.filter(({report}) => body.startsWith(report, offset) &&
      (offset + report.length === body.length || body[offset + report.length] === '\n'))
    if (!found.length) continue
    const report = found.reduce((a,b) => a.report.length >= b.report.length ? a : b).report
    const rows = found.filter(row => row.report === report)
    const token = marker + matches.size
    // An ambiguous title and text must never supply someone else's action.
    matches.set(token,{title:match[1] || match[2], text:report, item:rows.length === 1 ? rows[0].item : null})
    output += body.slice(start,match.index) + token
    start = anchors.lastIndex = offset + report.length
  }
  return {text:output + body.slice(start), matches, marker}
}

function eventParts(row, matches) {
  const stored = matches.get(row.text)
  if (stored) return {...row,...stored}
  const bold = /^\*\*([^*\n]+)\*\*\s*(.*)$/u.exec(row.text)
  if (!bold) return {...row,title:''}
  if (/^(?:考试前|本周内|本周末|月底前|尽快|今天内)$/u.test(bold[1]) && !row.time)
    return {...row,time:bold[1],title:'',text:bold[2]}
  return {...row,title:bold[1],text:bold[2]}
}

function alertKey({item, title, text}) {
  if (item?.source !== 'email' || !item.account_id || !/^(?:security alert|安全提醒|安全警报)$/i.test(title.trim())) return
  const sender = item.sender_email || item.payload?.sender_email || item.sender
  const addresses = new Set(text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) || [])
  if (addresses.size > 1 || (!sender && !addresses.size)) return
  return JSON.stringify([item.account_id, sender, title.toLowerCase(), ...addresses])
}

// Only remove a common, literal prefix. Quotes, links and differing addresses stay intact.
export function alertPresentation(parts) {
  const prefix = /^([\w.+-]+@[\w.-]+\.[a-z]{2,})\s+(?=\S)/i.exec(parts[0].text)
  if (!prefix || !parts.every(part => part.text.startsWith(prefix[0]))) return {parts}
  return {account:prefix[1],parts:parts.map(part=>({...part,text:part.text.slice(prefix[0].length)}))}
}

function events(rows, matches, group) {
  const result = [], alerts = new Map()
  for (const row of rows) {
    const part = eventParts(row,matches)
    const identity = group && alertKey(part)
    if (identity && alerts.has(identity)) {
      alerts.get(identity).push(part)
      continue
    }
    const parts = [part]
    if (identity) alerts.set(identity,parts)
    result.push(parts)
  }
  return result
}

export function readingEvents(body, items) {
  const {text,matches,marker} = protectReports(body.replace(/\r\n/g,'\n'),items)
  // Bind before sorting by time. Position plus the exact stored line prevents
  // stale associations on edited editions and distinguishes identical wording.
  const entries = new Map()
  for (const item of items) {
    const entry = item.payload?._briefing_entry
    if (!entry || !Number.isInteger(entry.position)) continue
    const key = JSON.stringify([entry.heading, entry.position, entry.text])
    if (!entries.has(key)) entries.set(key, [])
    entries.get(key).push(item)
  }
  const columns = readingColumns(text,(heading,index,line)=>{
    const rows = entries.get(JSON.stringify([heading,index,line]))
    if (!rows) return
    const token = marker + matches.size
    const row = splitRow(line,heading)
    matches.set(token,{...eventParts(row,matches), item:rows[0], items:rows})
    return token
  })
  if (!columns) return null
  const {lead,focus,schedule,advice} = columns
  const edition = {
    lead, advice,
    focus:events(focus,matches,true),
    schedule:events(schedule,matches,false).sort((a,b)=>order(a[0])-order(b[0])),
    other:events(columns.secondary,matches,true),
  }
  // Unknown Markdown layouts keep the untouched original rather than exposing placeholders.
  if ([lead,...advice].some(value=>value.includes(marker)) ||
      [...edition.focus,...edition.schedule,...edition.other].flat().some(row=>row.text.includes(marker))) return null
  return edition
}

export function eventDeadline(part, timeZone) {
  if (part.time) return part.time
  const due = part.item?.payload?.due_at
  if (typeof due === 'string' && /^\d{4}-\d\d-\d\dT/.test(due) && Number.isFinite(Date.parse(due))) {
    return new Date(due).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,timeZone})+' 截止'
  }
  const deadline = /^\s*[-*]?\s*截止时间[（(]北京时间[）)][:：]\s*(\d{4}-\d\d-\d\d \d\d:\d\d)\s*$/m.exec(part.text)
  return deadline ? deadline[1]+' 截止（北京时间）' : ''
}
