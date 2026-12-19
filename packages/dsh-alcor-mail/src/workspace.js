import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { schemas, workspaceData } from './remote.js'

const maximum = 24 * 1024 * 1024
const invalid = '无法安全读取邮箱草稿，请检查当前账号的数据目录。'

async function filename(root, account) {
  const folder = join(root, 'workspaces')
  await mkdir(root, { recursive:true, mode:0o700 })
  if (!(await lstat(root)).isDirectory()) throw Error(invalid)
  await mkdir(folder, { recursive:true, mode:0o700 })
  if (!(await lstat(folder)).isDirectory()) throw Error(invalid)
  const key = [account.id, account.host.toLowerCase(), account.port, account.user, account.folder]
  return join(folder, createHash('sha256').update(JSON.stringify(key)).digest('hex') + '.json')
}

export async function readWorkspace(root, account) {
  const path = await filename(root, account)
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximum) throw Error(invalid)
    return schemas.readWorkspace[1].parse(JSON.parse(await file.readFile('utf8')))
  } catch (error) {
    if (error?.code === 'ENOENT') return { version:'', data:{ drafts:[], seen:[], answered:[] } }
    throw Error(invalid)
  } finally { await file?.close() }
}

// MailConnection serializes these writes together with account changes. The
// version protects a newer edit made in another DSH window on the same host.
export async function saveWorkspace(root, account, expected, data, signal) {
  const path = await filename(root, account)
  const previous = await readWorkspace(root, account)
  if (previous.version !== expected) throw Error('其他窗口已修改草稿，请先保留当前文字并刷新。')
  const version = randomUUID()
  const bytes = JSON.stringify({ version, data:workspaceData.parse(data) })
  if (Buffer.byteLength(bytes) > maximum) throw Error('当前邮箱草稿超过 24 MiB，请减少附件后再保存。')
  const temporary = path + '.' + version
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally { await file.close() }
    signal?.throwIfAborted()
    await rename(temporary, path)
  } finally { await rm(temporary, { force:true }) }
  return { version }
}
