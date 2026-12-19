// TLS is restricted to an explicitly selected interface address. Iroh owns WAN path discovery.
import { createPrivateKey, createPublicKey, KeyObject, sign, verify, webcrypto } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isIP } from 'node:net'
import { createServer, connect } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const MAX_BYTES = 8 * 1024 * 1024
const MAX_ACTIVE = 16
const TIMEOUT = 30000
export const knowledgeHistoryBlocked = '知识库有已删除或尚未就绪的历史内容，已暂停相关续传。'
import { development } from './dev-policy.js'
const ALPN = development ? 'alcor-peer-dev/1' : 'alcor-peer/1'
const PREFIX = development ? 'alcor-peer-dev1.' : 'alcor-peer1.'
const CHUNK = 32 * 1024
const DIRECT_PATH_GRACE = 2000

function concreteIP(ip) {
  return typeof ip === 'string' && !ip.includes('%') && isIP(ip) && ip !== '0.0.0.0' && ip !== '::'
}

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535
}

function relayUrl(value) {
  if (!value) return null
  if (typeof value !== 'string' || value.length > 512) throw new Error('无效中继地址。')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('中继必须使用 HTTPS 服务地址。')
  }
  return url.href
}

function socketAddress(host, port) {
  return isIP(host) === 6 ? '[' + host + ']:' + port : host + ':' + port
}

function validSocket(value) {
  if (typeof value !== 'string') return false
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(value)
  return Boolean(match && concreteIP(match[1] || match[2]) && validPort(Number(match[3])))
}

function decode(address) {
  if (typeof address !== 'string' || address.length > 8192 || !address.startsWith(PREFIX)) throw new Error('无效设备地址。')
  const encoded = address.slice(PREFIX.length)
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('无效设备地址。')
  const raw = Buffer.from(encoded, 'base64url')
  if (raw.toString('base64url') !== encoded) throw new Error('无效设备地址。')
  const data = JSON.parse(raw.toString())
  if (!data || Object.keys(data).sort().join(',') !== 'direct,host,id,port,relay'
      || typeof data.id !== 'string' || !/^[a-f0-9]{64}$/.test(data.id)
      || !Array.isArray(data.direct) || data.direct.length > 16
      || !(data.host === null && data.port === null && !data.direct.length
        || concreteIP(data.host) && validPort(data.port))
      || !data.direct.every(validSocket) || (data.relay !== null && typeof data.relay !== 'string')) {
    throw new Error('无效设备地址。')
  }
  data.relay = relayUrl(data.relay)
  return data
}

function ticket(id, host, port, direct, relay) {
  return PREFIX + Buffer.from(JSON.stringify({ id, host, port, direct, relay })).toString('base64url')
}

export const addressId = address => decode(address).id
export const addressHasRelay = address => Boolean(decode(address).relay)
export function addressHasRoute(address) {
  const { host, relay } = decode(address)
  return Boolean(host || relay)
}

function frame(value) {
  const payload = Buffer.from(JSON.stringify(value))
  if (!payload.length || payload.length > MAX_BYTES) throw new Error('同步消息过大。')
  const size = Buffer.alloc(4)
  size.writeUInt32BE(payload.length)
  return Buffer.concat([size, payload])
}

function checkSize(size) {
  if (!size || size > MAX_BYTES) throw new Error('无效同步消息长度。')
}

async function reply(handle, id, request) {
  try { return { ok: true, body: await handle(id, request) } }
  catch (error) { return error?.message === knowledgeHistoryBlocked ? { ok: false, code: 'KNOWLEDGE_HISTORY_BLOCKED' } : { ok: false } }
}

function unpack(packet) {
  if (packet?.ok === false && packet.code === 'KNOWLEDGE_HISTORY_BLOCKED') throw new Error(knowledgeHistoryBlocked)
  if (!packet || packet.ok !== true || !Object.hasOwn(packet, 'body')) throw new Error('对端拒绝了同步请求。')
  return packet.body
}

function publicId(publicKey) {
  if (publicKey?.asymmetricKeyType !== 'ed25519') throw new Error('对端未提供设备身份证明。')
  return Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex')
}

