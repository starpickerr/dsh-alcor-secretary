import { constants } from 'node:fs'
import { mkdir, lstat, open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { routes } from './remote.js'

const invalid = '无法读取邮箱分流设置，已停止连接。请检查网络配置。'

export async function readRoutes(root) {
  let file
  try {
    if (!(await lstat(root)).isDirectory()) throw Error(invalid)
    file = await open(join(root,'network.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384) throw Error(invalid)
    return routes.parse(JSON.parse(await file.readFile('utf8')))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw Error(invalid)
  } finally { await file?.close() }
}

export async function saveRoutes(root, accounts, selection) {
  const next = routes.parse(selection)
  if (next.some(route => !accounts.some(account => account.id === route.id))) throw Error('邮箱已变化，请刷新设置。')
  await mkdir(root,{recursive:true, mode:0o700})
  if (!(await lstat(root)).isDirectory()) throw Error(invalid)
  const temp=join(root,randomUUID()+'.tmp')
  try {
    await writeFile(temp,JSON.stringify(next),{flag:'wx',mode:0o600})
    await rename(temp,join(root,'network.json'))
  } finally { await rm(temp,{force:true}) }
}

// Only the process-local MCP configuration receives the route. Never modify the credential record.
export function routedAccounts(accounts, selection) {
  const byId = new Map(selection.map(row=>[row.id,row.port]))
  return accounts.map(row=>byId.has(row.id) ? {...row,proxy_port:byId.get(row.id)} : row)
}
