import { z } from 'zod'
import { sharingRequests } from './service-contract.js'

const channel = z.enum(['qq','wechat'])
const revision = z.string().max(40)
const kind = z.enum(['calendar','reminders'])
const targetField=z.string().min(1).max(512).regex(/^[^\0\r\n]+$/)
const target=z.strictObject({id:targetField,source:targetField,title:targetField,account:z.string().max(512)})
const update = z.object({action:z.literal('configure'),revision,
  service:kind,
  mode:z.enum(['mock','read','scope']), target:target.optional(), confirm:z.boolean().optional()}).strict()
export const laboratoryRequest = z.discriminatedUnion('action', [
  update, ...sharingRequests,
  z.strictObject({action:z.literal('targets'),kind}),
  z.object({action:z.literal('mailReplay'),revision,data:z.string().min(1).max(2048).nullable()}).strict(),
  z.object({action:z.literal('channelStatus'),channel}).strict(),
  z.object({action:z.literal('channelStop'),channel}).strict(),
  z.object({action:z.literal('channelConnect'),channel,mode:z.enum(['read','write']),
    code:z.string().regex(/^[A-Za-z0-9_-]{43}$/),revision,confirm:z.literal(true)}).strict(),
  z.object({action:z.literal('switch'),revision, key:z.enum(['auto','schedules','notifications','sending']), enabled:z.boolean()}).strict(),
  z.object({action:z.literal('export'),token:z.string().regex(/^[a-f0-9]{32}$/),worker:z.literal('source')}).strict(),
  z.object({action:z.literal('replay'),data:z.string().max(65536)}).strict(),
  z.object({action:z.literal('inspect'),kind}).strict(),
  z.object({action:z.enum(['state','trace','seed','reset','summary','complete','schoolExercise'])}).strict(),
])
