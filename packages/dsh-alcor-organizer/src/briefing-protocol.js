import { z } from 'zod'

// Plugins declare data, never executable UI, invocation names or credential fields.
const id = z.string().min(1).max(200)
const field = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).refine(key => !Object.hasOwn(Object.prototype,key))
const resource = z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/)
const unique = key => rows => new Set(rows.map(row=>row[key])).size===rows.length
const selection = z.record(field,z.array(id).min(1).max(1000)).refine(value=>Object.keys(value).length<=16)
const filters = z.array(z.object({
  key:field, label:id, lazy:z.boolean().optional(),
  options:z.array(z.object({id,label:id})).max(1000).refine(unique('id')).default([]),
})).max(16).refine(unique('key'))
export const directory = z.object({
  label:id.optional(),description:z.string().max(500).optional(), incremental:z.boolean().optional(),
  link_fields:z.array(field).max(16).optional(),
  sources:z.array(z.object({id:resource,account_id:id,label:id,filters:filters.default([]),defaults:selection.optional(),models:z.array(id).max(16).optional()})).max(200)
    .refine(rows => new Set(rows.map(row => JSON.stringify([row.id, row.account_id]))).size === rows.length),
})
export const sourceId = (prefix,id) => prefix==='elearning' && id==='courses' ? 'elearning' : 'plugin:'+prefix+':'+id
export const nativeSource = z.object({
  source:z.string(),accountId:id,label:id.optional(),tool:z.string().regex(/^[A-Za-z0-9_-]{1,64}_briefing_fetch$/),
  method:z.literal('briefing_fetch'),arguments:z.object({source_id:resource,models:z.array(id).max(16).optional(),filters:selection.optional(),incremental:z.boolean().optional()}).strict(),
}).strict().refine(row=>row.source===sourceId(row.tool.slice(0,-'_briefing_fetch'.length),row.arguments.source_id))

const cursorMap = z.record(z.string(), z.json())
export const pluginPage = z.object({
  source_id:resource,account_id:id,
  items:z.array(z.object({
    source_id:z.string().min(1).max(500),thread_id:z.string().optional(), published_at:z.iso.datetime({offset:true}).optional(),
    source_updated_at:z.iso.datetime({offset:true}).optional(),title:z.string(),occurred_at:z.iso.datetime({offset:true}),
    snippet:z.string().optional(),sender:z.string().optional(),url:z.string().optional(),payload:z.record(z.string(),z.json()).optional(),
  })).max(100),
  next_offset:z.number().int().nonnegative().nullable(),truncated:z.boolean().optional(),errors:z.array(z.string()).default([]),
  cursors:cursorMap.optional(),
})

export function validFilters(filters, values = {}) {
  return Object.entries(values).every(([key,ids])=>{
    const filter = filters.find(option=>option.key===key)
    return filter && ids.every(id=>filter.lazy && !filter.options.length || filter.options.some(option=>option.id===id))
  })
}

// sync_state stores text. Keep the provider's JSON and the host's time window separate.
export function providerCursors(stored) {
  const { _briefing_provider_v1: encoded, until, ...legacy } = stored
  return encoded === undefined ? legacy : cursorMap.parse(JSON.parse(encoded))
}

export function providerCheckpoint(incremental, previous, updates) {
  if (!incremental) return {}
  return { _briefing_provider_v1: JSON.stringify({ ...previous, ...updates }) }
}