// UUID-derived private X.509 extension: DER OCTET STRING(device Ed25519 key || signature).
const deviceBindingOid = '2.25.264409681730234074578055364618113043731'
const tlsKeyContext = Buffer.from('alcor-peer/tls-p256/device-binding/v1\0')

async function tlsCredentials(seed) {
  await import('reflect-metadata')
  const { Extension, X509Certificate, X509CertificateGenerator } = await import('@peculiar/x509')
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed])
  const deviceKey = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
  const id = publicId(createPublicKey(deviceKey))

  // Electron's BoringSSL supports P-256, not Ed25519, for mutual TLS certificate authentication.
  const keys = await webcrypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign', 'verify'])
  const spki = Buffer.from(await webcrypto.subtle.exportKey('spki', keys.publicKey))
  const signature = sign(null, Buffer.concat([tlsKeyContext, spki]), deviceKey)
  const extension = new Extension(deviceBindingOid, false, Buffer.concat([Buffer.from([4, 96]), Buffer.from(id, 'hex'), signature]))
  const cert = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=Alcor peer', keys, signingAlgorithm: {name:'ECDSA', hash:'SHA-256'}, extensions:[extension],
  }, webcrypto)

  function peerId(socket) {
    if (socket.alpnProtocol !== ALPN) throw new Error('不支持的同步协议。')
    const peerCert = socket.getPeerX509Certificate()
    const key = peerCert?.publicKey
    if (!key || key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1'
        || peerCert.raw.length > 16384) throw new Error('对端未提供有效的设备证书。')
    const attestations = new X509Certificate(peerCert.raw).extensions.filter(e => e.type === deviceBindingOid)
    const binding = attestations.length === 1 && Buffer.from(attestations[0].value)
    if (!binding || binding.length !== 98 || binding[0] !== 4 || binding[1] !== 96) throw new Error('对端缺少设备身份签名。')
    const rawId = binding.subarray(2, 34)
    const device = createPublicKey({key: Buffer.concat([Buffer.from('302a300506032b6570032100','hex'), rawId]), type:'spki', format:'der'})
    const signedKey = Buffer.concat([tlsKeyContext, key.export({type:'spki', format:'der'})])
    if (!verify(null, signedKey, device, binding.subarray(34))) throw new Error('设备身份签名不匹配。')
    return rawId.toString('hex')
  }

  return { id, peerId, options: {
    key: KeyObject.from(keys.privateKey).export({type:'pkcs8', format:'pem'}), cert: cert.toString('pem'),
    minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ALPNProtocols: [ALPN],
    // TLS verifies possession of the session key; peerId authenticates its application identity.
    rejectUnauthorized: false,
  } }
}

async function readSocket(socket) {
  const parts = []
  let size = 0
  let header = Buffer.alloc(0)
  let want
  for await (let chunk of socket.iterator({ destroyOnReturn: false })) {
    if (want === undefined) {
      const take = Math.min(4 - header.length, chunk.length)
      header = Buffer.concat([header, chunk.subarray(0, take)])
      chunk = chunk.subarray(take)
      if (header.length < 4) continue
      want = header.readUInt32BE()
      checkSize(want)
    }
    size += chunk.length
    if (size > want) throw new Error('同步消息超出声明长度。')
    parts.push(chunk)
    if (size === want) return JSON.parse(Buffer.concat(parts).toString())
  }
  throw new Error('同步连接提前关闭。')
}

