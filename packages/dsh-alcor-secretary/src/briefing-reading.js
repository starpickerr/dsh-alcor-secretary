// New editions use a small Markdown vocabulary. Keep older free-form documents
// intact when splitting could break a list, reference, or code sample.
const sections = new Map([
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

export function readingColumns(markdown) {
  if (!markdown || /^ {0,3}(?:```|~~~|\[.+?\]:|#(?!# )|\|)/m.test(markdown)) return null
  const parts = markdown.replace(/\r\n/g,'\n').split(/^##[ \t]+([^\n]+)\n/gm)
  if (parts.length === 1) return null
  const result = { lead:parts[0].trim(), focus:[], schedule:[], advice:[], other:'' }
  const other = []
  for (let i=1; i<parts.length; i+=2) {
    const heading = parts[i].trim(), key = sections.get(heading)
    if (!key) return null
    for (const raw of parts[i+1].split(/\n\s*\n|\n(?=[-*+]\s|>\s*\*\*AI)/)) {
      const line = raw.trim()
      if (!line) continue
      const suggestion = /^>\s*\*\*AI\s*建议\*\*\s*[:：]\s*(.+)$/u.exec(line)
      if (suggestion || key === 'advice') result.advice.push(suggestion?.[1] || line)
      else if (key === 'other') other.push(line)
      else result[key].push(splitRow(line,heading))
    }
  }
  result.schedule.sort((a,b)=>order(a)-order(b))
  result.other = other.join('\n\n')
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
