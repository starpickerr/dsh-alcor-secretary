import { readFileSync, realpathSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

// The client cannot opt into Dev via a Remote payload or a profile preference.
const home = process.env.DSH_HOME ?? ''
export const development = process.env.ALCOR_DEV !== undefined || /(^|[/\\])DSH-Dev([/\\]|$)/i.test(home)
const file = join(home, 'alcor-dev.json')
const mode = z.enum(['mock','read','scope']).default('mock')
const id = z.string().trim().max(512).regex(/^[^\0\r\n]*$/).default('')
const flag = z.boolean().default(false)
export const policySchema = z.object({
  revision: id, reminders:mode, calendar:mode, remindersTitle:id, calendarTitle:id, remindersId:id, remindersSource:id, calendarId:id, calendarSource:id,
  email:mode, emailId:id, school:z.enum(['mock','read']).default('mock'),
  qq:mode, qqId:id, wechat:mode, wechatId:id,
  auto:flag, schedules:flag, notifications:flag, sending:flag,
}).strict()

export function assertDevProfile(profile) {
  if (!development) return
  if (!isAbsolute(home) || basename(home) === '.dsh' || basename(realpathSync(home)) === '.dsh' || !isAbsolute(profile ?? '') ||
      relative(realpathSync(home),realpathSync(profile)) !== ['profiles',basename(profile)].join(sep)) {
    throw Error('无法核对开发环境目录，已拒绝访问。')
  }
}

const localDefaults = Object.freeze({email:'mock',emailId:'',school:'mock',qq:'mock',qqId:'',wechat:'mock',wechatId:''})

export function devPolicy() {
  if (!development) return null
  try { return policySchema.parse({...JSON.parse(readFileSync(file, 'utf8')), ...localDefaults}) }
  catch { return policySchema.parse({}) }
}

export function savePolicy(profile, revision, change) {
  if (!development) throw Error('仅限开发环境。')
  assertDevProfile(profile)
  if (Object.keys(localDefaults).some(k=>Object.hasOwn(change,k))) throw Error('此服务只能通过正式版授权连接。')
  // A mail/schedule change must not erase a legacy channel account or
  // re-enable it in the runtime view. Never persist a broker lease or a code.
  let saved = {}
  try { saved = JSON.parse(readFileSync(file, 'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw Error('开发配置读取失败，未覆盖现有设置。')
  }
  if (!saved || typeof saved!=='object' || Array.isArray(saved)) throw Error('开发配置无效，未覆盖现有设置。')
  const current = policySchema.parse({...saved,...localDefaults})
  if (revision !== current.revision) throw Error('设置已变更，请刷新后重试。')
  const policy = policySchema.parse({...current, ...change, revision:randomUUID()})
  for (const service of ['calendar','reminders']) {
    const apple = ['calendar','reminders'].includes(service)
    if (policy[service] === 'scope'
        && (!policy[service+'Id'] || apple && !policy[service+'Source'])) throw Error('请先指定测试范围。')
  }
  const staging = file+'.'+randomUUID()
  try {
    writeFileSync(staging,JSON.stringify({...saved,...change,revision:policy.revision}),{flag:'wx',mode:0o600})
    renameSync(staging,file)
  } finally { rmSync(staging,{force:true}) }
  return policy
}
