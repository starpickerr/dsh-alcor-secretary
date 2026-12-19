import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'

export async function assertPrivatePermissions(filename, mode) {
  assert.equal((await stat(filename)).mode & 0o777, mode)
}
