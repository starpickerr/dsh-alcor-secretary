// Run by the system JavaScript for Automation interpreter with one private temporary file.
ObjC.import('Foundation')
ObjC.import('PDFKit')
ObjC.import('Vision')
ObjC.import('AppKit')

function recognize(handler, fast = false) {
  const request = $.VNRecognizeTextRequest.alloc.init
  request.recognitionLanguages = ['zh-Hans', 'en-US']
  request.usesLanguageCorrection = !fast
  if (fast) request.recognitionLevel = 1 // VNRequestTextRecognitionLevelFast
  const error = Ref()
  if (!handler.performRequestsError($.NSArray.arrayWithObject(request), error)) return null
  const rows = request.results
  const text = []
  for (let i = 0; i < rows.count; i++) {
    const candidates = rows.objectAtIndex(i).topCandidates(1)
    if (candidates.count && (!fast || candidates.firstObject.confidence >= 0.75)) text.push(ObjC.unwrap(candidates.firstObject.string))
  }
  return text.join('\n')
}

function scan(pdf, index) {
  const preview = pdf.pageAtIndex(index).thumbnailOfSizeForBox($.NSMakeSize(1400, 1800), 0)
  const data = preview && preview.TIFFRepresentation
  if (!data || !data.length) return null
  return recognize($.VNImageRequestHandler.alloc.initWithDataOptions(data, $({})))
}

function run([path, kind, offset, batch, indexed]) {
  const url = $.NSURL.fileURLWithPath(path)
  if (kind === 'image') {
    const read = () => recognize($.VNImageRequestHandler.alloc.initWithURLOptions(url, $({})))
    let text = read()
    if (!text || !text.trim()) {
      // A fresh decoded raster avoids retrying the same PNG decoder failure.
      const image = $.NSImage.alloc.initWithContentsOfURL(url)
      const data = image && image.TIFFRepresentation
      const retry = data && data.length
        ? recognize($.VNImageRequestHandler.alloc.initWithDataOptions(data, $({})))
        : read()
      if (retry !== null) text = retry
      if ((!text || !text.trim()) && data && data.length) {
        const fast = recognize($.VNImageRequestHandler.alloc.initWithDataOptions(data, $({})), true)
        if (fast && fast.trim()) text = fast
      }
    }
    if (text === null) throw Error('Image recognition failed')
    return JSON.stringify([text])
  }
  const pdf = $.PDFDocument.alloc.initWithURL(url)
  if (pdf.isLocked || !pdf.pageCount) throw Error('Unreadable PDF')
  const pages = []
  const retry = []
  let scanPages = 0
  const start = Number(offset || 0)
  for (let i = start; i < Math.min(pdf.pageCount, start + Number(batch || 500)); i++) {
    if (indexed && indexed[i] === '1') {
      pages.push('')
      continue
    }
    let text = ObjC.unwrap(pdf.pageAtIndex(i).string) || ''
    if (!text.trim() && (batch || scanPages++ < 12)) {
      text = scan(pdf, i)
      if (!text || !text.trim()) retry.push(i)
    }
    pages.push(text)
  }
  // Render only the missing pages again, with new handlers after the rest of the batch.
  const failedPages = []
  for (const i of retry) {
    const text = scan(pdf, i)
    if (text === null) failedPages.push(i + 1)
    pages[i - start] = text || ''
  }
  return JSON.stringify({ pages, failedPages, total: Number(pdf.pageCount), truncated: pdf.pageCount > start + pages.length })
}
