import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { symbols } from '@deepseek-ai/cordis'
import { billOperationId } from './security-bill-delete.js'
import { denyDeleteApproval } from './delete-approval-feedback.js'

const providerIdentity = provider => provider?.[symbols.original] ?? provider
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const identity = value => typeof value === 'string' && value.length > 0
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const billDeleteTitle = row => `${row.name}；${row.entry_type} ${row.amount_minor} ${row.currency} 最小货币单位；${row.occurred_at}；版本 ${row.revision}`
const plainLabel = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
const label = value => JSON.stringify(plainLabel(value))
const policyOf = (approval, session) => approval.overrideOf(session) ?? approval.config?.policy ?? 'ask'
const freeze = value => {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value) }
  return value
}
export const isLocalDeletion = execution => execution?.name === 'alcor_business'
  && ((execution.arguments?.domain === 'tasks' && ['delete_todo', 'delete_category', 'delete_external_todo'].includes(execution.arguments?.method))
    || (execution.arguments?.domain === 'calendar' && ['delete_event', 'delete_category', 'exclude_occurrence'].includes(execution.arguments?.method))
    || (execution.arguments?.domain === 'bills' && execution.arguments?.method === 'delete_ledger'))

export function deleteTargetKey(domain, method) {
  if (domain === 'tasks' && method === 'delete_category') return 'category_id'
  if (method === 'delete_external_todo') return 'source_key'
  if (domain === 'tasks') return 'todo_id'
  return method === 'exclude_occurrence' ? 'series_id' : 'id'
}

export function validBatchIds(ids) {
  return Array.isArray(ids) && ids.length >= 2 && ids.length <= 25 && new Set(ids).size === ids.length
    && ids.every(id => identity(id) && id.length <= 200)
}

function deletionRequest(execution, turn) {
  const input = execution.arguments, { domain, method, arguments: args = {} } = input
  const task = domain === 'tasks', bill = domain === 'bills', category = method === 'delete_category', external = method === 'delete_external_todo', exclusion = method === 'exclude_occurrence'
  const targetKey = deleteTargetKey(domain, method)
  if (args?.ids !== undefined) {
    if (!['delete_todo', 'delete_event'].includes(method) || !validBatchIds(args.ids)
      || Object.keys(args).length !== 1 || Object.keys(input).some(key => !['domain', 'method', 'arguments', 'requestId'].includes(key))) throw new Error('请选择 2 至 25 个不同的条目。重复日程范围请逐项选择。')
    return { domain, method, arguments: { ids: [...args.ids] }, operation_id: billOperationId(execution, turn) }
  }
  const options = bill ? ['expectedRevision'] : category ? [] : external ? ['confirm', 'preserve_children']
    : task ? ['preserve_children'] : exclusion ? ['occurrence_on'] : ['scope', 'occurrence_on']
  const id = args?.[targetKey]
  if (!record(args) || Object.keys(input).some(key => !['domain', 'method', 'arguments', 'requestId'].includes(key))
      || Object.keys(args).some(key => key !== targetKey && !options.includes(key)) || !identity(id) || id.length > 200
      || (bill && args.expectedRevision !== undefined && (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 1))
      || (task && args.preserve_children !== undefined && typeof args.preserve_children !== 'boolean')
      || (external && args.preserve_children !== undefined && args.preserve_children !== true)
      || (external && args.confirm !== undefined && typeof args.confirm !== 'boolean')
      || (!task && args.scope !== undefined && !['this', 'future'].includes(args.scope))
      || (args.occurrence_on !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(args.occurrence_on))
      || (exclusion && !args.occurrence_on)) throw new Error('无法确认具体删除对象和范围。')
  const values = structuredClone(args)
  delete values.confirm
  return { domain, method, arguments: values, operation_id: billOperationId(execution, turn) }
}

