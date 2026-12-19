import {test} from 'node:test'
import assert from 'node:assert/strict'
test('native rc.2 workspace receives its public section scroller hook', async () => {
  const {sharedWorkspaceSlot,sharedWorkspaceContext}=await import('../../packages/dsh-alcor-secretary/src/shared-workspace.js')
  const hook=sharedWorkspaceSlot.inject.hooks.sectionScroller({},sharedWorkspaceContext)
  assert.equal(typeof hook,'function')
  assert.equal(typeof hook().bindScrollerRef,'function')
  assert.strictEqual(hook(),hook())
  const legacyHook=sharedWorkspaceSlot.inject.hooks.sectionScroller({})
  assert.equal(typeof legacyHook().bindScrollerRef,'function')
})

import { readFile } from 'node:fs/promises'
const source = name => readFile(new URL('../../packages/dsh-alcor-secretary/src/' + name, import.meta.url), 'utf8')

test('legacy task tags are absent from search, editor payloads and detail panels', async () => {
  for (const file of ['organizer-editors.jsx','organizer-details.jsx','tasks-page.jsx']) {
    const ui = await source(file)
    assert.equal(/标签|\b(?:tag|tags|setTag)\b/.test(ui), false, file)
  }
  assert.ok((await source('tasks-page.jsx')).includes('事务清单'))
})

test('the built-in mascot remains a non-draggable image with a new-chat action', async () => {
  const avatar = await source('bear-logo.jsx')
  assert.match(avatar, /assets\/alcor-avatar\.svg/)
  assert.match(avatar, /draggable=\{false\}/)
  assert.doesNotMatch(avatar, /onClick|onDrop|<input|editable|编辑|更换/i)
  assert.match(await source('desk.jsx'), /aria-label="新建 Alcor 对话"[^>]*onClick=\{\(\)=>goHome\(newChat\)\}/)
})
