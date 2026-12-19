import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readingColumns, readingLinks } from '../../packages/dsh-alcor-secretary/src/briefing-reading.js'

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
