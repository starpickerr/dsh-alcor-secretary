import { canonicalPackage } from '../../dsh-alcor-organizer/src/package-names.js'
import { briefingGroupEnabled, briefingSourceGroup } from '../../dsh-alcor-organizer/src/source-groups.js'
const canonicalSource = source => ({ stella_tasks: 'alcor_tasks', stella_bills: 'alcor_bills' })[source] || source
export const sourceKey = source => JSON.stringify([canonicalSource(source.source), source.accountId, source.tool || ''])
export const sourceName = source => source.label || ({ email: '邮箱', elearning: 'eLearning', calendar_agenda: 'Alcor 日程', alcor_tasks: 'Alcor 事务', alcor_bills: 'Alcor 账单' })[canonicalSource(source.source)] || source.source
export function briefingScope(source) {
  if (source.source === 'elearning') return source.arguments?.course_ids?.length ? `已选择 ${source.arguments.course_ids.length} 门课程` : '全部可访问课程'
  return ({ email: '当前邮箱文件夹', calendar_agenda: '窗口内新增或更新的日程', alcor_tasks: '未归档事务', alcor_bills: '未归档账单' })[canonicalSource(source.source)] || '由连接插件提供'
}
export function mergeSources(saved, discovered) {
  return [...new Map([...discovered, ...saved].map(source => [sourceKey(source), source])).values()]
}
export function selectCourseScope(source, all, ids) {
  if (!all && !ids.length) throw new Error('至少选择一门课程，或选择全部课程。')
  const args = { ...source.arguments }
  delete args.course_ids
  if (!all) args.course_ids = [...new Set(ids)]
  return { ...source, arguments: args }
}

const sameAccount = (source, row) => canonicalSource(source.source) === canonicalSource(row.source) &&
  source.accountId === (row.account_id || 'default')

// Python stores JSON with sorted keys. Object order and display labels do not define a scope.
function sameJson(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
    Array.isArray(left) !== Array.isArray(right)) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
}

function matchesPluginScope(source, window) {
  if (!window || window.scope == null) return true
  try {
    const scope = JSON.parse(window.scope)
    return ['source', 'accountId', 'tool', 'method', 'arguments'].every(key => sameJson(scope[key], source[key] ?? null))
  } catch {
    return false
  }
}

export function visibleBriefingDetail(detail, sources, historical = false) {
  if (historical) return detail
  const coverage = Object.entries(detail.briefing.source_windows || {})
  // Only the provider knows how to interpret its filters. Never infer membership from item text.
  const active = sources.filter(source => !source.source.startsWith('plugin:') ||
    matchesPluginScope(source, coverage.find(([, row]) => sameAccount(source, row))?.[1]))
  const selected = row => active.some(source => {
    if (!sameAccount(source, row)) return false
    if (source.source !== 'elearning') return true
    const filters=source.arguments?.filters
    const courses=filters?.course_ids ?? source.arguments?.course_ids
    const types=filters?.resource_types
    return (!courses?.length || courses.includes(String(row.payload?.course_id || row.metadata?.course_id || ''))) &&
      (!types?.length || types.includes(row.payload?.resource_type || row.metadata?.resource_type))
  })
  const mail = (detail.mail || []).filter(selected)
  const items = detail.items.filter(selected)
  const windows = Object.fromEntries(coverage.filter(([, row]) => active.some(source => sameAccount(source, row))))
  const changed = mail.length !== (detail.mail || []).length || items.length !== detail.items.length ||
    Object.keys(windows).length !== coverage.length
  const clean = row => {
    if (!row.payload) return row
    const payload = Object.fromEntries(Object.entries(row.payload).filter(([k])=>!k.startsWith('_briefing_')))
    return {...row, payload, ...(row.payload._briefing_members ? {summary:'',reason:'',snippet:'',title:'来源范围已变化'} : {})}
  }
  return { ...detail, scopeChanged: changed, mail:changed?mail.map(clean):mail, items:changed?items.map(clean):items,
    briefing: { ...detail.briefing, source_windows: windows, ...(changed ? { title:'',body: '' } : {}) } }
}

export { canonicalPackage }
export const sourceOwner = source => source.source === 'email' ? '@starpickerr/dsh-email' : source.source === 'elearning' ? '@starpickerr/dsh-fudan-elearning' : '@starpickerr/dsh-alcor-secretary'
export function briefingSourceCards(saved, catalog, retained = []) {
  const selected = new Set(saved.map(sourceKey))
  const available = new Set((catalog.sources || []).map(sourceKey))
  const cards = new Map()
  for (const source of mergeSources([...retained, ...saved], catalog.sources || [])) {
    const key = briefingSourceGroup(source)
    if (!cards.has(key)) cards.set(key, { key, package: sourceOwner(source), title: source.source === 'email' ? 'Email' : source.source === 'elearning' ? 'eLearning' : source.source.startsWith('plugin:') ? key.slice(7) : sourceName(source), count: 0, selected: 0, unavailable: 0 })
    const card = cards.get(key)
    card.count++; if (selected.has(sourceKey(source))) { card.selected++; if (!available.has(sourceKey(source))) card.unavailable++ }
  }
  for (const connection of catalog.connections || []) {
    const name = canonicalPackage(connection.package)
    const key = name === '@starpickerr/dsh-email' ? 'email' : name === '@starpickerr/dsh-fudan-elearning' ? 'elearning' : null
    if (!key) continue
    if (!cards.has(key)) cards.set(key, { key, package: connection.package, title: key === 'email' ? 'Email' : 'eLearning', count: 0, selected: 0, unavailable: 0 })
    cards.get(key).package = connection.package
    cards.get(key).connection = connection.status
  }
  const installed = new Set((catalog.sources || []).map(briefingSourceGroup))
  for(const provider of catalog.providers ?? []) {
    const card = cards.get(briefingSourceGroup(provider))
    if (!card) continue
    card.title=provider.label
    card.providers ??= []
    card.providers.push(provider)
  }
  // Old hosts did not publish an authoritative provider catalog.
  return [...cards.values()].filter(card=>!catalog.providers || installed.has(card.key) || card.connection)
}

export function sourceSwitchRequest(card, enabled, {groups, retained, catalog}) {
  const request = {groups: {...groups, [card.key]: enabled}, expectedGroups: groups}
  const inGroup = row => briefingSourceGroup(row) === card.key
  if (enabled && card.providers && !retained.some(inGroup)) {
    request.sources = [...retained, ...catalog.sources.filter(inGroup)]
    request.expectedSources = retained
  }
  return request
}

export function briefingReadiness({ saved, catalog, retained, groups }) {
  const enabled = briefingSourceCards(saved, catalog, retained).filter(card =>
    briefingGroupEnabled(card.key, retained, groups, !!card.providers))
  return {
    available: enabled.filter(card => card.selected).map(card => card.title),
    missing: enabled.filter(card => !card.selected || card.unavailable).map(card => card.title),
  }
}
