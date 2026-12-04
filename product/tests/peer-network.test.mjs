import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { createConnection } from 'node:net'
import { networkInterfaces } from 'node:os'
import { once } from 'node:events'
import test from 'node:test'
import { openPeerNetwork, addressId } from '../../packages/dsh-alcor-organizer/src/peer-network.js'

const seed = () => randomBytes(32)
const prefix = 'alcor-peer1.'
const contents = ticket => JSON.parse(Buffer.from(ticket.slice(prefix.length), 'base64url'))
const ticketFor = obj => prefix + Buffer.from(JSON.stringify(obj)).toString('base64url')
const config = { host: '127.0.0.1', port: 0, handle: async (_id, message) => message }
const privateRelay = 'https://127.0.0.1:1/'
const body = { text: 'x'.repeat(2 * 1024 * 1024 + 3) }

test('relay-only endpoint never advertises or dials a direct address', async t => {
  const local = await openPeerNetwork({ ...config, seed: seed(), mode: 'relay', relay: privateRelay })
  t.after(() => local.close())
  assert.deepEqual(contents(local.address()), { id:local.id, host:null, port:null, direct:[], relay:null })
  const remote = await openPeerNetwork({ ...config, seed: seed(), mode: 'iroh' })
  t.after(() => remote.close())
  assert.equal(remote.relayReady(), null)
  await assert.rejects(local.request(remote.address(), {}), /中继/)
})

test('automatic reports a busy QUIC port as EADDRINUSE', async t => {
  const socket = createSocket('udp4')
  t.after(() => socket.close())
  socket.bind(0, config.host)
  await once(socket, 'listening')
  await assert.rejects(openPeerNetwork({ ...config, seed:seed(), mode:'iroh', port:socket.address().port }), {
    code:'EADDRINUSE',
  })
})

test('automatic prefers direct; relay-only and direct fallback use the configured relay', {
  skip: process.env.ALCOR_PEER_PUBLIC_TEST_RELAY !== '1', timeout:90000,
}, async t => {
  const device = async mode => {
    const peer = await openPeerNetwork({ ...config, seed:seed(), mode, publicRelay:true })
    t.after(() => peer.close())
    return peer
  }
  const a = await device('iroh'), b = await device('iroh'), relay = await device('relay')
  const deadline = Date.now() + 15000
  while ([a,b,relay].some(peer => !peer.relayReady())) {
    assert.ok(Date.now() < deadline, 'The explicitly selected public test relay did not become available.')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.deepEqual(await a.request(b.address(), { n:1 }), { body:{n:1}, route:'direct' })
  assert.deepEqual(await a.request(relay.address(), { n:2 }), { body:{n:2}, route:'relay' })
  assert.deepEqual(await relay.request(b.address(), { n:3 }), { body:{n:3}, route:'relay' })
  // A stale direct address must not prevent a reachable relay from serving the request.
  const stale = ticketFor({ ...contents(relay.address()), host:'127.0.0.1', port:1 })
  assert.deepEqual(await a.request(stale, { n:4 }), { body:{n:4}, route:'relay' })
})

for (const mode of ['network', 'iroh']) {
  test(mode + ' exchanges a bounded, authenticated multi-MiB RPC', {timeout: 30000}, async t => {
    const cfg = { ...config, mode, ...(mode === 'iroh' && { relay: privateRelay }) }
    const a = await openPeerNetwork({ ...cfg, seed: seed() })
    t.after(() => a.close())
    const b = await openPeerNetwork({ ...cfg, seed: seed(), handle: async (sender, data) => {
      assert.equal(sender, a.id)
      return data
    } })
    t.after(() => b.close())
    assert.equal(addressId(b.address()), b.id)
    if (mode === 'iroh') {
      assert.equal(b.relayReady(), false)
      assert.equal(contents(b.address()).relay, null)
    }
    const received = await a.request(b.address(), body)
    assert.equal(received.route, mode === 'network' ? 'network' : 'direct')
    assert.equal(received.body.text, body.text)
    await assert.rejects(a.request(b.address(), { s: 'x'.repeat(8 * 1024 * 1024) }))
  })
}

test('direct mode pins the peer public key, binds one IP and closes pending requests', async () => {
  let calls = 0
  const key = seed()
  const local = await openPeerNetwork({ ...config, seed: key, mode: 'network' })
  const remote = await openPeerNetwork({ ...config, seed: seed(), mode: 'network', handle: async () => { calls++; return 1 } })
  try {
    const address = contents(remote.address())
    await assert.rejects(local.request(ticketFor({ ...address, id: local.id }), { private: 'not sent' }), /公钥不匹配/)
    assert.equal(calls, 0)
    const other = Object.values(networkInterfaces()).flat().find(v => v && v.family === 'IPv4' && !v.internal)
    if (other) {
      const socket = createConnection({ host: other.address, port: address.port })
      try { await assert.rejects(once(socket, 'connect')) } finally { socket.destroy() }
    }
    const { port } = contents(local.address())
    await local.close()
    const quic = await openPeerNetwork({ ...config, port, seed: key, mode: 'iroh', relay: privateRelay })
    try { assert.equal(addressId(quic.address()), local.id) } finally { await quic.close() }
    await assert.rejects(local.request(remote.address(), {}), /不能连接/)
  } finally { await local.close(); await remote.close() }
})

test('TLS identity survives a fresh P-256 certificate without a new device key', async t => {
  const device = seed()
  const local = await openPeerNetwork({ ...config, mode:'network', seed:seed() })
  t.after(() => local.close())
  const first = await openPeerNetwork({ ...config, mode:'network', seed:device })
  const address = first.address()
  const port = contents(address).port
  assert.equal((await local.request(address, {n:1})).body.n, 1)
  await first.close()
  const restarted = await openPeerNetwork({ ...config, mode:'network', seed:device, port })
  t.after(() => restarted.close())
  assert.equal(restarted.address(), address)
  assert.equal((await local.request(address, {n:2})).body.n, 2)
})

test('rejects unbounded or malformed tickets, wildcard binds and unsupported relay schemes', async () => {
  const address = { host: '127.0.0.1', port: 42, id: 'ab'.repeat(32), direct: [], relay: null }
  for (const patch of [{ port: -1 }, { direct: ['localhost:42'] }, { relay: 'http://peer.test/' }, { host: '0.0.0.0' }, { extra: 'field' }]) {
    assert.throws(() => addressId(ticketFor({ ...address, ...patch })))
  }
  assert.throws(() => addressId(prefix + 'x'.repeat(9000)))
  await assert.rejects(openPeerNetwork({ ...config, host: '::', seed: seed(), mode: 'network' }))
})
