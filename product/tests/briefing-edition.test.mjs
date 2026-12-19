import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'

// Exercise the actual reader helpers, without importing a live desktop session.
const bundle = await build({
  entryPoints: [new URL('../../packages/dsh-alcor-secretary/src/briefing-report.jsx', import.meta.url).pathname],
  write: false, format: 'cjs', platform: 'node', bundle: true, packages: 'external', loader: { '.css': 'text' },
})
const module = { exports: {} }
new Function('module','exports','require',bundle.outputFiles[0].text)(module,module.exports,
  name => ['react','@deepseek-ai/dsh-client-ui-primitives'].includes(name) ? {} : createRequire(import.meta.url)(name))
const { splitEdition, editionSnapshot, changesSinceRead } = module.exports

test('daily reader folds only trailing other news, not headings in code or subsequent editorial sections', () => {
  const opening = '导语\n\n## 安排\n活动\n\n```md\n## 其他动态\n```'
  assert.deepEqual(splitEdition(opening+'\n\n## 其他动态\n补充'), {main:opening,more:'补充'})
  const body = '## 其他动态\n更新\n## 新栏目\n内容'
  assert.deepEqual(splitEdition(body),{main:body,more:''})
  assert.deepEqual(splitEdition('旧版无标题'), {main:'旧版无标题',more:''})
})

test('read markers survive rewritten model text, compare the actual facts and never persist private fields', async () => {
  const row = { id:'item',source:'plugin:example:events',account_id:'private account',source_id:'secret id',
    title:'secret title',snippet:'secret body',payload:{_briefing_report:'AI first'} }
  const first = await editionSnapshot([row],'profile-A')
  assert.doesNotMatch(JSON.stringify(first), /secret|private|AI first|profile-A/)
  const next = await editionSnapshot([{...row,id:'v2',payload:{_briefing_report:'AI revised'}}],'profile-A')
  assert.deepEqual(changesSinceRead(first,next),[])
  const changed = await editionSnapshot([{...row,snippet:'changed'}, {...row,source_id:'other'}],'profile-A')
  assert.deepEqual(changesSinceRead(first,changed),[{index:0,kind:'updated'},{index:1,kind:'new'}])
  assert.deepEqual(changesSinceRead(null,changed),[])
  assert.notDeepEqual(first,await editionSnapshot([row],'profile-B'))
})
