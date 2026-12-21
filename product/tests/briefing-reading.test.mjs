import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readingColumns, readingLinks, readingEvents, eventDeadline, alertPresentation } from '../../packages/dsh-alcor-secretary/src/briefing-reading.js'

test('reading order preserves approximate times and places a change beside the affected event', () => {
  const model = readingColumns('评审提前一小时。\n\n## 明日预告\n\n明早 交付修订版\n\n## 今日重点\n\n**11:30 前**　核对两张图表\n\n## 重要变化\n\n14:30 **评审**　*原定 15:30，地点不变。*\n\n> **AI 建议**：提前试播。\n\n## 今日安排\n\n09:05 讨论\n\n## 值得留意\n\n版本说明')
  assert.equal(model.lead,'评审提前一小时。')
  assert.deepEqual(model.focus,[{ time:'11:30 前', text:'核对两张图表', change:'' }])
  assert.deepEqual(model.schedule.map(row=>row.time),['09:05','14:30','明早'])
  assert.equal(model.schedule[1].change,'原定 15:30，地点不变。')
  assert.deepEqual(model.advice,['提前试播。'])
  assert.equal(model.other,'版本说明')
})

test('non-editorial Markdown, fenced examples and link references remain a single document', () => {
  for (const text of ['无结构日报','## 自定义\n\n- 一\n- 二', '~~~\n## 今日重点\n~~~', '## 今日重点\n[原文][x]\n\n[x]: https://example.com']) {
    assert.equal(readingColumns(text),null)
  }
  const focus = readingColumns('## 今日重点\n\n建议提前十分钟到场\n\n## AI 建议\n\n可以步行')
  assert.equal(focus.focus[0].time,'')
  assert.deepEqual(focus.advice,['可以步行'])
  assert.equal(focus.schedule.length,0)
})

test('only visible originals and backed calendar records supply quick actions', () => {
  const items=[{id:'0',url:'javascript:bad()'},{id:'1',url:'https://example.com/review',title:'评审'},
    {id:'2',url:'https://example.com/review',title:'第二条'},
    {id:'3',source:'calendar_agenda',title:'评审',payload:{alcor_calendar_event_id:'event',start_at:'2026-12-12T14:30:00+08:00'}},
    {id:'4',source:'plugin:x',payload:{start_at:'2026-12-15T08:00:00+08:00',alcor_calendar_event_id:'untrusted'}}]
  const result = readingLinks(items,{},'Asia/Shanghai')
  assert.deepEqual(result.originals,[{title:'评审',url:'https://example.com/review'}])
  assert.deepEqual(result.days,['2026-12-12'])
  assert.deepEqual(readingLinks([],{},'Asia/Shanghai'),{originals:[],days:[]})
})

const alert = (text, fields={}) => ({
  source:'email', account_id:'primary', sender:'Account team', title:'Security alert',
  snippet:'me@example.test '+text, ...fields,
})
const stored = rows => '## 今日重点\n\n'+rows.map(row=>
  '**'+row.title+'**　'+(row.payload?._briefing_report || row.snippet)).join('\n\n')

test('stored mixed edition preserves nested Markdown and numbers events independently of source count', () => {
  const report = '# lab\n\n- 截止时间（北京时间）：2026-12-29 23:59\n\n## 要求原文\n\n## 期末考试说明\n\n1. 设计模型\n2. 指出问题\n\n## 附件\n\n[说明](https://example.test)'
  const course = {source:'elearning',title:'软件设计 · lab',snippet:'上传模型',payload:{_briefing_report:report}}
  const items = [alert('新增通行密钥'),{source:'email',title:'评教通知',snippet:'检查评教'},alert('验证步骤'),alert('新登录'),course]
  const body = stored(items)
  const input = Object.freeze(items.slice().reverse())
  const {focus} = readingEvents(body,input)
  assert.deepEqual(focus.map(parts=>parts.length),[3,1,1])
  assert.deepEqual(focus[0].map(part=>part.item),[items[0],items[2],items[3]])
  assert.equal(focus[2][0].text,report)
  assert.equal(eventDeadline(focus[2][0]),'2026-12-29 23:59 截止（北京时间）')
  const shown = alertPresentation(focus[0])
  assert.equal(shown.account,'me@example.test')
  assert.deepEqual(shown.parts.map(part=>part.text),['新增通行密钥','验证步骤','新登录'])
  assert.equal(stored(items),body)
})

test('alerts never cross senders, accounts, target addresses or source types', () => {
  const rows = [alert('a'), alert('b',{sender:'Other'}), alert('c',{account_id:'second'}),
    alert('d',{snippet:'another@example.test d'}),alert('e',{source:'plugin:other'})]
  assert.equal(readingEvents(stored(rows),rows).focus.length,5)
  const duplicate = [alert('same'),alert('same',{account_id:'second'})]
  assert.equal(readingEvents(stored(duplicate),duplicate).focus[0][0].item,null)
  const regular = rows.map(row=>({...row,title:'更新'}))
  assert.equal(readingEvents(stored(regular),regular).focus.length,5)
})

test('older headings, schedules, suggestions and complete custom documents remain readable', () => {
  const item = {title:'课程',snippet:'说明\n\n### 作业\n\n- 一\n- 二'}
  assert.equal(readingEvents('## 需要关注\n\n### 课程\n'+item.snippet,[item]).focus[0][0].item,item)
  const report = readingEvents('摘要\n\n## 今日重点\n\n**考试前**　完成评教\n\n## 今日安排\n\n14:30 评审\n\n> **AI 建议**：试播\n\n## 其他动态\n版本更新',[])
  assert.equal(report.focus[0][0].time,'考试前')
  assert.equal(report.schedule[0][0].time,'14:30')
  assert.deepEqual(report.advice,['试播'])
  assert.equal(report.other[0][0].text,'版本更新')
  assert.equal(readingEvents('## 自定义\n\n'+stored([item]),[item]),null)
  assert.equal(readingEvents('~~~\n'+stored([item])+'\n~~~',[item]),null)
})

test('rewritten entries bind exact sources before sorting, including merged items and repeated wording',()=>{
  const text='**14:00**　已调整地点'
  const body='## 近期安排\n\n'+text+'\n\n> **AI 建议**：早点出发。\n\n**09:00**　先核对\n\n'+text
  const rows=[0,0,2].map((position,i)=>({id:i,payload:{_briefing_entry:{heading:'近期安排',position,text}}}))
  const edition=readingEvents(body,rows)
  assert.deepEqual(edition.schedule.map(([p])=>p.time),['09:00','14:00','14:00'])
  assert.deepEqual(edition.schedule[1][0].items,rows.slice(0,2))
  assert.deepEqual(edition.schedule[2][0].items,[rows[2]])
  assert.equal(readingEvents(body.replace('已调整','重新选'),rows).schedule[1][0].item,undefined)
})
