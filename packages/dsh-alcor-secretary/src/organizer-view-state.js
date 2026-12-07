import { useLayoutEffect, useState } from 'react'

const workspaces = new WeakMap()

export function organizerViewState(api, view) {
  let pages = workspaces.get(api)
  if (!pages) workspaces.set(api, pages = new Map())
  if (!pages.has(view)) pages.set(view, {})
  return pages.get(view)
}

export function useRememberedState(cache, key, fallback) {
  const [value, setValue] = useState(() => cache[key] ?? fallback)
  useLayoutEffect(() => { cache[key] = value }, [cache, key, value])
  return [value, setValue]
}
