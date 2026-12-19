export const mailboxKey = row => JSON.stringify([row.id,row.user,row.host,row.port,row.folder])
export const addressList = value => [...new Set(value.split(/[;,，；]+/).map(item => item.trim()).filter(Boolean))]
export const messageText = row => row?.payload?.body || row?.snippet || ''
export const shortName = address => address.split('@')[0]
export const title = row => row?.title || '（无主题）'
export const sender = row => row?.sender || row?.sender_email || '未知发件人'
export const thread = row => row.thread_id || row.source_id
const byTime = (a,b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at)

export function conversations(rows) {
  const groups = new Map()
  for (const row of [...rows].sort(byTime)) {
    const key = thread(row)
    if (!groups.has(key)) groups.set(key,{...row,earlier:[]})
    else groups.get(key).earlier.push(row)
  }
  return [...groups.values()]
}

export function smartGroups(rows, answered) {
  const groups = ['需要回复','最新回信','已回复','通知与订阅'].map(name => ({name,rows:[]}))
  for (const row of rows) {
    const notification = row.list_id || row.payload.list_unsubscribe ||
      /no[-_]?reply|notifications?@|请勿回复|自动发送|无需回复/i.test(row.sender_email + ' ' + messageText(row).slice(0,500))
    const reply = row.thread_id || /^(re|回复|答复)[：:]/i.test(row.title)
    const action = /请.{0,26}(回复|确认|提供|反馈|告知|提交|查收并|完成|补充)|能否|是否|可否|[?？]|please (reply|confirm|respond)|let me know/i.test(messageText(row).slice(0,2500))
    const index = row.payload.answered || answered.includes(row.source_id) ? 2 :
      notification ? 3 : reply ? 1 : action ? 0 : 3
    groups[index].rows.push(row)
  }
  return groups.filter(group => group.rows.length)
}

export function searchRows(rows, query) {
  const words = query.trim().toLowerCase().split(/\s+/)
  return rows.filter(row => {
    const haystack = [row.title,row.sender,row.sender_email,messageText(row),
      ...(row.payload.attachments || []).map(file => file.filename)].join(' ').toLowerCase()
    return words.every(word => haystack.includes(word))
  })
}

export function summarize(row) {
  const parts = messageText(row).split(/[。！？\n]+/).map(s=>s.trim()).filter(Boolean)
  const focus = parts.filter(s=>/确认|改为|提前|延期|截止|请|回复|反馈|提交|deadline|reply|before/i.test(s))
  const text = focus.length ? focus.slice(0,2).join('，') : parts.find(s=>s.length>6) || parts[0] || title(row)
  return text.length > 160 ? text.slice(0,159) + '…' : text
}

export function makeDraft(row) {
  return {
    id:crypto.randomUUID(), updated:Date.now(), replyId:row?.source_id || '',
    to: row?.sender_email || '', subject: row ? (/^(re|回复)[：:]/i.test(row.title) ? '' : 'Re: ') + row.title : '',
    body:'', attachments:[], instruction:'', locked:false,
  }
}

export function savedDraft(draft) {
  const { id, updated, replyId, to, subject, body, attachments, instruction, locked } = draft
  return { id, updated, replyId, to, subject, body, attachments, instruction, locked }
}

export function editDraft(draft, patch) {
  return { ...draft, ...patch, updated:Date.now(), generation:(draft.generation || 0)+1,
    suggestion:null, selection:null, undo:null, clarification:'', pending:null }
}

export function suggestionFor(draft, selection, text, headers = {}) {
  const range = selection && selection.start >= 0 && selection.start < selection.end &&
    selection.end <= draft.body.length ? selection : null
  return { draftId:draft.id, generation:draft.generation, original:draft.body, selection:range, text,
    ...(!range && !draft.body.trim() ? { headers } : {}) }
}

export function adopt(draft, suggestion) {
  if (!suggestion || draft.id !== suggestion.draftId || suggestion.generation !== draft.generation ||
      draft.body !== suggestion.original || draft.locked) throw Error('草稿已变化，请重新生成建议。')
  const { selection, text, headers } = suggestion
  const body = selection ? draft.body.slice(0,selection.start) + text + draft.body.slice(selection.end) : text
  if (body.length > 100000) throw Error('改写后正文过长，请缩短后再试。')
  return { ...editDraft(draft,{
    body, to:draft.to || headers?.to || '', subject:draft.subject || headers?.subject || '',
  }), undo:{ body:draft.body, subject:draft.subject, to:draft.to } }
}

export function undo(draft) {
  return draft.undo && !draft.locked ? editDraft(draft,draft.undo) : draft
}

export function contacts(rows) {
  return [...new Map(rows.filter(row=>row.sender_email && /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(row.sender_email))
    .map(row=>[row.sender_email,row.sender]))]
}

