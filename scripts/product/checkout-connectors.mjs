// CI-only dependency preparation. Never write into a developer's adjacent checkout.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const names = new Map([['dsh-email','email_mcp'],['dsh-fudan-elearning','elearning_mcp']])
const sha256 = value => createHash('sha256').update(value).digest('hex')
const oid = value => {
  assert.match(value, /^[0-9a-f]{40}$/, 'Expected an exact Git object ID')
  return value
}
const env = { ...process.env, GIT_TERMINAL_PROMPT:'0', LC_ALL:'C' }
for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY',
                   'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_PREFIX']) delete env[key]
const config = ['-c','core.autocrlf=false','-c','core.eol=lf','-c','core.longpaths=true','-c','credential.helper=']
function git(cwd,args,input) {
  return execFileSync('git',[...config,...args],{cwd,env,input,stdio:'pipe',encoding:'utf8'}).trimEnd()
}

function fetchRevision(cwd,repo,revision) {
  const args = ['fetch','--no-tags','--no-recurse-submodules','--depth=1',
                'https://github.com/starpickerr/'+repo+'.git',oid(revision)]
  const {status,stderr,error} = spawnSync('git',[...config,...args],{cwd,env,encoding:'utf8',timeout:120000})
  if (status===0) return true
  // Never mask connectivity, access, server or repository errors with a fallback.
  if (!error && stderr.includes(revision) && /not our ref|unadvertised object|couldn't find remote ref/i.test(stderr)) return false
  throw Error('Cannot fetch '+repo+' revision '+revision+'; check upstream access and network.')
}

function verifySource(dir,source) {
  const {pluginRevision,pluginTree,...lock}=source
  assert.deepEqual(JSON.parse(readFileSync(join(dir,source.repo==='dsh-email'?'source-lock.json':'plugin/source-lock.json'),'utf8')),lock,'Incorrect plugin source lock')
  const files=['mcp_server.py','pyproject.toml',...readdirSync(join(dir,source.module))
    .filter(name=>/\.(py|json|sql)$/.test(name)).map(name=>source.module+'/'+name)].sort()
  const identity=files.map(name=>name+'\0'+sha256(readFileSync(join(dir,name),'utf8').replace(/\r\n/g,'\n'))+'\n').join('')
  assert.equal(sha256(identity),source.sourceSha256,'MCP source digest mismatch')
}

export function materialize(source,parent=dirname(resolve(root)),fetch=fetchRevision) {
  if (source.repo==='dsh-email') {
    assert.equal(source.module,'email_mcp')
    verifySource(join(root,'packages/dsh-alcor-mail'),source)
    return {repo:source.repo,mode:'in-tree',digest:source.sourceSha256}
  }
  const repo=source.repo
  assert.ok(repo==='dsh-fudan-elearning' && names.get(repo)===source.module,'Unexpected connector repository or module')
  oid(source.sourceRevision)
  oid(source.pluginRevision)
  oid(source.pluginTree)
  assert.match(source.sourceSha256,/^[a-f0-9]{64}$/)
  const destination=join(parent,repo)
  assert.ok(!lstatSync(destination,{throwIfNoEntry:false}),'Refusing to overwrite '+repo)
  const dir=mkdtempSync(join(parent,'.alcor-connector-'))
  try {
    git(dir,['init','-q','--object-format=sha1'])
    assert.ok(fetch(dir,repo,source.pluginRevision),'Pinned external plugin revision unavailable')
    git(dir,['read-tree',source.pluginRevision+'^{commit}'])
    const tree=git(dir,['write-tree'])
    assert.equal(tree,source.pluginTree,'External plugin tree differs from its lock')
    for (const row of git(dir,['ls-files','--stage']).split('\n'))
      assert.match(row,/^100(?:644|755) /,'Unsupported symlink or submodule in connector tree')
    git(dir,['checkout-index','--all'])
    verifySource(dir,source)
    rmSync(join(dir,'.git'),{recursive:true})
    assert.ok(!lstatSync(destination,{throwIfNoEntry:false}),'Connector destination already exists')
    renameSync(dir,destination)
    return {repo,revision:source.pluginRevision,tree,mode:'upstream'}
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {sources}=JSON.parse(readFileSync(join(root,'product/source-releases.lock.json'),'utf8'))
  assert.deepEqual(sources.map(s=>s.repo).sort(),[...names.keys()].sort())
  const args=process.argv.slice(2)
  assert.ok(!args.length || (args.length===1 && args[0]==='--with-external'), 'Expected [--with-external]')
  for(const source of sources) {
    if (source.repo==='dsh-email' || args.includes('--with-external')) console.log(JSON.stringify(materialize(source)))
  }
}
