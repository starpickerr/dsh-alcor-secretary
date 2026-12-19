// Standalone DSH plugin with synthetic data. It imports nothing from Alcor.
import { defineTool } from '@deepseek-ai/dsh-tools'

export const inject = ['tools']
const source = { id: 'notes', account_id: 'demo-account', label: '本机笔记' }
const folders = [{ id: 'work', label: '工作' }, { id: 'study', label: '学习' }]
const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

export function apply(ctx) {
  const created = new Date().toISOString()
  const notes = [
    { revision: 1, folder: 'work', title: '项目评审改到周四' },
    { revision: 2, folder: 'study', title: '读书会新增两篇选读文章' },
  ]

  ctx.tools.register(defineTool({
    name: 'example_notes_briefing_sources',
    description: 'List authorized note folders without reading their contents.',
    parameters: {}, output,
    async execute() {
      return {
        label: '示例笔记', incremental: true, link_fields: ['url'],
        sources: [{ ...source, filters: [{ key: 'folders', label: '文件夹', options: folders }],
          defaults: { folders: ['work'] } }],
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'example_notes_briefing_fetch',
    description: 'Read a page of synthetic notes from selected folders.',
    parameters: {
      source_id: { type: 'string', required: true }, account_id: { type: 'string', required: true },
      since: { type: 'string', required: true }, until: { type: 'string', required: true },
      offset: { type: 'integer', required: true }, limit: { type: 'integer', required: true },
      filters: { type: 'object', additionalProperties: true }, cursors: { type: 'object', additionalProperties: true },
    }, output,
    async execute({ source_id, account_id, since, until, offset, limit, filters, cursors }, execution) {
      // A real plugin must also check the current account and its live grants on every page.
      if (execution.agent || source_id !== source.id || account_id !== source.account_id) throw Error('来源不可用。')
      const selected = filters?.folders
      if (!Array.isArray(selected) || !selected.length || !selected.every(id => folders.some(f => f.id === id))) {
        throw Error('请重新选择笔记文件夹。')
      }
      const start = Date.parse(since), end = Date.parse(until)
      const after = cursors?.revision ?? 0
      if (!(start <= end) || !Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(offset) ||
          offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('读取范围无效。')

      const matches = notes.filter(note => selected.includes(note.folder) && note.revision > after &&
        Date.parse(created) >= start && Date.parse(created) <= end)
      const page = matches.slice(offset, offset + limit)
      return {
        source_id, account_id, next_offset: offset + limit < matches.length ? offset + limit : null,
        cursors: { revision: page.at(-1)?.revision ?? after },
        items: page.map(note => ({
          source_id: 'note-' + note.revision, title: note.title, occurred_at: created,
          url: 'https://example.org/notes/' + note.revision, payload: { briefing_fact: note.title },
        })),
      }
    },
  }))
}
