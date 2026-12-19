import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const packageName = '@starpickerr/dsh-alcor-secretary'
const packagePath = 'packages/dsh-alcor-secretary'
const number = '(?:0|[1-9][0-9]*)'
const tagPattern = new RegExp(`^secretary-v((${number}\\.${number}\\.${number})(?:-(alpha|beta|rc)\\.${number})?)$`)

export function releaseIdentity(tag, source, locked, packed, notes, hosts) {
  const match = tagPattern.exec(tag)
  if (!match) throw new Error('Expected secretary-vX.Y.Z or secretary-vX.Y.Z-{alpha,beta,rc}.N')
  const [, version, , preview] = match
  if ([source, packed].some(pkg => pkg.name !== packageName || pkg.version !== version) || locked?.version !== version) {
    throw new Error('Tag, source manifest, package lock and archive must agree')
  }
  for (const pkg of [source, locked, packed]) {
    if (pkg.os?.length !== 1 || pkg.os[0] !== 'darwin' || pkg.cpu?.length !== 1 || pkg.cpu[0] !== 'arm64') {
      throw new Error('Source manifest, package lock and archive must target darwin-arm64 only')
    }
  }
  const [heading, ...body] = notes.trim().split(/\r?\n/)
  const prefix = `# Alcor ${version} · 适配 DSH `
  const host = heading?.slice(prefix.length)
  const hostMatches = [hosts, hosts?.upgradeProbe, ...(hosts?.compatibleReleases ?? [])]
    .some(entry => entry?.version === host)
  if (!heading?.startsWith(prefix) || !host || !body.join('').trim() ||
      !source.engines?.dsh?.split(/\s*\|\|\s*/).includes(host) || source.engines.dsh !== packed.engines?.dsh ||
      !hostMatches) {
    throw new Error('Release notes must name the same version and an allowed, locked DSH host')
  }
  return { version, channel: preview ? 'preview' : 'stable', title: heading.slice(2), host }
}

export function checkNativeFiles(files) {
  const required = ['native/AlcorConfirm', 'native/knowledge-embedding.js', 'native/knowledge-text.js',
    'native/peer-iroh-darwin-arm64.node',
    'native/mail/darwin-arm64/email-mcp', 'native/mail/darwin-arm64/platform.json', 'native/mail/darwin-arm64/source.json',
    'business/eventkit/Alcor Apple Sync.app/Contents/MacOS/AlcorCalendarBridge']
  for (const path of required) {
    if (!files.includes('package/' + path)) throw new Error('Missing macOS runtime: ' + path)
  }
  for (const path of files) {
    if (/^package\/native\/(?:peer-iroh-(?!LICENSE-|darwin-arm64\.node$)|mail\/(?!darwin-arm64\/))/.test(path) ||
        /^package\/native\/.*\.(?:ps1|exe|dll)$/i.test(path)) {
      throw new Error('Unexpected non-macOS runtime: ' + path)
    }
  }
}

export function followsStable(tag, previous) {
  const candidate = tagPattern.exec(tag)
  const latest = tagPattern.exec(previous)
  if (!candidate || candidate[3] || !latest || latest[3]) throw new Error('Expected two stable secretary tags')
  const before = latest[2].split('.').map(BigInt)
  const after = candidate[2].split('.').map(BigInt)
  const changed = after.findIndex((part, index) => part !== before[index])
  return changed !== -1 && after[changed] > before[changed]
}

if (import.meta.main) {
  const [tag, directory] = process.argv.slice(2)
  const source = JSON.parse(readFileSync(`${packagePath}/package.json`, 'utf8'))
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const hosts = JSON.parse(readFileSync('product/desktop-release.lock.json', 'utf8'))
  const name = `starpickerr-dsh-alcor-secretary-${source.version}.tgz`
  if (readdirSync(directory).join() !== name) throw new Error(`Expected one archive named ${name}`)
  const archive = join(directory, name)
  const packed = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8' }))
  const notes = readFileSync(`product/releases/${source.version}.md`, 'utf8')
  const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n')
  checkNativeFiles(files)
  const release = releaseIdentity(tag, source, lock.packages[packagePath], packed, notes, hosts)
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  if (git('cat-file', '-t', `refs/tags/${tag}`) !== 'tag') throw new Error('Use an annotated release tag')
  const commit = git('rev-parse', `refs/tags/${tag}^{commit}`)
  if (commit !== git('rev-parse', 'HEAD')) throw new Error('Checkout does not match the release tag')
  for (const branch of release.channel === 'stable' ? ['develop', 'main'] : ['develop']) {
    git('merge-base', '--is-ancestor', commit, `origin/${branch}`)
  }
  const checksum = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const approval = `DSH=${release.host} macOS=install+upgrade:PASS SHA256=${checksum}`
  const ci = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
  writeFileSync(join(directory, 'SHA256SUMS.txt'), `${checksum}  ${name}\n`)
  writeFileSync(join(directory, 'release-notes.md'), `${notes.trim()}\n\n- 发布提交：\`${commit}\`；[构建与验收记录](${ci})。\n`)
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries({ ...release, commit, name, checksum, approval })
    .map(([key, value]) => `${key}=${value}\n`).join(''))
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${release.title}\n\n` +
    `Archive: \`${name}\` from \`${commit}\`.\n\n` + (release.channel === 'stable'
      ? `Approve only after installing and upgrading this exact archive in isolated official DSH on macOS. Paste this line as the approval comment:\n\n\`${approval}\`\n`
      : `SHA-256: \`${checksum}\`. Public preview, not Latest.\n`))
}