export function frozenDeletion(proposal, request) {
  const result = structuredClone(proposal)
  if (!isDeepStrictEqual(result, JSON.parse(JSON.stringify(result)))) throw new Error('删除计划必须为完整 JSON 数据。')
  if (!record(result) || !['local', 'local-occurrence', 'apple', 'eventkit', 'bill', 'receipt'].includes(result.kind)
      || !isDeepStrictEqual(result.request, request) || !record(result.plan)) throw new Error('无法验证删除计划。')
  const plan = result.plan, args = request.arguments
  const requestedId = request.domain === 'tasks' ? request.method === 'delete_category' ? args.category_id : args.todo_id
    : request.method === 'exclude_occurrence' ? args.series_id : args.id
  if ((requestedId !== undefined && plan.id !== undefined && plan.id !== requestedId)
      || (plan.operation_id !== undefined && plan.operation_id !== request.operation_id)) throw new Error('删除计划与请求对象不一致。')
  if (result.kind === 'receipt') {
    if (plan.replay !== true && plan.replayed !== true) throw new Error('无法验证已有操作回执。')
    return freeze(result)
  }
  if (!digest(plan.snapshot) || !identity(plan.id) || !Array.isArray(plan.targets) || !plan.targets.length || plan.targets.length > 500
      || plan.targets.some(row => !record(row) || !identity(row.id) || typeof row.title !== 'string')
      || !plan.targets.some(row => row.id === plan.id)
      || new Set(plan.targets.map(row => `${row.category === true ? 'category' : 'item'}:${row.id}`)).size !== plan.targets.length) throw new Error('无法确认全部删除对象，请缩小范围后重试。')
  if (result.kind === 'eventkit' && (!/^ek:[a-f0-9]{64}$/.test(plan.id) || plan.id !== requestedId
      || plan.targets.length !== 1 || plan.operation_id !== request.operation_id
      || !['delete_todo','delete_event','exclude_occurrence'].includes(request.method)
      || !['this','future'].includes(plan.scope) || plan.scope !== (args.scope ?? 'this')))
    throw new Error('无法确认 Apple 原件和删除范围。')
  if (result.kind === 'bill') {
    const bill = plan.billSnapshot
    if (request.domain !== 'bills' || request.method !== 'delete_ledger' || !record(bill)
        || bill.id !== plan.id || !Number.isSafeInteger(bill.revision) || bill.revision < 1
        || (args.expectedRevision !== undefined && args.expectedRevision !== bill.revision)
        || typeof bill.name !== 'string' || typeof bill.entry_type !== 'string' || typeof bill.currency !== 'string' || typeof bill.occurred_at !== 'string'
        || !Number.isSafeInteger(bill.amount_minor) || plan.targets.length !== 1 || plan.targets[0].title !== billDeleteTitle(bill)
        || plan.snapshot !== createHash('sha256').update(JSON.stringify(bill)).digest('hex')) throw new Error('无法验证账单删除快照。')
  }
  if (result.kind === 'local-occurrence' && (!['this', 'future'].includes(plan.scope) || !identity(plan.occurrence_on))) throw new Error('无法验证重复日程范围。')
  if (result.kind === 'apple') {
    const native = result.applePlan?.native, apple = plan.apple, host = result.applePlan
    if (!record(host) || host.version !== 1 || host.domain !== request.domain
        || host.kind !== (request.domain === 'tasks' ? 'reminders' : 'calendar') || host.operation_id !== request.operation_id
        || !digest(host.plan_fingerprint) || !isDeepStrictEqual(host.local_plan, plan)) throw new Error('无法验证 Apple 删除计划。')
    if (host.mode === 'local-import-unlink') {
      const link = host.link_snapshot
      if (request.method !== 'delete_category' || native !== undefined || !record(link)
          || link.direction !== 'import' || ![true, 1].includes(link.enabled) || link.alcor_id !== plan.id
          || !identity(link.apple_id) || !identity(host.source_id) || typeof link.apple_name !== 'string') throw new Error('无法验证停止导入的具体分类与来源。')
    } else if (host.mode !== undefined || !record(apple) || !record(native) || native.version !== 1
        || !identity(native.source_id) || !identity(native.group_id) || !identity(native.series_apple_id)
        || !digest(native.native_fingerprint) || !record(native.native_snapshot)
        || native.entity !== apple.entity || native.source_id !== apple.binding?.source_id
        || native.series_apple_id !== apple.binding?.apple_id
        || native.group_id !== (apple.entity === 'category' ? apple.binding?.apple_id : apple.binding?.group_id) || native.scope !== apple.scope
        || (native.occurrence_on ?? null) !== (apple.occurrence_on ?? null)
        || !['item', 'category', 'this', 'future'].includes(native.scope)) throw new Error('无法验证 Apple 删除目标及版本。')
  }
  return freeze(result)
}

