import { checkMessages } from './check-status.js'
import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const line = size => z.string().trim().min(1).max(size).regex(/^[^\r\n\0]+$/)
const mailHost = line(253).regex(/^[A-Za-z0-9.:_-]+$/)
const port = z.number().int().min(1).max(65535)
export const account = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), host: mailHost, user: line(320), password: z.string().min(1).max(4096).regex(/^[^\r\n\0]+$/), port, smtp_host: z.union([mailHost, z.literal('')]).optional(),
  smtp_port: port.optional(), smtp_security: z.enum(['tls', 'starttls']).optional(), folder: line(512), enabled: z.boolean() }).strict()
export const credential = z.object({ accounts: z.array(account).min(1).max(20) }).strict().refine(value => new Set(value.accounts.map(row => row.id)).size === value.accounts.length)
const revision = z.number().int().nonnegative()
const publicAccount = account.omit({ password: true })
export const stateSchema = z.object({ installed: z.boolean(), configured: z.boolean(), connected: z.boolean(), writable: z.boolean(), revision, accounts: z.array(publicAccount) }).strict()
const mailbox = z.object({ account_id: account.shape.id }).strict()
const model = z.object({ provider: line(200), model: line(200) }).strict()
const message = z.object({
  source_id: z.string(), sender: z.string(), sender_email: z.string(), title: z.string(),
  snippet: z.string(), occurred_at: z.string(),
  payload: z.object({ body: z.string(), attachments: z.array(z.object({ attachment_id: z.string(), filename: z.string() })).optional() }),
})
export const schemas = {
  state: [z.object({}).strict(), stateSchema],
  visible: [z.object({}).strict(), z.boolean()],
  save: [z.object({ expectedRevision: revision, account: account.omit({ id: true }).extend({ id: account.shape.id.optional(), password: z.string().max(4096).regex(/^[^\r\n\0]*$/) }) }).strict(), stateSchema],
  removeAccount: [z.object({ id: account.shape.id, expectedRevision: revision }).strict(), stateSchema],
  check: [z.object({ id: account.shape.id }).strict(), z.object({ status: z.enum(['ready', 'disconnected', 'query_failed']), code: z.enum(Object.keys(checkMessages)).optional() }).strict()],
  inbox: [mailbox, z.union([z.object({items:z.array(message).max(50),partial:z.boolean()}),z.object({requiresUpdate:z.literal(true)}).strict()])],
  attachment: [mailbox.extend({ attachment_id: line(200) }), z.object({ path: z.string(), filename: z.string() })],
  send: [mailbox.extend({ revision, to: z.array(z.email().max(320)).min(1).max(100), subject: line(998), body: z.string().min(1).max(100000) }),
    z.object({ status: z.enum(['submitted','unknown']), accepted: z.array(z.string()), refused: z.array(z.string()) })],
  models: [z.object({}).strict(), z.array(model.extend({ label: z.string() }))],
  draft: [model.extend({ instruction: z.string().trim().min(1).max(2000), context: z.string().max(12000) }), z.object({ body: z.string() })],
}
export const remote = createTypertRemoteInfo({ package: '@alcor/mail', methods: Object.fromEntries(Object.entries(schemas).map(([name, [request, result]]) => [`alcorMail/${name}`, {
  service: 'alcorMail', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: `@alcor/mail#${name}Request`, create: () => request } }],
  result: { mode: 'strict', typeSymbol: `@alcor/mail#${name}Result`, create: () => result },
}])) }, z)
