import { automationUiPlugin } from './automation-ui.mjs'
import { build } from 'esbuild'
import { cp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = resolve(root, 'packages/dsh-alcor-secretary')

// Build the same portable entry points for a desktop package or a clean test stage.
// Native helper compilation, signing and provenance checks stay in build-client.
export async function bundleSecretary(output) {
  await build({ entryPoints: [resolve(directory, 'src/index.ts'), resolve(directory, 'src/tools.js'), resolve(directory, 'src/briefing-agent.js')], outdir: output, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24' })
  await build({ entryPoints: [resolve(root, 'packages/dsh-alcor-mail/src/index.ts')], outfile: resolve(output, 'mail.js'), bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24' })
  const skills = resolve(output, 'mail-skills')
  await rm(skills, {recursive:true, force:true})
  await cp(resolve(root, 'packages/dsh-alcor-mail/skills'), skills, {recursive:true})
  await rm(resolve(output, 'elearning.js'), { force: true })
  await build({ entryPoints: [resolve(root, 'packages/dsh-alcor-organizer/src/index.ts')], outfile: resolve(output, 'organizer.js'), bundle: true, external: ['@deepseek-ai/*', '@number0/iroh', 'zod'], format: 'esm', platform: 'node', target: 'node24' })
  // Keep dependency paths relative to this checkout when worktrees share node_modules.
  const result = await build({ preserveSymlinks: true, plugins: [automationUiPlugin()], absWorkingDir: root, metafile: true, entryPoints: [resolve(directory, 'src/client.jsx')], bundle: true, external: ['react', 'react-dom', '@deepseek-ai/dsh-client-store', 'zod', '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-ui-primitives'], loader: { '.css': 'text', '.svg': 'dataurl' }, format: 'cjs', platform: 'browser', write: false, target: 'es2022' })
  const legacyInputs = Object.keys(result.metafile.inputs).filter(name => /^(desktop|agent|application|channel|core)\//.test(name))
  if (legacyInputs.length) throw new Error(`Native Alcor client imports legacy runtime files: ${legacyInputs.join(', ')}. Migrate their implementation into packages/ first.`)
  await writeFile(resolve(output, 'client.js'), `window.__ModuleLoader__.load({id:"@starpickerr/dsh-alcor-secretary",factory(require){const module={exports:{}};const exports=module.exports;\n${result.outputFiles[0].text}\nreturn module.exports;}});\n`)
}