export async function freezePreparedDeletion(prepare, request, authorize) {
  const ids = request.arguments.ids
  if (!ids) return frozenDeletion(await prepare(request, authorize), request)
  const plans = [], targets = [], seen = new Set()
  for (const id of ids) {
    if (!authorize()) throw new Error('删除预览已失效。')
    const item = { ...request, arguments: { [deleteTargetKey(request.domain, request.method)]: id },
      operation_id: createHash('sha256').update(JSON.stringify([request.operation_id, id])).digest('hex') }
    const result = frozenDeletion(await prepare(item, authorize), item)
    if (['receipt', 'local-occurrence'].includes(result.kind)) throw new Error('部分项目需单独核对结果或重复范围，未发起删除。')
    for (const target of result.plan.targets) {
      if (seen.has(target.id)) throw new Error('所选条目包含重叠的子事务，请移除重复选择。')
      seen.add(target.id)
      targets.push(target)
    }
    plans.push(result)
  }
  if (targets.length > 500) throw new Error('影响条目过多，请缩小范围。')
  return freeze({ kind: 'batch', request, plans, plan: { targets } })
}

export async function commitPreparedDeletion(commit, prepared, authorize) {
  if (prepared.kind !== 'batch') return commit(prepared, authorize)
  const items = []
  let stopped = false
  for (const plan of prepared.plans) {
    const id = plan.plan.id, title = plan.plan.targets.find(row => row.id === id).title
    if (stopped || !authorize()) { items.push({ id, title, status: 'not_started' }); continue }
    try {
      const result = await commit(plan, authorize)
      const status = result?.status === 'needs_review' ? 'needs_review' : result?.pending ? 'pending' : 'deleted'
      items.push({ id, title, status })
      stopped = status === 'needs_review'
    } catch {
      // A missing reply is not proof that the operation did not run.
      items.push({ id, title, status: 'needs_review' })
      stopped = true
    }
  }
  return { status: 'batch', items }
}

function sourceDeleteNotice({request,plan}) {
  if (plan.local_subtask) return '只删除 Alcor 子事务，Apple 提醒事项不变。'
  if (request.domain === 'tasks') return '将直接删除 Apple 提醒事项原件，重复提醒将停止。'
  return plan.scope === 'future' ? '将直接删除 Apple 日历本次及之后的日程。' : '将直接删除 Apple 日历本次日程。'
}

