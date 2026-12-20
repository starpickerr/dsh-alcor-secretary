import { constants, existsSync } from 'node:fs'
import { copyFile, realpath } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function chooseLocalFile() {
  try {
    const {stdout} = await run('/usr/bin/osascript', ['-e',
      'POSIX path of (choose file with prompt "关联 Mac 原件，仅保存位置、标题和笔记。支持 PDF、Markdown、文本、PNG、JPEG。")'])
    return await realpath(stdout.replace(/\n$/, ''))
  } catch (error) {
    if (error.stderr?.includes('(-128)')) return null
    throw Error('无法选择文件，请检查访问权限。')
  }
}

export async function chooseIndexSource(folder) {
  const selector = folder ? 'folder' : 'file'
  try {
    const {stdout}=await run('/usr/bin/osascript',['-e',
      'POSIX path of (choose '+selector+' with prompt "允许本工作区持续检索所选原件的正文。目录含子目录。匹配摘录可进入 DSH 对话。")'])
    return await realpath(stdout.replace(/\n$/, ''))
  } catch (error) {
    if (error.stderr?.includes('(-128)')) return null
    throw Error('无法选择来源，请检查访问权限。')
  }
}

export async function revealFile(path) {
  try { await run('/usr/bin/open', ['-R', path]) }
  catch { throw Error('无法在访达中显示文件。') }
}

async function execute(root, python, request) {
  try {
    const script = fileURLToPath(new URL('../business/storage.py', import.meta.url))
    const {stdout} = await run(python,['-X','utf8','-B',script,root,JSON.stringify(request)],{maxBuffer:4*1024*1024})
    return JSON.parse(stdout)
  } catch {
    throw Error('未完成存储操作。请检查剩余空间、备份完整性、待核对的 Apple 写入和其他正在运行的实例。恢复前请暂停设备同步。')
  }
}

// Called before workers take their shared locks. Built-in mail waits for this
// service too, so no renderer can observe a partially restored workspace.
export async function prepareStorage(directory,python) {
  const root=dirname(directory)
  if (['pending-restore.json','restore-running.json','business/briefing.sqlite3'].some(file=>existsSync(join(root,file)))) {
    await execute(root,python,{action:'start'})
  }
}

export async function manageStorage(root,python,input,check) {
  const exporting=input.action==='export'
  const result=await execute(root,python,exporting?{...input,action:'reveal'}:input)
  check()
  if (input.action==='folder') {
    try { await run('/usr/bin/open',[join(root,'backups')]) }
    catch { throw Error('无法在访达中打开备份文件夹。') }
  }
  if (input.action==='reveal'||exporting) {
    const file=join(root,'backups',input.id)
    if (!exporting) await revealFile(file)
    else {
      let target
      try {
        const {stdout}=await run('/usr/bin/osascript',['-e','POSIX path of (choose folder with prompt "将未加密的 Alcor 备份副本导出到受信任的位置")'])
        target=stdout.replace(/\n$/,'')
      } catch (error) {
        if (error.stderr?.includes('(-128)')) return {...result,cancelled:true}
        throw Error('无法选择导出目录。')
      }
      check()
      try { await copyFile(file,join(target,input.id),constants.COPYFILE_EXCL) }
      catch { throw Error('无法导出，请检查同名文件、剩余空间和写入权限。') }
    }
  }
  return result
}
