import { laboratoryRequest } from './laboratory-contract.js'
import { channelStatus, controlChannel, supportsSharing } from './channel-laboratory.js'
import { assertDevProfile, development, devPolicy, savePolicy } from '../../dsh-alcor-organizer/src/dev-policy.js'
import samples from './dev-samples.json' with { type: 'json' }

export async function laboratory(ctx, request) {
  const call = ctx.invocation
  function owner() {
    if (call?.peer?.principal?.kind !== 'owner' || call.signal?.aborted!==false || call.peer.signal?.aborted!==false)
      throw Error('请从本机设置管理开发环境。')
  }
  owner()
  const parsed = laboratoryRequest.safeParse(request)
  if (!parsed.success) throw Error('开发环境请求无效，请核对设置。')
  const input = parsed.data
  const organizer = ctx.get('alcorOrganizer')
  const source = organizer?.sourceLab && !organizer.standaloneApple ? {laboratory: input => organizer.sourceLab(input)} : undefined
  if (input.action === 'trace') {
    const rows = await source?.laboratory({action:'trace'}) ?? []
    return rows.map(row=>({...row,worker:'source'}))
  }
  if (input.action === 'export') {
    const snapshot = await source.laboratory({action:'export',token:input.token})
    return JSON.stringify(snapshot,null,2)
  }
  if (!development) throw Error('仅限开发环境。')
  const profile = ctx.get('profileContext')?.dir
  assertDevProfile(profile)
  const config = devPolicy()
  const state = () => {
    owner()
    const config=devPolicy()
    const service=ctx.get('dshMessageChannels')
    return {config,mailReplay:config.email==='mock' && !!ctx.get('alcorMailConnection')?.preview,apple:!!source?.laboratory,email:!!ctx.get('alcorMailConnection')?.devRefresh,
      school:!!ctx.get('alcorElearning')?.devRefresh,channels:supportsSharing(service),
      channelSharing:{qq:channelStatus(service,'qq',config),wechat:channelStatus(service,'wechat',config)}}
  }
  if (input.action==='channelStatus') return channelStatus(ctx.get('dshMessageChannels'),input.channel,config)
  if (input.action==='channelConnect' || input.action==='channelStop') {
    await controlChannel({ctx,call,owner,profile,input,config})
    return state()
  }
  if (input.action === 'mailReplay') {
    const mail = ctx.get('alcorMailConnection')
    if (config.revision !== input.revision || config.email !== 'mock' || !mail?.loadPreview)
      throw Error('请切换到内置邮件的模拟模式并刷新设置。')
    mail.loadPreview(input.data)
    return state()
  }
  if (input.action === 'state') return state()
  if (input.action === 'switch' || input.action === 'configure') {
    let patch
    if (input.action === 'switch') patch = {[input.key]:input.enabled}
    else {
      const {service,mode} = input
      patch = {[service]:mode}
      if (['reminders','calendar'].includes(service)) {
        let binding
        if (mode === 'scope') {
          if (config[service] !== 'read' || !input.confirm) throw Error('请先在只读模式确认测试来源。')
          binding = await source.laboratory({action:'bind',kind:service})
        }
        patch[service+'Id'] = binding?.id ?? ''
        patch[service+'Source'] = binding?.source ?? ''
      } else if (service !== 'school') {
        patch[service+'Id'] = mode === 'mock' ? '' : input.account ?? ''
      }
    }
    owner()
    savePolicy(profile,input.revision,patch)
    const changes = []
    for (const [key,name] of [['email','alcorMailConnection'],['school','alcorElearning']]) {
      if (key in patch || ('sending' in patch && key === 'email')) changes.push(ctx.get(name)?.devRefresh?.(key))
    }
    const channels=ctx.get('dshMessageChannels')
    if ('sending' in patch && supportsSharing(channels)) changes.push(channels.devRefresh('sending'))
    if (patch.schedules === false) changes.push(ctx.get('alcorOrganizer')?.pauseDevSchedules())
    await Promise.all(changes)
    return state()
  }
  if (input.action === 'schoolExercise') {
    const school = ctx.get('alcorElearning')
    if (!school?.devExercise) throw Error('需要启用配套的 eLearning 插件。')
    return school.devExercise()
  }
  if (!source?.laboratory) throw Error('Alcor 内置 Apple 服务暂不可用。')
  if (input.action === 'inspect') {
    if (config[input.kind] !== 'mock') throw Error('此入口仅检查模拟数据。')
    return source.laboratory({action:'inspect',kind:input.kind})
  }
  if (input.action === 'replay') {
    try {
      return await source.laboratory({action:'replay',snapshot:JSON.parse(input.data)})
    } catch { throw Error('无法回放，请检查快照格式和 Apple 模拟模式。') }
  }
  return source.laboratory({action:input.action,...(input.action === 'seed' ? {samples} : {})})
}