export function deletionDetail(result, technical = true) {
  if (!technical) {
    const plans = result.kind === 'batch' ? result.plans : [result]
    const { targets } = result.plan
    const rows = targets.map(row => `${targets.length > 1 ? '• ' : ''}${row.category ? '分类：' : ''}${plainLabel(row.title)}${row.recurring ? '（重复系列）' : ''}`)
    const notes = new Set()
    if (plans.some(entry => entry.kind === 'bill')) notes.add('账单删除后无法撤销，收支统计会重新计算。')
    else if (plans.every(entry => entry.kind === 'local-occurrence' && entry.plan.reversible === true)) notes.add('保留重复日程，可通过修改截止日期恢复。')
    else notes.add(targets.length > 1 ? `将删除 ${targets.length} 项，可能无法恢复。` : '删除后可能无法恢复。')
    if (result.kind === 'batch') notes.add('如果有结果待核对，将停止余下项目。')
    for (const entry of plans) {
      if (entry.kind === 'local-occurrence') notes.add(`${entry.plan.occurrence_on}：${entry.plan.scope === 'future' ? '影响本次及之后的日程。' : '仅跳过本次。'}`)
      if (entry.kind === 'eventkit') notes.add(sourceDeleteNotice(entry))
      if (entry.kind !== 'apple') continue
      if (entry.applePlan.mode === 'local-import-unlink') { notes.add('将停止导入并删除 Alcor 本地分类，Apple 中的内容不变。'); continue }
      const { scope, occurrence_on } = entry.applePlan.native
      notes.add('Apple 中的对应内容也会删除。未发送的操作可能在重连后继续，可在 Apple 同步中取消。')
      if (occurrence_on) notes.add(`${occurrence_on}：${scope === 'future' ? '删除本次及之后的日程。' : '仅删除本次。'}`)
      if (scope === 'category') notes.add('删除分类及其内容，包括重复系列和例外。')
    }
    return `${rows.join('\n')}\n\n${[...notes].join('\n')}`
  }
  if (result.kind === 'batch') return `共选中 ${result.plans.length} 项。若有结果无法确认，将停止余下项目。\n\n` + result.plans.map(plan => deletionDetail(plan)).join('\n\n')
  const { plan } = result
  const unlink = result.kind === 'apple' && result.applePlan.mode === 'local-import-unlink'
  let detail = result.kind === 'bill' ? '永久删除以下账单，无法撤销；收支统计将同步更新：\n'
    : unlink ? `停止导入并删除以下 Alcor 本地分类及所列成员，Apple 不变。以后可通过重新选择该来源恢复导入：\n`
    : result.kind === 'local-occurrence' && plan.reversible === true
    ? `调整以下 ${plan.targets.length} 项本地重复日程的截止日期，保留原系列，可通过修改截止日期恢复：\n`
    : `删除以下 ${plan.targets.length} 项及所列范围。此操作可能无法恢复：\n`
  detail += plan.targets.map((row, index) => `${index + 1}. ${row.category ? '分类：' : ''}${label(row.title)}${row.recurring ? '；重复系列' : ''}${row.apple ? '；Apple 同步' : ''}；ID ${label(row.id)}${row.apple ? `；Apple 来源 ${label(row.apple.source_id ?? '')}；容器 ${label(row.apple.group_id ?? '')}；对象 ${label(row.apple.apple_id ?? '')}` : ''}`).join('\n')
  if (result.kind === 'eventkit') return detail + '\n' + sourceDeleteNotice(result) + (plan.local_subtask ? '\n本地版本 ' : '\nApple 版本 ') + plan.snapshot
  detail += `\n本地版本 ${plan.snapshot}`
  if (result.kind === 'local-occurrence') detail += `\n日期 ${label(plan.occurrence_on)}；范围 ${label(plan.scope)}。${plan.scope === 'future' ? '影响该系列从所选日期起及之后的日程。' : '仅跳过所选实例。'}`
  if (result.kind === 'apple') {
    if (unlink) return detail + `\n分类 ${label(result.applePlan.link_snapshot.apple_name)}；Apple 来源 ${label(result.applePlan.source_id)}；容器 ${label(result.applePlan.link_snapshot.apple_id)}。停止此分类自动导入，不删除 Apple 容器或成员。`
    const n = result.applePlan.native
    detail += `\nApple 来源 ${label(n.source_id)}；容器 ${label(n.group_id)}；系列 ${label(n.series_apple_id)}；实例 ${label(n.instance_apple_id ?? '')}；日期 ${label(n.occurrence_on ?? '')}；范围 ${label(n.scope)}；Apple 版本 ${n.native_fingerprint}。`
    if (n.scope === 'future') detail += '影响此系列从所选实例起及之后的事件，可能涉及已修改例外。'
    if (n.scope === 'category') detail += '删除容器及其内容，可能包含无法穷举的重复事件或例外。'
    detail += '跨系统操作可能部分完成；结果未确认时不会自动重发。确认后，断线或重启会话不取消这次操作；目标、内容、范围和权限未变且确定尚未发送时会继续。可在 Apple 同步中取消此次操作或暂停同步。'
  }
  return detail
}

