const labels = {
  deleted: '已删除',
  pending: '等待 Apple 同步',
  needs_review: '需要核对，请勿重试',
  not_started: '未开始',
}

export function deletionGroups(items) {
  return Object.entries(labels).map(([status, label]) => ({
    status, label, items: items.filter(item => item.status === status),
  })).filter(group => group.items.length)
}

export function retryableDeletionItems(items) {
  return items.filter(item => item.status === 'not_started')
}

export function mergeDeletionReceipt(previous, result, retry) {
  if (!retry) return result.items
  const items = result.items ?? [{
    ...retry[0],
    status: result.status === 'needs_review' ? 'needs_review' : result.pending ? 'pending' : 'deleted',
  }]
  const replacements = new Map(items.map(item => [item.id, item]))
  return previous.map(item => item.status === 'not_started' ? replacements.get(item.id) ?? item : item)
}
