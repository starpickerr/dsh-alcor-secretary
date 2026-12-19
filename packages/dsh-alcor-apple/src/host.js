import { permits, selectedScope } from '../../dsh-alcor-plugin-information/src/assignments.js'

const standalone = new Set(['@starpickerr/dsh-apple-sync','@alcor/apple-sync','@stella/apple-sync'])

export function appleOwnership(bundles, platform = process.platform, running = false) {
  if (!Array.isArray(bundles)) throw Error('无法核对当前 Profile 的 Apple 来源。')
  if (platform !== 'darwin') return 'local'
  return running || bundles.some(id => standalone.has(id)) ? 'standalone' : 'builtin'
}

// Retain the previous worker and mappings while a standalone bundle is active.
// A direct EventKit worker must never dispatch into the legacy export queue.
export function appleSyncForAlcor(ctx, worker) {
  if (worker?.appleNative) return undefined
  return permits(selectedScope(ctx, '@alcor/apple-sync'), 'alcor') ? ctx.get('alcorAppleSync') : undefined
}
