const visiblePresets = new Set(['alcor', 'standard', 'ptc', 'minimal', 'cordis'])

const persona = identity => ({
  id: 'persona', name: '@deepseek-ai/dsh-persona',
  config: { prefix: '{{' + identity + '}}', complete: true, includeRuntimeContext: false },
})

const workspacePlugins = id => [
  persona('alcor_identity'),
  { id: id + '-workspace-reader', name: '@deepseek-ai/dsh-tool-fs', config: { applyPatch: false } },
  { id: id + '-workspace-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
  process.platform === 'win32'
    ? { id: id + '-workspace-pwsh', name: '@deepseek-ai/dsh-tool-pwsh' }
    : { id: id + '-workspace-shell', name: '@deepseek-ai/dsh-tool-bash' },
  { id: id + '-workspace-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
  { id: id + '-skill-reader', name: '@deepseek-ai/dsh-tool-skill' },
]

const briefingPlugins = () => [
  { id: 'briefing-agent', name: '@starpickerr/dsh-alcor-secretary/briefing-agent' },
  persona('briefing_identity'),
]

export async function registerSecretaryPresets(ctx) {
  const workspaceDescription = '帮你梳理想法、优先事项与安排。'
  const briefingDescription = 'Alcor 简报任务的专用执行会话。'
  // Keep the persisted IDs without adding redundant rows or switches to the plugin details.
  for (const preset of [
    { id: 'alcor', name: 'Alcor', description: workspaceDescription, order: 0, plugins: workspacePlugins('alcor') },
    { id: 'alcor-briefing', name: '简报执行', description: briefingDescription, order: 100, plugins: briefingPlugins() },
    { id: 'stella', name: 'Alcor 历史会话（兼容）', description: workspaceDescription, order: 1000, plugins: workspacePlugins('stella') },
    { id: 'stella-briefing', name: '简报执行（旧会话兼容）', description: briefingDescription, order: 1100, plugins: briefingPlugins() },
  ]) {
    const dispose = await ctx.agentPresets.register(preset)
    ctx.effect(() => dispose)
  }
}

// Both native pickers read this roster. Keep the full registry for old sessions and internal runs.
export function installPresetRoster(ctx) {
  ctx.effect(() => {
    const registry = ctx.agentPresets
    const original = registry.remoteExportList
    const list = async function (...args) {
      const roster = await original.apply(this, args)
      return { ...roster, presets: roster.presets.filter(row => visiblePresets.has(row.id)) }
    }
    registry.remoteExportList = list
    return () => { if (registry.remoteExportList === list) registry.remoteExportList = original }
  })
}
