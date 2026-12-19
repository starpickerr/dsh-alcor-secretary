// Build the bundled EventKit helper from Alcor sources, not a second DSH plugin.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { signAndCopyHelper } from './sign-helper.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const directory = fileURLToPath(new URL('../../packages/dsh-alcor-secretary/business/eventkit/', import.meta.url))
  const source = fileURLToPath(new URL('../../packages/dsh-alcor-apple/native/', import.meta.url))
  const temporary = await mkdtemp(join(tmpdir(), 'alcor-eventkit-build-'))
  const app = join(temporary, 'Alcor Apple Sync.app')
  const executable = join(app, 'Contents/MacOS/AlcorCalendarBridge')
  const helpers = ['ServiceScope.swift', 'OccurrenceIdentity.swift', 'ScanWindows.swift', 'ReminderBridge.swift', 'ReminderFields.swift']
  try {
    // Compile one stable snapshot outside the synced workspace.
    for (const name of ['Info.plist', ...helpers]) await copyFile(join(source, name), join(temporary, name))
    if (process.env.ALCOR_DEV_BUILD === '1') {
      const plist = join(temporary, 'Info.plist')
      execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleIdentifier com.starpickerr.alcor.calendarbridge.dev', plist])
      execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleDisplayName Alcor Dev', plist])
    }
    await mkdir(join(app, 'Contents/MacOS'), { recursive: true })
    await copyFile(join(temporary, 'Info.plist'), join(app, 'Contents/Info.plist'))
    await copyFile(join(source, 'CalendarBridge.swift'), join(temporary, 'main.swift'))
    const env = { ...process.env, DEVELOPER_DIR: process.env.DEVELOPER_DIR || '/Library/Developer/CommandLineTools' }
    const sdk = execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { env, encoding: 'utf8' }).trim()
    function buildUniversal(output, args) {
      const slices = ['arm64', 'x86_64'].map(arch => {
        const slice = join(temporary, arch)
        execFileSync('/usr/bin/swiftc', ['-O', '-sdk', sdk, '-target', arch + '-apple-macosx13.0',
          ...args, '-o', slice], { stdio: 'inherit', env })
        return slice
      })
      execFileSync('/usr/bin/lipo', ['-create', ...slices, '-output', output])
    }
    buildUniversal(executable, ['-framework', 'EventKit',
      '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', join(temporary, 'Info.plist'),
      join(temporary, 'main.swift'), ...helpers.map(name => join(temporary, name))])
    await signAndCopyHelper(app, join(directory, 'Alcor Apple Sync.app'))
  } finally { await rm(temporary, { recursive: true, force: true }) }
}
