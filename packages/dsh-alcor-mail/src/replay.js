// Only shape data crosses the boundary. Never serialize the message, its identifiers,
// timestamps, address, subject, body, attachment names or provider metadata.
import { z } from 'zod'

const count = max => z.number().int().min(0).max(max)
const shape = z.object({
  format: z.literal('alcor.mail.shape.v1'),
  title: count(512), lines: z.array(count(1024)).max(100),
  attachments: count(25), hasSender: z.boolean(),
}).strict()

export function exportMailShape(message) {
  return JSON.stringify(shape.parse({
    format: 'alcor.mail.shape.v1',
    title: Math.min(512, message.title.length),
    lines: (message.payload.body || message.snippet).split(/\r?\n/,100).map(line => Math.min(1024,line.length)),
    attachments: Math.min(25,message.payload.attachments?.length ?? 0),
    hasSender: Boolean(message.sender),
  }))
}

export function replayMailShape(data) {
  let row
  try {
    if (typeof data !== 'string' || data.length > 2048) throw Error()
    row = shape.parse(JSON.parse(data))
  } catch { throw Error('不是有效的邮件诊断快照。') }
  const body = row.lines.map(n => '文'.repeat(n)).join('\n')
  return {
    source_id:'dev-mail-replay', sender:row.hasSender?'模拟发件人':'',
    sender_email:'preview@example.invalid', occurred_at:new Date().toISOString(),
    title:'题'.repeat(row.title), snippet:body.slice(0,120),
    payload:{body,attachments:Array.from({length:row.attachments},(_,i)=>({
      attachment_id:'preview-'+i,filename:'模拟附件 '+(i+1),
    }))},
  }
}
