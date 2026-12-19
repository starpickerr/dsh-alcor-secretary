import { development, devPolicy } from '../../dsh-alcor-organizer/src/dev-policy.js'

export const dev = development
export function mailPolicy() {
  const policy = devPolicy()
  if (!policy) return null
  return policy.email === 'scope' && !policy.emailId ? {email:'mock'} : policy
}
export const sample = {id:'dev-local',user:'dev@example.invalid',host:'imap.example.invalid',port:993,folder:'INBOX',enabled:true}
export const secondSample = {...sample,id:'dev-study',user:'study@example.invalid'}
export function accountsForService(accounts, policy) {
  if (!policy) return accounts
  if (policy.email === 'mock') return []
  if (policy.email === 'scope') {
    const matched = accounts.filter(account => account.user === policy.emailId)
    if (matched.length !== 1) return []
    accounts = matched
  }
  return policy.email === 'scope' && policy.sending === true ? accounts : accounts.map(row => ({...row,smtp_host:''}))
}
export function mailDenied(execution, accounts) {
  const policy = mailPolicy()
  if (!policy) return
  const name = execution.name.slice('mcp__email__'.length)
  const id = execution.arguments?.account_id ?? execution.arguments?.payload?.id
  const visible = accountsForService(accounts,policy)
  if (policy.email === 'mock' || !visible.length || id && !visible.some(row => row.id === id && row.enabled)) return 'Dev 已阻止真实邮箱访问。'
  if (['get_cursors','fetch_messages','list_folders','list_accounts','list_sources','test_connection','download_attachment'].includes(name)) return
  if (name === 'send_email' && policy.email === 'scope' && policy.sending === true && visible[0].id === id && visible[0].enabled) return
  return 'Dev 只允许测试邮箱在开启外部发送后发信。'
}
