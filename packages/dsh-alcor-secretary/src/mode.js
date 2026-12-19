import { requireSecretary } from './preset-availability.js'
import { spaceHook, spaceOf, sessionSpace, channelRoute } from './spaces.js'
import {modeHook} from '../../dsh-alcor-plugin-information/src/assignments.js'
const KEY = 'alcor.product-mode.v1'
const modes = ['alcor', 'dsh']
const oldPanels = { stella: 'alcor-tasks', 'stella-history': 'alcor-tasks', 'stella-attention': 'alcor-tasks', 'stella-agents': 'alcor-tasks', 'stella-sources': 'alcor-briefing', 'stella-tasks': 'alcor-tasks', 'stella-calendar': 'alcor-calendar', 'stella-briefing': 'alcor-briefing', 'stella-bills': 'alcor-bills', 'stella-schedules': 'alcor-schedules', 'alcor-logs': 'alcor-tasks' }
export const legacyPanelIds = Object.keys(oldPanels)
const retiredPanels = new Set(['alcor-qq-history', 'alcor-persona', 'alcor-channels'])
export const canonicalPanel = panel => retiredPanels.has(panel) ? 'alcor-tasks' : Object.hasOwn(oldPanels, panel) ? oldPanels[panel] : panel
export const sharedPanel = panel => canonicalPanel(panel)
const ownPanels = new Set([...Object.values(oldPanels), 'alcor-knowledge', 'alcor-mail', 'alcor-mail-settings'])
export function leaveSecretary(ctx) {
  const panel = ctx.layout.panelInfo?.getSnapshot().activePanelId
  if (ownPanels.has(canonicalPanel(panel))) ctx.layout.selectPanel(null)
}

export async function startSecretarySession(ctx, prompt) {
  await requireSecretary(ctx)
  return ctx.uiWorkspace.startSession(undefined, {
    agentPreset: 'alcor',
    ...(prompt ? { prompt, whenDraftExists: 'append' } : {}),
  })
}

// Reveal only the live desktop selection. Never search the history or move
// between workspaces; the Host owns blank reuse and the new-session fallback.
export function openSecretaryHome(ctx) {
  const {sessionId:id,subagentAddress}=ctx.uiWorkspace.selection.getSnapshot()
  if (!id || subagentAddress || channelRoute(id)) return startSecretarySession(ctx)
  const current=ctx.uiSession.adapter.current.getSnapshot().props?.sessionId
  const catalog=ctx.sessions.list.getSnapshot()
  const row=catalog.byId[id]
  const registry=ctx.workspaces.list.getSnapshot()
  const preset=row?.projectionValues?.agentPreset ?? row?.agentPreset
  if (current!==id || catalog.phase!=='ready' || row?.id!==id || !catalog.ids.includes(id)
      || row.blank || row.origin==='subagent' || row.parentId || !['alcor','stella'].includes(preset)
      || registry.archivedSessionIds.includes(id)
      || registry.items.filter(w=>w.sessionIds.includes(id)).length!==1) {
    return startSecretarySession(ctx)
  }
  ctx.layout.selectPanel(null)
}

// The shared window follows the selected page or conversation for scoped plugin settings.
export function observeSharedMode(ctx) {
  let mode = 'dsh'
  const controller = { getSnapshot: () => mode }
  const changed = () => globalThis.dispatchEvent?.(new Event('alcor-mode-changed'))
  const update = () => {
    const panel = canonicalPanel(ctx.layout.panelInfo.getSnapshot().activePanelId)
    const session = ctx.uiWorkspace.selection.getSnapshot().sessionId
    const next = ownPanels.has(panel) || panel === 'dsh-message-channel' ? 'alcor'
      : panel === null || panel === 'conversation' ? sessionSpace(ctx.sessions.list.getSnapshot().byId?.[session], 'dsh')
      : panel === 'plugins' ? mode : 'dsh'
    if (next !== mode) { mode = next; changed() }
  }
  globalThis[modeHook] = controller
  const stops = [ctx.layout.panelInfo, ctx.uiWorkspace.selection, ctx.sessions.list].map(store => store.subscribe(update))
  update()
  changed()
  return () => {
    for (const stop of stops) stop()
    if (globalThis[modeHook] === controller) { delete globalThis[modeHook]; changed() }
  }
}

