import { qqRoute } from './spaces.js'

// Keep only the scope and edit permissions of an explicit knowledge tool call.
// Session history, memory and prompt assembly belong to the host.
function documentRequest(messages) {
  const text = messages.filter(message => message.source?.kind === 'user' && message.source.principal === undefined)
    .flatMap(message => message.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
  const separate = /另存|单独保存|独立保存|新建|创建新|另建|另做|save as|new copy|separate copy/i.test(text) &&
    !/(?:不要|别|禁止|无需|不)(?:另存|新建|单独保存|另建)/.test(text)
  const update = !separate && /补充|更新|修改|完善|修订|编辑|update|revise|edit/i.test(text)
  const save = /保存|存入|写入|归档|收藏|记到|记入|添加到|save|archive/i.test(text)
  const denied = /(?:不要|别|禁止|无需|不用|不必|不许)(?:再|自动)?(?:保存|写入|归档|修改|更新|编辑|导入|删除)|仅回答|do not (?:save|edit|update|import|delete)/i.test(text)
  return { separate, update, save, denied, importFile: /导入|收藏|保存到知识库|\bimport\b/i.test(text),
    deleteFolder: /删除|移除|清理|\b(?:delete|remove)\b/i.test(text) }
}

function enforceEdit(action, args, state) {
  const request = state.request
  if (request.denied || action === 'import' && !request.importFile || action === 'delete_empty_folder' && !request.deleteFolder)
    throw Error('请明确指定要修改的知识库资料。')
  if (action === 'save' && request.update) throw Error('本轮要求更新已有资料，不可新建。')
  if (action === 'save' && !request.save && !request.separate) throw Error('本轮未要求保存资料。')
  if (action !== 'edit') return
  if (request.separate || !request.update) throw Error('本轮未要求改写原件。')
  if (state.replacements.has(args.id)) throw Error('本轮已提交该文档的完整修订，不能再次覆盖。')
  if (!Number.isSafeInteger(args.revision) || state.readVersions.get(args.id) !== args.revision)
    throw Error('请先读取同一份资料的当前版本，使用其 id 和 revision 更新。')
}

export function createKnowledgeAccess(ctx, privateTurn) {
  const active = new WeakMap()
  function scopeFor(agent) {
    const session = agent?.session, header = session?.header
    if (!header || header.origin || header.parentSession || header.delegationDepth || header.isSeeded ||
      !session.id || qqRoute(session.id) || !privateTurn(agent) ||
      ctx.get('dshMessageChannels')?.resolve?.(session.id) || ctx.get('dshMessageChannels')?.agentAuthorized?.(agent) ||
      ctx.get('agentPresets')?.presetForSession(session) !== 'alcor') return
    const rows = ctx.get('workspaceRegistry')?.list().filter(row => row.sessionIds?.includes(session.id))
    if (rows?.length === 1 && rows[0].id) return { workspaceId: rows[0].id, sessionId: session.id, actor: 'agent' }
  }
  function begin({agent, turn, messages}) {
    const scope = scopeFor(agent)
    if (!scope) return active.delete(agent)
    const prior = active.get(agent)
    if (prior?.turn === turn) {
      if (scope.sessionId !== prior.scope.sessionId || scope.workspaceId !== prior.scope.workspaceId) active.delete(agent)
      return
    }
    active.set(agent, {scope, turn, request:documentRequest(messages), replacements:new Set(), readVersions:new Map()})
  }
  function allowed(agent) {
    const state = active.get(agent), scope = scopeFor(agent)
    return !!scope && state?.scope.sessionId === scope.sessionId && state.scope.workspaceId === scope.workspaceId
  }
  async function knowledge(action, args, {agent,signal}, requestId) {
    const state = active.get(agent)
    const verify = () => {
      signal?.throwIfAborted()
      if (!allowed(agent) || active.get(agent) !== state || ctx.tools?.get && !ctx.tools.get('alcor_knowledge',agent))
        throw Error('私人知识库仅限本人当前工作区的 Alcor 主对话。')
    }
    verify()
    const {scope,turn} = state
    if (['save','edit','import','delete_empty_folder'].includes(action)) enforceEdit(action, args, state)
    if (action === 'edit') state.replacements.add(args.id)
    let result
    try { result = await ctx.alcorOrganizer.privateKnowledge(action, args, scope, requestId) }
    catch (error) {
      if (action === 'edit') state.replacements.delete(args.id)
      throw error
    }
    verify()
    if (action === 'read' && result?.id && !result.historical) state.readVersions.set(result.id,result.revision)
    if (['read','search','import'].includes(action)) {
      const items = action === 'search' ? result.items || [] : [result]
      const sources = items.filter(item => item?.id && item.revision).map(({id,revision,page,start,stop,title}) =>
        ({id,revision,page:page || 1,start,stop,title}))
      if (sources.length) ctx.alcorOrganizer.rememberContext?.(scope,{sources},turn)
    }
    if (['save','edit'].includes(action) && result?.id) {
      const { id,title,revision } = result
      ctx.alcorOrganizer.rememberContext?.(scope,{archive:{id,title,revision}},turn)
    }
    return result
  }
  return { begin, allowed, knowledge }
}