async function directNetwork({ seed, host, port, handle }) {
  const { id, peerId, options } = await tlsCredentials(seed)
  const inbound = new Set(), outbound = new Set()
  const shutdown = new AbortController()
  let closed = false
  function track(sockets, socket) {
    sockets.add(socket)
    const timer = setTimeout(() => socket.destroy(new Error('同步连接超时。')), TIMEOUT)
    socket.on('error', () => {})
    socket.once('close', () => { clearTimeout(timer); sockets.delete(socket) })
  }
  const server = createServer({ ...options, requestCert: true, handshakeTimeout: 6_000 }, async socket => {
    try {
      const sender = peerId(socket)
      const request = await readSocket(socket)
      if (closed || socket.destroyed) return
      socket.end(frame(await reply(handle, sender, request)))
    } catch { socket.destroy() }
  })
  server.maxConnections = MAX_ACTIVE
  server.on('connection', socket => track(inbound, socket))
  server.listen({ host, port, ipv6Only: isIP(host) === 6 })
  await once(server, 'listening')
  const bound = server.address()
  return {
    id, address: () => ticket(id, host, bound.port, [], null),
    async request(address, message) {
      const remote = decode(address)
      if (closed || outbound.size >= MAX_ACTIVE || isIP(remote.host) !== isIP(host)) throw new Error('当前网络不能连接该设备地址。')
      const data = frame(message)
      const socket = connect({ ...options, host: remote.host, port: remote.port, localAddress: host, family: isIP(host) })
      track(outbound, socket)
      try {
        await once(socket, 'secureConnect', { signal: shutdown.signal })
        if (peerId(socket) !== remote.id) throw new Error('对端设备公钥不匹配。')
        socket.write(data)
        return { body: unpack(await readSocket(socket)), route: 'network' }
      } finally { socket.destroy() }
    },
    async close() {
      if (closed) return
      closed = true
      shutdown.abort()
      const done = new Promise(resolve => server.close(resolve))
      for (const socket of [...inbound, ...outbound]) socket.destroy()
      await done
    },
  }
}

async function sendQuic(stream, data) {
  for (let i = 0; i < data.length; i += CHUNK) {
    await stream.writeAll(Array.from(data.subarray(i, i + CHUNK)))
  }
  await stream.finish()
}

async function readQuic(stream) {
  const size = Buffer.from(await stream.readExact(4)).readUInt32BE()
  checkSize(size)
  const bytes = Buffer.alloc(size)
  for (let i = 0; i < size; i += CHUNK) {
    Buffer.from(await stream.readExact(Math.min(CHUNK, size - i))).copy(bytes, i)
  }
  return JSON.parse(bytes.toString())
}

function quicRoute(connection) {
  const selected = connection.paths()?.find(path => path?.isSelected)
  return selected?.isRelay ? 'relay' : selected?.isIp ? 'direct' : 'unknown'
}

async function preferDirect(connection) {
  // Avoid a native path watcher outliving a connection while it falls back to relay.
  const until = performance.now() + DIRECT_PATH_GRACE
  while (quicRoute(connection) !== 'direct') {
    const remaining = until - performance.now()
    if (remaining <= 0) return
    await delay(Math.min(50, remaining))
  }
}

function relayBinding() {
  const binary = 'peer-iroh-darwin-arm64.node'
  const bundled = new URL('../native/' + binary, import.meta.url)
  const source = new URL('../../dsh-alcor-secretary/native/' + binary, import.meta.url)
  const file = existsSync(bundled) ? bundled : source
  if (!existsSync(file)) throw new Error('此安装包缺少仅中继组件，请安装适用于当前系统的 Alcor 安装包。')
  return createRequire(import.meta.url)(fileURLToPath(file))
}

