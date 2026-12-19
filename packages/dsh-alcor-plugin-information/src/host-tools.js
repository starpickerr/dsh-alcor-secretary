// DSH 0.3 exposes the visible definitions (including parameter schemas) through
// getAll. Read the live registry each time and preserve the caller's scope.
export function toolDefinitions(tools, scope) {
  return typeof tools.getAll === 'function' ? tools.getAll(scope) : tools.definitions(scope)
}

export function toolSchema(tools, name) {
  const schemas = typeof tools.getAll === 'function' ? tools.getAll() : tools.schemas?.()
  return schemas?.find(tool => tool.name === name)
}
