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
      let next = false
      try {
        const result = await read()
        next = result.ok && result.value === true
      } catch { /* settings stay available when the connection is unavailable */ }
      if (current !== generation || visible === next) return
      visible = next
      for (const listener of listeners) listener()
    },
    dispose() {
      generation++
      listeners.clear()
    },
  }
}
