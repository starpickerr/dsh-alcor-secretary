import { nativeSource } from './briefing-protocol.js'
import { z } from 'zod'
import { peerControl } from './peer-schema.js'
import { automationRequest } from './automation.js'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import { recordSchema, writeRequest, archiveRequest, date, text } from './records.js'

const id = z.object({ id: z.string().min(1).max(200) }).strict()
export const jobSchema = z.object({ id: z.string().min(1).max(200), title: text, prompt: z.string().min(1).max(16000), parentSessionId: z.string(), childId: z.string().optional(), createdAt: z.iso.datetime(), status: z.enum(['starting', 'running', 'completed', 'cancelled', 'failed', 'interrupted']), output: z.string().max(100000), diagnostic: z.string().max(4096), collaboration: z.json().optional() }).strict()
export const nativeScheduleSchema = z.object({ id: z.string(), title: z.string(), prompt: z.string(), status: z.string(), scheduledAt: z.string(), updatedAt: z.string().nullable(), targetSessionId: z.string().nullable(), deliveredAt: z.string().nullable() }).strict()
const briefingSources = z.array(z.union([
  z.object({ source: z.enum(['calendar_agenda', 'alcor_tasks', 'alcor_bills']), accountId: z.literal('local'), label: z.string().max(200).optional() }).strict(),
  z.object({ source: z.enum(['email', 'elearning']), accountId: z.string().min(1).max(200), label: z.string().max(200).optional(), tool: z.string().regex(/^mcp__[A-Za-z0-9_-]+__(fetch_messages|fetch_source|fetch)$/), method: z.enum(['fetch_messages', 'fetch_source', 'fetch']), arguments: z.record(z.string(), z.json()).default({}) }).strict().refine(value => value.tool.endsWith('__' + value.method)),
  nativeSource,
])).max(20)

const briefingRequest = z.object({ focus:z.string().trim().max(2000).optional(), trigger:z.enum(['manual','scheduled']).optional(), date, notes: z.string().max(12000), requestId: z.uuid(), parentSessionId: z.string().min(1).max(200).optional(), workspaceId: z.string().min(1).max(200).optional(), sources: briefingSources.optional() }).strict()
export const briefingRunSchema = z.object({ requestId: z.uuid(), date, phase: z.enum(['starting', 'collecting', 'model', 'completed', 'cancelled', 'failed', 'interrupted']), message: z.string(), sessionId: z.string().optional(), model: z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() }).strict().optional(), createdAt: z.string(), updatedAt: z.string(), briefingId: z.string().optional(), completedSources: z.number().int().nonnegative(), completedBatches: z.number().int().nonnegative() }).strict()

const withinYear = range => {
  const days = (Date.parse(range.end) - Date.parse(range.start)) / 86400000
  return days > 0 && days <= 370
}
const calendarRange = z.object({ start: z.iso.datetime({offset:true}), end: z.iso.datetime({offset:true}) }).strict().refine(withinYear)

const channelReminder = z.object({ at: z.iso.datetime({offset: true}), grant: z.uuid() }).strict().nullable()
const reminderPreferences = z.object({ wechat: channelReminder.optional(), qq: channelReminder.optional() }).strict()

