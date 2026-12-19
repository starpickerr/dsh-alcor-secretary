// The rail needs one bit, not mailbox addresses or credentials.
export function createMailVisibility() {
  let visible = false
  let generation = 0
  const listeners = new Set()
  return {
    getSnapshot: () => visible,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async refresh(read) {
      const current = ++generation
      let next = false, verified = false
      try {
        const result = await read()
        verified = result.ok && typeof result.value === 'boolean'
        next = verified && result.value
      } catch { /* settings stay available when the connection is unavailable */ }
      if (current !== generation) return
      if (visible !== next) {
        visible = next
        for (const listener of listeners) listener()
      }
      // A transport failure can hide the rail temporarily. Only verified
      // revocation should invalidate in-memory edits and model permissions.
      return verified ? next : undefined
    },
    dispose() {
      generation++
      listeners.clear()
    },
  }
}