export function recipient(instruction, rows) {
  const explicit = instruction.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)
  if (explicit) return { address:explicit.length === 1 ? explicit[0] : '', ambiguous:explicit.length>1 }
  const known = new Set(rows.filter(row => row.sender && row.sender_email && instruction.includes(row.sender))
    .map(row => row.sender_email))
  return { address:known.size === 1 ? [...known][0] : '', ambiguous:known.size>1 }
}

export function agendaWindow(text, now=new Date()) {
  const stamp = new Date(now)
  const weekday = text.match(/(下)?(?:周|星期)([一二三四五六日天])/)
  const explicit = text.match(/(?:(\d{4})[-年])?(\d{1,2})[-月](\d{1,2})(?:日|号)?/)
  if (explicit) {
    const [,year,month,day] = explicit
    stamp.setFullYear(Number(year || now.getFullYear()),Number(month)-1,Number(day))
    if (stamp.getMonth()+1 !== Number(month) || stamp.getDate() !== Number(day)) return null
  } else if (weekday) {
    const target = '一二三四五六日天'.indexOf(weekday[2])
    const distance = Math.min(6,target) - (stamp.getDay()+6)%7
    stamp.setDate(stamp.getDate() + distance + (weekday[1] || distance<0 ? 7 : 0))
  } else if (/明天|明日|后天/.test(text)) stamp.setDate(stamp.getDate() + (text.includes('后天') ? 2 : 1))
  else if (!/今天|今日/.test(text)) return null
  return [stamp.getFullYear(),stamp.getMonth()+1,stamp.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
}

export function calendarContext(day, events) {
  const slots = []
  const clock = date => date.toTimeString().slice(0,5)
  const start = new Date(day + 'T09:00:00')
  for (let i=0;i<18;i++) {
    const from = new Date(start.getTime()+i*1800000), to = new Date(from.getTime()+1800000)
    if (!events.some(row => {
      const a = row.start || row.start_at, b = row.end || row.end_at
      const instant = value => new Date(value?.length===10 ? value+'T00:00' : value)
      return instant(a)<to && instant(b)>from
    })) slots.push(clock(from)+'–'+clock(to))
  }
  return { day, slots }
}

export function review(account, draft, original, availability) {
  const issues=[]
  const issue=(field,text,blocking=false)=>issues.push({field,text,blocking})
  const recipients = addressList(draft.to)
  if (!account.smtp_host) issue('account','此邮箱未配置 SMTP，可先保留草稿。',true)
  if (!recipients.length || recipients.length>100 || recipients.some(s=>!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(s)))
    issue('to','请填写有效的收件地址。',true)
  if (original && !recipients.includes(original.sender_email)) issue('to','收件人和原邮件的发件人不同，请核对地址。')
  if (!draft.subject.trim() || /[\r\n\0]/.test(draft.subject)) issue('subject','请填写单行主题。',true)
  if (!draft.body.trim()) issue('body','请填写邮件正文。',true)
  const greeting = draft.body.match(/^([^\n，,！!：: ]{1,12})(?:您好|你好)/)?.[1]
  if (original?.sender && greeting && ![greeting,original.sender].some(x=>x.includes('@')) &&
      !original.sender.includes(greeting) && !greeting.includes(original.sender) && greeting[0]!==original.sender[0])
    issue('body','称呼与原发件人不一致，请核对「'+greeting+'」。')
  if (!draft.attachments.length && /见附件|阅附件|附上|附件.{0,10}(报告|请|为|是)|随信附上|已附|attached/i.test(draft.body))
    issue('attachments','正文提到了附件，但还没有添加文件。')
  if (/验证码|密码|私钥|身份证|银行卡|课程表|上课|病历|access[_ -]?token|password|sk-[\w-]{12,}/i.test(draft.body))
    issue('body','正文可能包含隐私或凭据，请删去不必要的内容。')
  const questions = messageText(original).split(/(?<=[。！？?\n])/).filter(s=>/[？?]|请.{0,20}(确认|回复|提供|提交)/.test(s))
  if (questions.length && !/确认|可以|无法|抱歉|同意|提交|方便|改为|收到|安排|不行|见附件|附上|yes|no/i.test(draft.body))
    issue('body','请核对是否回应了「'+questions[0].trim().slice(0,75)+'」。')
  if (availability && agendaWindow(draft.body) === availability.day) {
    const time=draft.body.match(/(?:^|\D)([01]?\d|2[0-3])[:：]([03]0)(?!\d)/)
    if (time && !availability.slots.some(s=>s.startsWith(time[1].padStart(2,'0')+':'+time[2])))
      issue('body','所写时间不在可用时段内，请核对日程。')
  }
  return issues
}