export const schemas = {
  appleSource: [z.union([
    z.object({action:z.enum(['state','catalog','authorize','dismiss','privacy','tasks']),domain:z.enum(['tasks','calendar'])}).strict(),
    z.object({action:z.literal('default'),domain:z.enum(['tasks','calendar']),group:z.union([z.literal('local'),z.string().regex(/^ek:[a-f0-9]{64}$/)])}).strict(),
    z.object({action:z.literal('select'),domain:z.enum(['tasks','calendar']),group:z.string().regex(/^ek:[a-f0-9]{64}$/),
      access:z.enum(['read','write','off'])}).strict(),
    calendarRange.safeExtend({action:z.literal('range'),domain:z.literal('calendar')}),
    z.object({action:z.literal('range'),domain:z.literal('tasks'),start:z.iso.date(),end:z.iso.date()}).strict().refine(withinYear),
  ]), z.json()],
  storage: [z.union([
    z.object({action:z.enum(['status','backup','clear','cancel','folder'])}).strict(),
    z.object({action:z.enum(['restore','export','reveal']),id:z.string().regex(/^(manual|upgrade|before)-[0-9]{8}-[0-9]{12}-[a-f0-9]{64}\.zip$/)}).strict(),
    z.object({action:z.literal('limit'),mib:z.union([z.literal(0),z.literal(16),z.literal(64),z.literal(256)])}).strict(),
  ]),z.json()],
  contextStatus: [z.object({sessionId:z.string().min(1).max(512),turn:z.number().int().nonnegative().optional()}).strict(),z.json()],
  peerSync: [peerControl, z.json()],
  peerSources: [z.object({domain: z.enum(['tasks','calendar'])}).strict(), z.array(z.json())],
  readCalendarRange: [calendarRange, z.array(z.json())],
  syncCalendarRange: [calendarRange, z.json().nullable()],
  briefingSources,
  sourceGroups: z.record(z.string().regex(/^(email|elearning|calendar_agenda|alcor_tasks|alcor_bills|plugin:[A-Za-z0-9_-]{1,64})$/), z.boolean()).refine(value => Object.keys(value).length <= 200),
  business: [z.object({ domain: z.enum(['tasks', 'calendar', 'bills', 'briefing', 'apple', 'automation', 'knowledge']), method: z.string().min(1).max(80), arguments: z.record(z.string(), z.json()).default({}), requestId: z.string().min(1).max(200).optional(), reminderPreferences: reminderPreferences.optional(),
    workspaceId:z.string().min(1).max(512).optional(), sessionId:z.string().min(1).max(512).optional(),
  }).strict().refine(r=>r.domain==='knowledge'||(!r.workspaceId&&!r.sessionId)), z.json()],
  preparePageDelete: [z.object({ domain: z.enum(['tasks', 'calendar', 'bills']), kind: z.enum(['item', 'category']), id: z.string().min(1).max(200).optional(), ids: z.array(z.string().min(1).max(200)).min(2).max(25).optional(), expectedRevision: z.number().int().positive().optional(), scope: z.enum(['this', 'future']).optional(), occurrenceOn: z.string().optional(), excludeOccurrence: z.boolean().optional() }).strict(), z.json()],
  commitPageDelete: [z.object({ ticket: z.string().uuid() }).strict(), z.json()],
  cancelPageDelete: [z.object({ ticket: z.string().uuid() }).strict(), z.boolean()],
  automation: [automationRequest, z.json()],
  read: [z.object({skipBills:z.boolean().optional()}).strict(), z.object({ records: z.array(recordSchema), jobs: z.array(jobSchema), schedules: z.array(nativeScheduleSchema) }).strict()],
  write: [writeRequest, recordSchema],
  archive: [archiveRequest, recordSchema],
  briefing: [z.object({ date, notes: z.string().max(12000), requestId: z.uuid() }).strict(), recordSchema],
  generateBriefing: [briefingRequest, recordSchema],
  startBriefing: [briefingRequest, briefingRunSchema],
  resumeBriefing: [z.object({ requestId: z.uuid() }).strict(), briefingRunSchema],
  briefingConversation: [z.object({ workspaceId: z.string().min(1).max(200).optional() }).strict(), z.object({ sessionId: z.string().min(1).max(200) }).strict()],
  briefingRuns: [z.object({ limit: z.number().int().min(1).max(50).default(20), before: z.uuid().optional() }).strict(), z.object({ runs: z.array(briefingRunSchema.extend({ revision: z.number().int().positive().optional(), trigger: z.enum(['manual', 'scheduled']), conversationSessionId: z.string().optional() })), nextCursor: z.uuid().nullable() }).strict()],





  createSchedule: [z.object({ title: text.max(120), prompt: z.string().trim().min(1).max(12000), timing: z.discriminatedUnion('kind', [z.object({ kind: z.literal('at'), at: z.string().datetime() }).strict(), z.object({ kind: z.literal('daily'), time: z.string().regex(/^\d{2}:\d{2}$/), timeZone: z.string().min(1).max(100) }).strict()]) }).strict(), nativeScheduleSchema],
  editSchedule: [z.object({ id: z.string().min(1), action: z.enum(['pause', 'resume', 'run', 'delete']), expectedUpdatedAt: z.string().nullable() }).strict(), z.boolean()],
}
export const remote = createTypertRemoteInfo({ package: '@alcor/organizer', methods: Object.fromEntries(Object.entries(schemas).filter(([, value]) => Array.isArray(value)).map(([name, [request, result]]) => [`alcorOrganizer/${name}`, {
  service: 'alcorOrganizer', invocation: { kind: 'direct' },
  parameters: [{ name: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: `@alcor/organizer#${name}Request`, create: () => request } }],
  result: { mode: 'strict', typeSymbol: `@alcor/organizer#${name}Result`, create: () => result },
}])) }, z)
