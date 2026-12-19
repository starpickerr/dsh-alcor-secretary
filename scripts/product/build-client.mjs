import './require-macos.mjs'
import './embed-apple.mjs'
import { bundleSecretary } from './bundle-secretary.mjs'
import { verifyNativeUi } from './build-native-ui.mjs'
import './build-confirmation.mjs'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
await verifyNativeUi()
const directory = resolve(root, 'packages/dsh-alcor-secretary')
await mkdir(resolve(directory, 'lib'), { recursive: true })
await mkdir(resolve(root, '.local/artifacts'), { recursive: true })
await bundleSecretary(resolve(directory, 'lib'))
