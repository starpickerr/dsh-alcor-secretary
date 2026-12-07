import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { extract } from 'tar'

// @number0/iroh 1.2.0 upstream source (npm gitHead). Keep its Cargo.lock.
const revision = '66a8d619a4d791d458d582f312df6e0ab42bc541'
const digest = '651aea36803ce957add850f8defbbd17ee3735894e709b409b6031b8e8a56900'
const platformLibrary = { darwin:'libnumber0_iroh.dylib', win32:'number0_iroh.dll', linux:'libnumber0_iroh.so' }
const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = join(root, '.local', 'peer-iroh')
const destination = join(root, 'packages/dsh-alcor-secretary/native')
await mkdir(directory, { recursive:true })
await mkdir(destination, { recursive:true })

const stage = await mkdtemp(join(directory, 'src-'))
try {
  const archive = process.argv[2] || join(stage, 'upstream.tgz')
  if (!process.argv[2]) {
    const response = await fetch('https://codeload.github.com/n0-computer/iroh-ffi/tar.gz/' + revision)
    if (!response.ok) throw new Error('Cannot download the pinned Iroh source: ' + response.status)
    await writeFile(archive, Buffer.from(await response.arrayBuffer()))
  }
  const hash = createHash('sha256')
  await pipeline(createReadStream(archive), hash)
  if (hash.digest('hex') !== digest) throw new Error('Pinned Iroh source checksum mismatch')
  const source = join(stage, 'source')
  await mkdir(source)
  await extract({ file:archive, cwd:source, strip:1, strict:true })
  const endpoint = join(source, 'iroh-js', 'src', 'endpoint.rs')
  const upstream = await readFile(endpoint, 'utf8')
  const marker = '    /// Set the address the endpoint binds to'
  if (upstream.split(marker).length !== 2) throw new Error('Iroh endpoint builder changed')
  await writeFile(endpoint, upstream.replace(marker, `    /// Disable all direct peer transports.
    #[napi]
    pub fn clear_ip_transports(&self) {
        self.map(|b| b.clear_ip_transports());
    }

` + marker))
  const target = join(directory, 'target')
  const cargo = ['rustc', '--locked', '--release', '-p', 'number0_iroh', '--target-dir', target]
  // Stripping can leave a misaligned Mach-O string table that newer macOS refuses to load.
  if (process.platform === 'darwin') cargo.push('--', '-C', 'strip=none')
  execFileSync('cargo', cargo, { cwd:source, stdio:'inherit' })
  const binary = `peer-iroh-${process.platform}-${process.arch}.node`
  const compiled = join(stage, binary)
  await copyFile(join(target, 'release', platformLibrary[process.platform]), compiled)
  execFileSync(process.execPath, ['-e', "const m=require(process.argv[1]); if(typeof m.Endpoint.builder().clearIpTransports!=='function') process.exit(1)", compiled], { stdio:'inherit' })
  await copyFile(compiled, join(destination, binary))
  for (const license of ['LICENSE-MIT', 'LICENSE-APACHE']) {
    await copyFile(join(source, license), join(destination, 'peer-iroh-' + license))
  }
} finally {
  await rm(stage, { recursive:true, force:true })
}