function loadModeState(storage) {
  const fallback = { mode: 'dsh', locations: {} }
  try {
    let current = storage.getItem(KEY)
    let source = current ?? storage.getItem('stella.product-mode.v1')
    if (source === null) return { state: fallback, writable: true, expected: current }
    function parse(raw) {
      const value = JSON.parse(raw)
      if (!value || !['stella', ...modes].includes(value.mode) || (value.locations != null && (typeof value.locations !== 'object' || Array.isArray(value.locations)))) throw new Error('Invalid mode state')
      const locations = { ...value.locations }
      for (const key of ['stella', ...modes]) {
        const location = locations[key]
        if (location !== undefined && (!location || typeof location !== 'object' || Array.isArray(location) || !(location.panel === null || typeof location.panel === 'string') || (location.sessionId !== undefined && typeof location.sessionId !== 'string'))) throw new Error('Invalid mode location')
      }
      if (locations.alcor === undefined && locations.stella !== undefined) {
        locations.alcor = locations.stella
        delete locations.stella
      }
      for (const key of modes) if (locations[key]) locations[key] = { ...locations[key], panel: canonicalPanel(locations[key].panel) }
      return { ...value, mode: value.mode === 'stella' ? 'alcor' : value.mode, locations }
    }
    let state = parse(source)
    if (current === null) {
      // A newer destination wins if it appeared while reading the old key.
      const newer = storage.getItem(KEY)
      if (newer !== null) { current = newer; state = parse(newer) }
      else {
        const normalized = JSON.stringify(state)
        try { storage.setItem(KEY, normalized); current = normalized } catch { /* Keep the legacy source and continue in memory. */ }
      }
    }
    return { state, writable: true, expected: current }
  } catch { return { state: fallback, writable: false, expected: undefined } }
}

export function readModeState(storage) { return loadModeState(storage).state }

