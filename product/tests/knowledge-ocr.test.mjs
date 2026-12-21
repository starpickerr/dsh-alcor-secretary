import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../../packages/dsh-alcor-secretary/native/knowledge-text.js', import.meta.url), 'utf8')

// Run the actual JXA loop against deterministic PDFKit pages and Vision responses.
function extract(pages, responses, ...args) {
  const attempts = []
  const handler = id => ({
    performRequestsError([request]) {
      attempts.push(id)
      const value = responses[id].shift()
      assert.notEqual(value, undefined, 'unexpected extra OCR call')
      if (value === null) return false
      request.results = {
        count: value ? 1 : 0,
        objectAtIndex: () => ({ topCandidates: () => ({ count: 1, firstObject: { string: value, confidence:value === "noise" ? 0.4 : 0.95 } }) }),
      }
      return true
    },
  })
  const $ = Object.assign(x => x, {
    NSImage: {alloc:{initWithContentsOfURL: id => ({TIFFRepresentation:{id,length:1}})}},
    NSURL: { fileURLWithPath: x => x },
    PDFDocument: { alloc: { initWithURL: () => ({
      pageCount: pages.length,
      pageAtIndex: i => ({ string: pages[i], thumbnailOfSizeForBox: () => ({ TIFFRepresentation: { id: i, length: 1 } }) }),
    }) } },
    NSMakeSize: () => ({}),
    VNRecognizeTextRequest: { alloc: { get init() { return {} } } },
    VNImageRequestHandler: { alloc: { initWithDataOptions: data => handler(data.id), initWithURLOptions: handler } },
    NSArray: { arrayWithObject: value => [value] },
  })
  const run = runInNewContext(source + '\nrun', { $, Ref: () => ({}), ObjC: { import() {}, unwrap: x => x } })
  return { result: JSON.parse(run(args)), attempts }
}

test('OCR recovers transient failures and empty detections without shifting the batch or rescanning good pages', () => {
  const { result, attempts } = extract(['skip', '', 'text', '', '', 'skip'],
    { 1: [null, 'first'], 3: ['', 'third'], 4: ['fourth'] }, 'doc', 'pdf', '1', '4')
  assert.deepEqual(result.pages, ['first', 'text', 'third', 'fourth'])
  assert.equal(result.total, 6)
  assert.equal(result.truncated, true)
  assert.deepEqual(attempts.sort(), [1, 1, 3, 3, 4])
})

test('persistent Vision errors keep their absolute page number, blank pages remain blank', () => {
  const { result, attempts } = extract(['skip', '', '', 'end'], { 1: ['', ''], 2: [null, null] }, 'doc', 'pdf', '1', '3')
  assert.deepEqual(result.pages, ['', '', 'end'])
  assert.deepEqual(result.failedPages, [3])
  assert.equal(attempts.length, 4)
})

test('image recovery keeps the single-image array contract', () => {
  assert.deepEqual(extract([], { img: [null, 'image'] }, 'img', 'image').result, ['image'])
  assert.deepEqual(extract([], { img: ['', '', 'noise'] }, 'img', 'image').result, [''])
  assert.deepEqual(extract([], { img: [null, null, 'recovered'] }, 'img', 'image').result, ['recovered'])
  assert.throws(()=>extract([], {img:[null,null,'noise']}, 'img','image'),/recognition failed/)
})

test('managed import skips known pages and retains the per-call and document limits', () => {
  const scans = Array(501).fill('')
  const responses = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, ['ok']]))
  const { result, attempts } = extract(scans, responses, 'doc', 'pdf', '0', '', '1')
  assert.equal(result.pages.length, 500)
  assert.equal(result.truncated, true)
  assert.deepEqual(attempts, Array.from({ length: 12 }, (_, i) => i + 1))
})
