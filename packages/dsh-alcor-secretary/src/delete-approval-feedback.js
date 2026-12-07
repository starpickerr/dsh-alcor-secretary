// Host-authored messages are safe both in tool results and in searchable logs.
export const deleteApprovalReasons = new Map([
  ['DELETE_READ_ONLY', '当前对话为「仅可查看」，不能删除。'],
  ['DELETE_APPROVAL_DISABLED', '当前对话没有用于本次删除的可用授权。可选择「工作区内修改」，或输入 /permission workspace-write，再核对对象并确认。'],
  ['DELETE_APPROVAL_UNAVAILABLE', '当前没有可用的审批服务或应答渠道。请在 DSH 桌面打开本对话后重试。'],
  ['DELETE_APPROVAL_REJECTED', '用户已拒绝本次删除。'],
  ['DELETE_APPROVAL_CANCELLED', '本次删除确认已取消。'],
  ['DELETE_APPROVAL_EXPIRED', '本次删除确认已失效。请重新核对目标后再发起删除。'],
])

export function denyDeleteApproval(code) {
  return { kind: 'deny', reason: deleteApprovalReasons.get(code), info: { code } }
}
