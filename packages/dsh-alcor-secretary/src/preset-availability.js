// The Host admits bundles by engines.dsh. A mounted Remote alone is not proof
// that the preset exists: DSH can list a failed composition with a broken flag.
const checks = new WeakMap()

const namespace = 'agent-preset-registry'
const usable = (rows,id) => rows?.some(row => row.id === id && row.broken == null)

async function roster(ctx) {
  try {
    const result = await ctx.remote.agentPresets.list()
    if (result?.ok && Array.isArray(result.value?.presets)) return result.value.presets
  } catch { /* A disconnected Host is not evidence that a preset was removed. */ }
}

// Only replace our own stale selection, never an unknown/default custom Agent.
// Fence the update with the settings revision captured before the roster read.
async function repairDefault(ctx, settings, rows) {
  if (settings?.status !== 'ready' || !settings.writable || settings.revision === undefined ||
      settings.value?.selectedDefault !== 'alcor' || !usable(rows,'standard') ||
      rows.some(row=>row.isDefault && row.id!=='alcor')) return
  try {
    await ctx.remote.settings.update(namespace,{ selectedDefault:'standard' },settings.revision)
  } catch { /* A later focus/reconnect will recheck. Never retry a stale write. */ }
}

export async function requireSecretary(ctx) {
  const check = checks.get(ctx)
  if (!(await (check ? check() : roster(ctx).then(rows=>usable(rows,'alcor'))))) {
    throw Error('Alcor 暂不可用，请在插件管理中检查版本和加载状态。')
  }
  return 'alcor'
}

// Own all Alcor UI (including styles, menus and shortcuts) in one disposable
// child. Never reroute a private request to the native default.
export async function watchSecretary(ctx, mount, leave) {
  let stopped = false, child, pending
  async function reconcile() {
    const settings = ctx.configForms?.get(namespace)?.getSnapshot?.()
    const rows = await roster(ctx)
    if (stopped) return false
    if (!usable(rows,'alcor')) {
      const previous = child
      child = undefined
      await previous?.dispose()
      if (!stopped) {
        leave(ctx)
        await repairDefault(ctx,settings,rows)
      }
      return false
    }
    if (!child) {
      const instance = ctx.plugin(async scope => {
        checks.set(scope, check)
        scope.effect(() => () => { checks.set(scope, async () => false) })
        await mount(scope)
      })
      child = instance
      try { await instance.await() }
      catch {
        child = undefined
        await instance.dispose()
        if (!stopped) leave(ctx)
        return false
      }
    }
    return !stopped
  }
  function check() {
    if (stopped) return Promise.resolve(false)
    return pending ??= reconcile().finally(()=>{pending=undefined})
  }
  const refresh = () => { void check().catch(() => {}) }
  ctx.effect(()=>{
    window.addEventListener('focus',refresh)
    const reset = ctx.on('connection/reset',refresh)
    const changed = ctx.remote.$on('settings/document-updated',ns=>{
      if(ns===namespace)refresh()
    })
    return ()=>{
      stopped=true
      if (child) leave(ctx)
      window.removeEventListener('focus',refresh)
      reset();changed()
    }
  })
  await check()
}
