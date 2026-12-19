// DSH omits the wide update button on a collapsed sidebar. Its public carrier
// can still present the official update window without starting an installation.
export function railUpdate(state) {
  if (!state) return null
  const phase = state.configurationError ? 'error' : state.phase
  const labels = new Map([
    ['available','新版本'], ['checking','正在检查更新'], ['verifying','正在验证更新'],
    ['installing','正在安装更新'], ['ready','更新已就绪'], ['error','检查更新'],
    ['downloading','正在下载 ' + (Number.isFinite(state.percent) ? state.percent : 0) + '%'],
  ])
  const label = labels.get(phase)
  return label ? { label, disabled:['checking','verifying','installing'].includes(phase) } : null
}

export function watchUpdates(bridge, publish) {
  if (!bridge?.subscribe || !bridge.status) return
  let live = true, received = false
  const stop = bridge.subscribe(state => {
    received = true
    if (live) publish(state)
  })
  void bridge.status().then(state => {
    if (live && !received) publish(state)
  }).catch(() => {
    if (live && !received) publish({phase:'error'})
  })
  return () => { live = false; stop() }
}