async function irohNetwork({ seed, host, port, relay, publicRelay, handle, mode }) {
  const relayOnly = mode === 'relay'
  const { Endpoint, RelayMode, EndpointAddr, EndpointId } = relayOnly ? relayBinding() : await import('@number0/iroh')
  const custom = relayUrl(relay)
  const relayMode = custom ? RelayMode.customFromUrls([custom]) : publicRelay === true ? RelayMode.defaultMode() : RelayMode.disabled()
  const relays = new Set(relayMode.relayMap().urls().map(relayUrl))
  if (relayOnly && !relays.size) throw new Error('互联网连接需要选择中继服务。')
  const config = Endpoint.builder()
  if (!relayOnly && !custom && publicRelay === true) config.applyN0()
  else config.applyMinimal()
  config.relayMode(relayMode)
  config.secretKey(Array.from(seed))
  const alpn = Array.from(Buffer.from(ALPN))
  config.alpns([alpn])
  if (relayOnly) config.clearIpTransports()
  else config.bindAddr(socketAddress(host, port))
  const endpoint = await config.bind().catch(error => {
    // Iroh wraps macOS EADDRINUSE in a generic N-API failure.
    if (/\bos error 48\b/.test(error.message)) error.code = 'EADDRINUSE'
    throw error
  })
  const id = Buffer.from(endpoint.id().toBytes()).toString('hex')
  if (relayOnly && endpoint.boundSockets().length) {
    await endpoint.close()
    throw new Error('未能关闭直连传输，同步没有启动。')
  }
  const bound = endpoint.boundSockets().find(addr => addr.startsWith(socketAddress(host, '')))
  const boundPort = Number(bound?.slice(bound.lastIndexOf(':') + 1)) || port
  let closed = false
  const active = { inbound: 0, outbound: 0 }

  async function session(direction, connecting, use) {
    active[direction]++
    let connection, expired = false, timer
    const work = async () => {
      connection = await connecting()
      try {
        if (expired || closed) throw new Error('同步连接已关闭。')
        return await use(connection, () => !expired && !closed)
      } finally { connection.close(0n, []) }
    }
    try {
      return await Promise.race([work(), new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true
          connection?.close(1n, [])
          reject(new Error('同步连接超时。'))
        }, TIMEOUT)
      })])
    } finally { clearTimeout(timer); active[direction]-- }
  }

  async function listen() {
    while (!closed) {
      const incoming = await endpoint.acceptNext()
      if (!incoming) break
      if (active.inbound >= MAX_ACTIVE || closed) { await incoming.refuse(); continue }
      void session('inbound', async () => (await incoming.accept()).connect(), async (connection, live) => {
        const stream = await connection.acceptBi()
        const request = await readQuic(stream.recv)
        if (!live()) return
        const response = await reply(handle, Buffer.from(connection.remoteId().toBytes()).toString('hex'), request)
        await sendQuic(stream.send, frame(response))
        // Do not close the QUIC connection until the peer acknowledges delivery.
        await stream.send.stopped()
      }).catch(() => {})
    }
  }
  const listener = listen()
  listener.catch(() => {})
  return {
    id,
    relayReady: () => relays.size ? Boolean(endpoint.addr().relayUrl()) : null,
    address() {
      const addr = endpoint.addr()
      if (relayOnly) return ticket(id, null, null, [], addr.relayUrl())
      return ticket(id, host, boundPort, addr.directAddresses().filter(validSocket).slice(0, 16), addr.relayUrl())
    },
    async request(address, message) {
      const remote = decode(address)
      if (closed || active.outbound >= MAX_ACTIVE) throw new Error('同步连接暂不可用。')
      const target = EndpointId.fromBytes(Array.from(Buffer.from(remote.id, 'hex')))
      const allowedRelay = relays.has(remote.relay) ? remote.relay : relayOnly ? null : custom
      if (relayOnly && !allowedRelay) throw new Error('对方的连接地址没有可用的中继。')
      const direct = relayOnly || remote.host === null ? [] : [...new Set([socketAddress(remote.host, remote.port), ...remote.direct])]
      if (!allowedRelay && !direct.length) throw new Error('没有可用的直连地址或中继。')
      const addr = new EndpointAddr(target, allowedRelay, direct)
      const data = frame(message)
      return session('outbound', () => endpoint.connect(addr, alpn), async connection => {
        if (!target.equals(connection.remoteId())) throw new Error('对端设备公钥不匹配。')
        if (direct.length && allowedRelay) await preferDirect(connection)
        if (relayOnly && quicRoute(connection) !== 'relay') throw new Error('未建立中继连接。')
        const stream = await connection.openBi()
        await sendQuic(stream.send, data)
        return { body: unpack(await readQuic(stream.recv)), route: quicRoute(connection) }
      })
    },
    async close() { closed = true; await endpoint.close(); await listener },
  }
}

export async function openPeerNetwork(options) {
  const { seed, host, port, handle, mode } = options
  if (!Buffer.isBuffer(seed) || seed.length !== 32 || typeof handle !== 'function'
      || mode !== 'relay' && (!concreteIP(host) || !Number.isInteger(port) || port < 0 || port > 65535)) throw new Error('无效同步网络设置。')
  if (mode === 'network' && !options.relay) return directNetwork(options)
  if (mode === 'iroh' || mode === 'relay') return irohNetwork(options)
  throw new Error('未知同步网络模式。')
}
