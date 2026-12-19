// Only the Host can construct a trusted context. Remote payloads carry no actor,
// active flags, policy grants or worker command names.
export function requireOwner(ctx) {
  const call=ctx.invocation
  if (call?.peer?.principal?.kind!=='owner' || call.signal.aborted || call.peer.signal.aborted)
    throw Error('仅本人可在本机管理私人知识库。')
}

export function resolveWorkspace(ctx, {workspaceId,sessionId}) {
  const candidates=ctx.workspaceRegistry.list().filter(row=>sessionId ? row.sessionIds.includes(sessionId) : row.id===workspaceId)
  if (candidates.length!==1 || workspaceId && workspaceId!==candidates[0].id ||
      sessionId && (ctx.get('dshMessageChannels')?.resolve?.(sessionId)||/^onebot-(group|private)-/.test(sessionId)))
    throw Error('工作区或会话已变化，无法访问私人知识库。')
  return candidates[0].id
}

export function checkInternal(ctx, scope) {
  if(ctx.invocation || scope?.actor !== 'agent' || !scope.workspaceId || !scope.sessionId)
    throw Error('仅 Alcor 主机可执行此操作。')
  resolveWorkspace(ctx,scope)
}
