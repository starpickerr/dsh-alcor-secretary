import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const limit = 5 * 1024 * 1024
const kinds = new Map([
  ['.pdf', 'pdf'],
  ['.png', 'image'],
  ['.jpg', 'image'],
  ['.jpeg', 'image'],
  ['.txt', 'text'],
  ['.md', 'text'],
  ['.docx', 'text'], ['.pptx', 'text'], ['.xlsx', 'text'],
])
const helper = new URL('../native/knowledge-text.js', import.meta.url)
const extractionOptions = { timeout: 30000, maxBuffer: 10_000_000 }

export async function readKnowledgeFile(fs, path, signal) {
  if (
    typeof path !== 'string' ||
    path.includes('\0') ||
    !isAbsolute(path) ||
    !kinds.has(extname(path).toLowerCase())
  )
    throw new Error('请选择 PDF、图片、文本或 Office 文件的绝对路径。')
  const target = await fs.resolve(path, { signal })
  const info = await fs.stat(target, signal)
  if (info?.type !== 'file' || info.size > limit) throw new Error('请选择 5 MB 以内的文件。')
  const bytes = await fs.readBytes(target, signal, limit)
  if (!bytes.length || bytes.length > limit) throw new Error('请选择 5 MB 以内的非空文件。')
  return { filename: basename(path), content: Buffer.from(bytes).toString('base64') }
}

export async function indexKnowledgeFile(args, lookup, script = helper) {
  const { filename, content } = args
  if (typeof filename !== 'string' || filename.length > 240 || /[\\/\x00-\x1f]/.test(filename))
    throw new Error('文件名无效。')
  const ext = extname(filename).toLowerCase(),
    kind = kinds.get(ext)
  if (!kind || typeof content !== 'string' || !content.length || content.length > Math.ceil(limit / 3) * 4)
    throw new Error('请选择 5 MB 以内的 PDF、图片、文本或 Office 文件。')
  const bytes = Buffer.from(content, 'base64')
  if (!bytes.length || bytes.length > limit || bytes.toString('base64') !== content)
    throw new Error('文件内容无效。')
  if (
    (ext === '.pdf' && !bytes.subarray(0, 1024).includes('%PDF-')) ||
    (ext === '.png' && !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) ||
    (['.jpeg', '.jpg'].includes(ext) && !bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))
  )
    throw new Error('文件内容与格式不符。')
  const base = {
    title: args.title || filename,
    text: args.text || '',
    collection: args.collection ?? '',
    filename,
    kind,
    content,
  }
  const cached = await lookup?.(createHash('sha256').update(bytes).digest('hex'))
  const repair = cached && kind === 'pdf' && cached.pages.some(page => !page.trim())
  if (cached && !repair) return { ...base, ...cached }
  let pages = [''],
    truncated = false
  if (['.docx','.pptx','.xlsx'].includes(ext)) return { ...base, pages: [], index_notice: '' }
  if (kind === 'text') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      pages = text.match(/[\s\S]{1,48000}/gu) || ['']
    } catch {
      throw new Error('请使用 UTF-8 编码的文本。')
    }
  } else if (process.platform === 'darwin') {
    const dir = await mkdtemp(join(tmpdir(), 'alcor-knowledge-'))
    try {
      const path = join(dir, 'source' + ext)
      await writeFile(path, bytes, { mode: 0o600 })
      const command = ['-l', 'JavaScript', fileURLToPath(script), path, kind]
      // Only pass a presence mask to the helper. Spend the scan budget on gaps.
      if (repair) command.push('0', '', cached.pages.map(page => page.trim() ? '1' : '0').join(''))
      const { stdout } = await run('/usr/bin/osascript', command, extractionOptions)
      const result = JSON.parse(stdout)
      pages = Array.isArray(result) ? result : result.pages
      truncated = result.truncated === true
    } catch {
      /* An unreadable scan can still be saved, annotated, and opened. */
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  if (repair) {
    if (pages.length !== cached.pages.length) return { ...base, ...cached }
    pages = pages.map((text, i) => cached.pages[i].trim() ? cached.pages[i] : text)
  }
  let room = kind === 'text' ? limit : 2_000_000
  pages = pages.map((text) => {
    const excerpt = text.slice(0, Math.min(room, 64000)).replaceAll('\0', '')
    truncated ||= excerpt.length < text.length
    room -= excerpt.length
    return excerpt
  })
  const index_notice = !pages.some((p) => p.trim())
    ? '原件已保存。可添加文字摘录以便检索。'
    : truncated || pages.some((p) => !p.trim())
      ? '部分内容可搜索，完整内容请查看原件。'
      : ''
  return { ...base, pages, index_notice }
}
