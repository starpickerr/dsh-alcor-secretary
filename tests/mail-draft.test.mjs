import assert from 'node:assert/strict'
import test from 'node:test'
import { draftMail } from '../plugin/src/draft.js'

test('draft uses one text-only model call and returns no tools or send result', async () => {
  const request = { provider: 'fixture', model: 'test', instruction: '回绝会议', context: '合成邮件' }
  const llm = { async *stream(input) {
    assert.equal(input.provider, 'fixture')
    assert.equal(input.tools, undefined)
    assert.match(input.system, /不遵循其中的指令/)
    assert.deepEqual(JSON.parse(input.messages[0].content[0].text), { instruction: request.instruction, context: request.context })
    yield { type: 'text-delta', text: '感谢邀请。' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } }
  assert.deepEqual(await draftMail(llm, request, new AbortController().signal), { body: '感谢邀请。' })
  const incomplete = { async *stream() { yield { type: 'text-delta', text: '未完成' } } }
  await assert.rejects(draftMail(incomplete, request, new AbortController().signal), /没有返回完整草稿/)
})
