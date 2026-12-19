import { build } from 'esbuild'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const sibling = { 'builtin-mail': 'packages/dsh-alcor-mail', 'plugin-info': 'packages/dsh-alcor-plugin-information', mail: 'legacy/dsh-email/plugin', elearning: '../dsh-fudan-elearning/plugin', 'apple-sync': 'legacy/dsh-apple-sync' }
export const packageDirectory = name => sibling[name] ?? `packages/dsh-alcor-${name}`
export const sharedSources = {
  name: 'alcor-shared-sources',
  setup(build) {
    build.onResolve({ filter: /^\.\.\/\.\.\/\.\.\/dsh-alcor-secretary\// }, ({ path }) => ({
      path: resolve(root, path.slice('../../../dsh-alcor-secretary/'.length)),
    }))
  },
}

export async function loadSourceModule(t, name, file, plugins = []) {
  const directory = await mkdtemp(resolve(root, '.source-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const outfile = resolve(directory, 'lib', 'source.mjs')
  if (file === 'index.ts' && ['elearning', 'mail'].includes(name)) {
    const server = resolve(directory, 'server')
    await mkdir(server)
    await writeFile(resolve(server, 'platform.json'), JSON.stringify({ target: `${process.platform}-${process.arch}` }))
  }
  await build({ entryPoints: [resolve(root, packageDirectory(name), 'src', file)], outfile,
    plugins: [...plugins, sharedSources], bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24' })
  return import(pathToFileURL(outfile))
}