// The live host execution owns the grant; model arguments and Remote tickets never do.
export function createLocalDeleteGate({ prepare, commit, getApproval, requestPlanApproval, actorStillAuthorized, trustedTurnOf, permissionOf = () => undefined }) {
  const prepared = new WeakMap(), checking = new WeakSet(), active = new WeakMap(), bindings = new WeakMap()
  const release = execution => {
    const binding = bindings.get(execution)
    if (binding) {
      binding.live = false
      const entries = active.get(binding.session)
      if (entries?.get(binding.callId) === execution) entries.delete(binding.callId)
    }
    bindings.delete(execution); prepared.delete(execution)
  }
  const guard = execution => {
    if (checking.has(execution) || (!isLocalDeletion(execution) && !bindings.has(execution))) return
    const state = prepared.get(execution)
    if (!state || !state.authorize()) return '此删除尚未获得有效的具体对象审批。'
  }
  async function preExecute(execution, next) {
    if (!isLocalDeletion(execution)) return next()
    const agent = execution.agent, session = agent?.session, turn = trustedTurnOf(execution)
    const { signal, callId, toolSet, name } = execution, sessionId = session?.id
    if (!session || !identity(sessionId) || !Number.isSafeInteger(turn) || turn < 1 || !identity(callId) || !signal) return { kind: 'deny', reason: '无法确认删除会话。' }
    const permission = permissionOf(execution)
    if (permission === 'read-only') return denyDeleteApproval('DELETE_READ_ONLY')
    let entries = active.get(session)
    if (!entries) { entries = new Map(); active.set(session, entries) }
    if (entries.has(callId)) return { kind: 'deny', reason: '相同删除操作正在处理。' }
    entries.set(callId, execution)
    const binding = { session, callId, live: true }; bindings.set(execution, binding)
    let retained = false, approval, approvedPolicy, input, deadline = Infinity
    const authorize = () => {
      checking.add(execution)
      try {
        return binding.live && execution.agent === agent && agent.session === session && session.id === sessionId
          && execution.name === name && execution.callId === callId && execution.toolSet === toolSet
          && execution.signal === signal && !signal.aborted && trustedTurnOf(execution) === turn
          && (input === undefined || JSON.stringify(execution.arguments) === input) && Date.now() < deadline
          && actorStillAuthorized(execution) === true
          && permissionOf(execution) === permission
          && (!approvedPolicy || (providerIdentity(getApproval()) === providerIdentity(approval) && policyOf(approval, session) === approvedPolicy))
      } catch { return false }
      finally { checking.delete(execution) }
    }
    try {
      input = JSON.stringify(execution.arguments)
      const host = await next()
      if (host.kind === 'deny' || host.kind === 'cancel') return host
      if (!['allow', 'ask'].includes(host.kind) || !authorize()) throw new Error('当前会话无权删除。')
      const request = deletionRequest(execution, turn)
      const result = await freezePreparedDeletion(prepare, request, authorize)
      if (!authorize()) return denyDeleteApproval('DELETE_APPROVAL_EXPIRED')
      // A previous receipt is read-only. It never grants another dispatch, even if pending.
      if (result.kind !== 'receipt') {
        approval = getApproval()
        if (typeof approval?.request !== 'function' || typeof approval.overrideOf !== 'function') return denyDeleteApproval('DELETE_APPROVAL_UNAVAILABLE')
        approvedPolicy = policyOf(approval, session)
        const direct = permission === 'danger-full-access' && approvedPolicy === 'never' && host.kind === 'allow'
        if (!direct && approvedPolicy !== 'ask') return denyDeleteApproval('DELETE_APPROVAL_DISABLED')
        if (!authorize()) return denyDeleteApproval('DELETE_APPROVAL_EXPIRED')
        if (!direct) {
          const detail = [host.kind === 'ask' ? (host.displayReason?.zh ?? host.reason) : undefined, deletionDetail(result)].filter(Boolean).join('\n')
          if (detail.length > 120000) throw new Error('删除预览过大，请缩小范围。')
          const outcome = await requestPlanApproval(approval, { agent, toolName: name, callId, reason: 'Alcor 本次删除审批', signal },
            { version: 1, kind: 'delete', operation_id: request.operation_id, detail, displayDetail: deletionDetail(result, false) })
          if (signal.aborted) return { kind: 'cancel' }
          if (!authorize()) return denyDeleteApproval('DELETE_APPROVAL_EXPIRED')
          if (outcome === 'rejected') return denyDeleteApproval('DELETE_APPROVAL_REJECTED')
          if (outcome === 'cancelled') return denyDeleteApproval('DELETE_APPROVAL_CANCELLED')
          if (outcome !== 'allowed-once') return denyDeleteApproval('DELETE_APPROVAL_UNAVAILABLE')
        }
      }
      deadline = Date.now() + 4 * 60 * 1000
      prepared.set(execution, { result, authorize }); retained = true
      return { kind: 'allow' }
    } catch (error) {
      return signal.aborted ? { kind: 'cancel' } : { kind: 'deny', reason: error instanceof Error ? error.message : '删除未获批准。' }
    } finally { if (!retained) release(execution) }
  }
  async function execute(execution) {
    const state = prepared.get(execution); prepared.delete(execution)
    try {
      if (!state || !state.authorize()) throw new Error('删除未获有效批准。')
      return { result: state.result.kind === 'receipt' ? state.result.plan : await commitPreparedDeletion(commit, state.result, state.authorize) }
    } finally { release(execution) }
  }
  return { preExecute, execute, release, guard }
}