export function createModeController(ctx, storage, {application=globalThis.__ALCOR_APPLICATION__, shared=false} = {}) {
  const loaded = loadModeState(storage), state = loaded.state
  const dshHome = shared ? null : 'dsh'
  if(application==='alcor')state.mode='alcor'
  const listeners = new Set()
  let expected = loaded.expected
  let navigating = false
  let waitingForCatalog = false
  let waitingForPanel = false
  const protectedLocations = new Set()
  let notice = loaded.writable ? '' : '已保存的模式状态无法读取，原数据已保留。'
  const panelRegistered = panel => !ctx.slots?.entries || ctx.slots.entries('main').some(entry => entry.options.key === panel)
  function persist() {
    if (!loaded.writable) return
    try {
      // Avoid overwriting another window's already-observed update. This is not an atomic compare-and-swap.
      if (storage.getItem(KEY) !== expected) { notice = '另一窗口已更新模式位置，本窗口的更改未保存。'; return }
      const next = JSON.stringify(state)
      storage.setItem(KEY, next)
      expected = next
    } catch { notice = '当前模式无法保存到此设备。' }
  }
  function saveLocation(fromEvent = false) {
    if (navigating || waitingForCatalog || waitingForPanel) return
    if (protectedLocations.has(state.mode)) {
      if (!fromEvent) return
      protectedLocations.delete(state.mode)
    }
    let { sessionId } = ctx.uiWorkspace.selection.getSnapshot()
    const active = ctx.layout.panelInfo.getSnapshot().activePanelId
    const panel = shared ? sharedPanel(active) : canonicalPanel(active)
    const product = globalThis[spaceHook]?.state.getSnapshot()
    if (panel === 'alcor-qq-history') sessionId = product?.selection
    if (!shared && product?.metadata && sessionId && spaceOf(sessionId, ctx.sessions.list.getSnapshot(), product.metadata) !== state.mode) sessionId = undefined
    if (active !== panel && panelRegistered(panel)) {
      navigating = true
      try { ctx.layout.selectPanel(panel) } catch { /* Retain the canonical target for the next restore. */ }
      finally { navigating = false }
    }
    state.locations[state.mode] = { ...state.locations[state.mode], panel, sessionId }
    persist()
  }
  function restore() {
    waitingForCatalog = false
    waitingForPanel = false
    navigating = true
    try {
      const saved = state.locations[state.mode]
      const product=globalThis[spaceHook]?.state.getSnapshot()
      const panel = channelRoute(saved?.sessionId, product?.metadata) ? 'alcor-tasks' : saved ? (shared ? saved.panel === 'dsh' ? null : sharedPanel(saved.panel) : saved.panel) : state.mode === 'alcor' ? 'alcor-tasks' : dshHome
      if (saved?.sessionId) {
        const catalog = ctx.sessions.list.getSnapshot()
        if (catalog.phase === 'pending') { waitingForCatalog = true; return }
        if (!catalog.byId[saved.sessionId]) throw new Error('Session no longer available')
        const metadata = globalThis[spaceHook]?.state.getSnapshot().metadata
        if (!shared && metadata && spaceOf(saved.sessionId, catalog, metadata) !== state.mode) throw new Error('Session belongs to another space')
      }
      if (ownPanels.has(panel) && !panelRegistered(panel)) { waitingForPanel = true; return }
      if (saved?.sessionId) ctx.uiWorkspace.openSession(saved.sessionId)
      ctx.layout.selectPanel(channelRoute(saved?.sessionId, product?.metadata) ? 'alcor-tasks' : panel)
      protectedLocations.delete(state.mode)
      persist()
    } catch {
      protectedLocations.add(state.mode)
      notice = '上次页面已不可用，已返回模式首页。'
      const fallback = state.mode === 'alcor' ? 'alcor-tasks' : dshHome
      if (ownPanels.has(fallback) && !panelRegistered(fallback)) { waitingForPanel = true; return }
      ctx.layout.selectPanel(fallback)
    } finally { navigating = false }
  }
  const stopPreset = ctx.on('ui-workspace/default-preset', async () => {
    if (state.mode === 'alcor') return requireSecretary(ctx)
    if (globalThis[spaceHook]) return globalThis[spaceHook].nativePreset()
    const result = await ctx.remote.agentPresets.list()
    const preset = result.ok && result.value.presets.find(item => item.isDefault && item.broken == null)
    if (!preset) throw new Error('无法读取 DSH 默认 Agent，请稍后重试。')
    return preset.id
  })
  const stopPanel = ctx.layout.panelInfo.subscribe(() => saveLocation(true))
  const stopSelection = ctx.uiWorkspace.selection.subscribe(() => saveLocation(true))
  const notify = () => { for (const listener of listeners) listener() }
  const stopCatalog = ctx.sessions.list.subscribe(() => {
    if (waitingForCatalog && ctx.sessions.list.getSnapshot().phase === 'ready') { restore(); notify() }
  })
  const stopRegistry = ctx.slots?.subscribe?.('main', () => {
    if (waitingForPanel) { restore(); notify() }
  }) ?? (() => {})
  if (application==='alcor' || state.locations[state.mode]) restore()
  else saveLocation()
  const controller = {
    getSnapshot: () => state.mode,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    get notice() { return notice },
    switchMode(mode) {
      if (!modes.includes(mode)) throw new Error('Unknown product mode')
      if(application==='alcor' && mode!=='alcor')throw new Error('请在独立的 DSH 工作台窗口中使用工作台。')
      if (mode === state.mode) return
      saveLocation()
      state.mode = mode
      globalThis.dispatchEvent?.(new Event('alcor-mode-changed'))
      notice = loaded.writable ? '' : '已保存的模式状态无法读取，原数据已保留。'
      restore()
      saveLocation()
      if (!waitingForCatalog && !waitingForPanel) persist()
      notify()
    },
    dispose() {
      stopPreset(); stopPanel(); stopSelection(); stopCatalog(); stopRegistry(); listeners.clear()
      if (shared && globalThis[modeHook] === controller) { delete globalThis[modeHook]; globalThis.dispatchEvent?.(new Event('alcor-mode-changed')) }
    },
  }
  if (shared) { globalThis[modeHook] = controller; globalThis.dispatchEvent?.(new Event('alcor-mode-changed')) }
  return controller
}
