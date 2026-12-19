export function macOrganizer(api) {
  return !globalThis.__ALCOR_STANDALONE_APPLE__ && !!api?.appleSource && /Mac/.test(globalThis.navigator?.platform ?? '')
}
