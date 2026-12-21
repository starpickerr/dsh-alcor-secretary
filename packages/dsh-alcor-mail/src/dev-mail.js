import { development } from '../../dsh-alcor-organizer/src/dev-policy.js'

export const dev = development
// Real calls run in the daily owner, never via Dev credentials or legacy settings.
export function mailPolicy() { return dev ? {email:'mock'} : null }
export const sample = {id:'dev-local',user:'dev@example.invalid',host:'imap.example.invalid',port:993,folder:'INBOX',enabled:true}
export const secondSample = {...sample,id:'dev-study',user:'study@example.invalid'}
export function accountsForService(accounts,policy) { return policy ? [] : accounts }
export function mailDenied() {
  if(dev) return '开发版仅通过正式版授权访问真实邮箱。'
}
