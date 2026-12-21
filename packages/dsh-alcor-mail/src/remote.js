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
export const routes = z.array(z.object({id:account.shape.id,port}).strict()).max(20)
  .refine(rows=>new Set(rows.map(row=>row.id)).size===rows.length)
const networkState = z.object({revision, routes, accounts:z.array(account.pick({id:true,user:true,folder:true,enabled:true}))}).strict()
const publicAccount = account.omit({ password: true })
export const stateSchema = z.object({ installed: z.boolean(), configured: z.boolean(), connected: z.boolean(), writable: z.boolean(), revision, accounts: z.array(publicAccount) }).strict()
const mailbox = z.object({ account_id: account.shape.id }).strict()
const model = z.object({ provider: line(200), model: line(200) }).strict()
const file = z.object({
  filename: line(240).refine(name => !/[/\\\x00-\x1f\x7f]/.test(name) && !['.', '..'].includes(name)),
  content: z.string().max(8 * 1024 * 1024).base64(),
}).strict()
const files = z.array(file).max(10).refine(items =>
  items.reduce((total, item) => total + item.content.length, 0) <= 8 * 1024 * 1024)
const sourceId = z.string().max(2000)
export const workspaceData = z.object({
  drafts: z.array(z.object({
    id:z.uuid(), to:z.string().max(32000), subject:z.string().max(998), body:z.string().max(100000),
    instruction:z.string().max(2000), attachments:files, replyId:sourceId, updated:revision, locked:z.boolean(),
  }).strict()).max(50),
  seen: z.array(sourceId).max(500), answered: z.array(sourceId).max(500),
}).strict()
const version = z.union([z.uuid(), z.literal('')])
const workspace = z.object({ version, data:workspaceData }).strict()
const ownerMailbox = mailbox.extend({revision})
const message = z.object({
  thread_id:z.string().optional(), list_id:z.string().optional(),
  source_id: z.string(), sender: z.string(), sender_email: z.string(), title: z.string(),
  snippet: z.string(), occurred_at: z.string(),
  payload: z.object({ body: z.string(), recipients:z.string().optional(), unread:z.boolean().optional(),
    answered:z.boolean().optional(), list_unsubscribe:z.boolean().optional(), attachments: z.array(z.object({ attachment_id: z.string(), filename: z.string() })).optional() }),
})
export const schemas = {
  network: [z.object({}).strict(),networkState],
  saveNetwork: [z.object({expectedRevision:revision,routes}).strict(),networkState],
  state: [z.object({}).strict(), stateSchema],
  visible: [z.object({}).strict(), z.boolean()],
  save: [z.object({ expectedRevision: revision, account: account.omit({ id: true }).extend({ id: account.shape.id.optional(), password: z.string().max(4096).regex(/^[^\r\n\0]*$/) }) }).strict(), stateSchema],
  removeAccount: [z.object({ id: account.shape.id, expectedRevision: revision }).strict(), stateSchema],
  check: [z.object({ id: account.shape.id }).strict(), z.object({ status: z.enum(['ready', 'disconnected', 'query_failed']), code: z.enum(Object.keys(checkMessages)).optional(), smtp: z.enum(['ready','auth_failed','query_failed','unconfigured']).optional() }).strict()],
  inbox: [mailbox, z.union([z.object({items:z.array(message).max(50),partial:z.boolean(),sourceAccount:z.string().optional()}),z.object({requiresUpdate:z.literal(true)}).strict()])],
  readWorkspace: [ownerMailbox, workspace],
  saveWorkspace: [ownerMailbox.extend({version,data:workspaceData}), z.object({version}).strict()],
  attachment: [mailbox.extend({ attachment_id: line(200) }), z.object({ path: z.string(), filename: z.string() })],
  send: [mailbox.extend({ revision, to: z.array(z.email().max(320)).min(1).max(100), subject: line(998), body: z.string().min(1).max(100000),
    attachments:files.optional(), in_reply_to: z.string().regex(/^<[^\s<>\x00-\x1f\x7f]{1,900}>$/).optional() }),
    z.object({ status: z.enum(['submitted','unknown']), accepted: z.array(z.string()), refused: z.array(z.string()) })],
  models: [z.object({}).strict(), z.array(model.extend({ label: z.string() }))],
  consult: [model.extend({ account_id:account.shape.id, revision,
    mode:z.enum(['summary','search','draft','revise','review']), instruction:z.string().max(2000), context:z.string().max(64000) }),
    z.object({text:z.string(),subject:z.string().optional(),clarification:z.string().optional(),references:z.array(z.number()).optional()})],
  draft: [model.extend({ instruction: z.string().trim().min(1).max(2000), context: z.string().max(12000) }), z.object({ body: z.string() })],
}
export const remote = createTypertRemoteInfo({ package: '@alcor/mail', methods: Object.fromEntries(Object.entries(schemas).map(([name, [request, result]]) => [`alcorMail/${name}`, {
  service: 'alcorMail', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: `@alcor/mail#${name}Request`, create: () => request } }],
  result: { mode: 'strict', typeSymbol: `@alcor/mail#${name}Result`, create: () => result },
}])) }, z)

// MCP results can be deeply frozen by the host. Keep their oldest-first order intact.
export function inboxFromResult(result, mailbox) {
  return schemas.inbox[1].parse({
    items: result.items.slice().reverse(),
    sourceAccount: result.account_id || mailbox,
    partial: Boolean(result.errors?.length),
  })
}
