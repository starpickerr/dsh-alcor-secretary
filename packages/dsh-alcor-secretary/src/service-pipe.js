// A paired Unix socket, never TCP/HTTP. The capability is used for one proof
// and per-direction key derivation only, never sent through the socket.
import { createConnection, createServer } from 'node:net'
import { chmodSync, lstatSync, mkdirSync, rmdirSync } from 'node:fs'
import { once } from 'node:events'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const MAX=400000
const failure=()=>Error('本机服务配对已失效。')
const proof=(key,kind,nonce)=>createHmac('sha256',key).update('alcor-service-v1:'+kind).update(nonce).digest()
const dirFor=(key,channel)=>'/tmp/alcor-service-'+createHash('sha256').update(channel).update(key).digest('hex').slice(0,40)

function verify(dir) {
  const parent=lstatSync(dir), file=lstatSync(dir+'/ipc')
  if (!parent.isDirectory() || !file.isSocket() || parent.uid!==process.getuid() ||
      file.uid!==process.getuid() || (parent.mode&0o077) || (file.mode&0o077)) throw failure()
}

function take(socket,n) {
  return new Promise((resolve,reject)=>{
    const done=()=>{
      socket.off('close',closed)
      socket.off('readable',read)
    }
    const closed=()=>{done();reject(failure())}
    const read=()=>{
      if (socket.destroyed || socket.readableEnded) return closed()
      const chunk=socket.read(n)
      if (!chunk) return
      done()
      if (chunk.length!==n) return reject(failure())
      resolve(chunk)
    }
    socket.once('close',closed)
    socket.on('readable',read)
    read()
  })
}

function codec(socket,secret,nonce,viewer) {
  socket.setTimeout(0) // Pairing timeout ends here. The grant owns its expiry.
  const incoming=proof(secret,viewer?'source':'viewer',nonce)
  const outgoing=proof(secret,viewer?'viewer':'source',nonce)
  secret.fill(0)
  socket.once('close',()=>{ incoming.fill(0);outgoing.fill(0) })
  let tx=0,rx=0
  function iv(sequence) {
    // Implicit counters: a repeated, missing or reordered packet will not authenticate.
    const bytes=Buffer.alloc(12)
    bytes.writeBigUInt64BE(BigInt(sequence),4)
    return bytes
  }
  return {
    write(data) {
      if (socket.destroyed || socket.writableLength>MAX) throw failure()
      const cipher=createCipheriv('aes-256-gcm',outgoing,iv(tx++))
      const packet=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()])
      if (packet.length>MAX) throw failure()
      const size=Buffer.alloc(4)
      size.writeUInt32BE(packet.length)
      socket.write(Buffer.concat([size,packet]))
    },
    async read() {
      const n=(await take(socket,4)).readUInt32BE(0)
      if (n<16 || n>MAX) throw failure()
      const packet=await take(socket,n)
      const decipher=createDecipheriv('aes-256-gcm',incoming,iv(rx++))
      decipher.setAuthTag(packet.subarray(-16))
      return JSON.parse(Buffer.concat([decipher.update(packet.subarray(0,-16)),decipher.final()]).toString())
    },
  }
}

export function pairedPipe(channel,abort) {
  let link,server,dir,key
  const attach=socket=>{
    link=socket
    socket.on('error',abort)
    socket.once('close',abort)
    socket.once('end',abort)
    socket.setTimeout(10000,abort)
  }
  return {
    close() {
      key?.fill(0)
      link?.destroy()
      if (server) {
        try {server.close()} catch {}
        try {rmdirSync(dir)} catch {}
      }
    },
    async listen(signal,accept) {
      key=randomBytes(32)
      dir=dirFor(key,channel)
      mkdirSync(dir,{mode:0o700})
      server=createServer(socket=>{
        if (link || signal.aborted) { socket.destroy();return }
        attach(socket)
        socket.setTimeout(3000)
        const nonce=randomBytes(32)
        socket.write(nonce)
        void take(socket,33).then(async response=>{
          if (response[0]!==0 || !timingSafeEqual(response.subarray(1),proof(key,channel+':read',nonce))) throw failure()
          socket.setTimeout(10000)
          await accept(codec(socket,key,nonce,false))
        }).catch(abort)
      })
      server.on('error',abort)
      server.listen(dir+'/ipc')
      await once(server,'listening',{signal})
      chmodSync(dir+'/ipc',0o600)
      verify(dir)
      return key.toString('base64url')
    },
    async connect(code) {
      key=Buffer.from(code,'base64url')
      if (key.length!==32 || key.toString('base64url')!==code) throw failure()
      dir=dirFor(key,channel)
      verify(dir)
      attach(createConnection(dir+'/ipc'))
      const nonce=await take(link,32)
      link.write(Buffer.concat([Buffer.of(0),proof(key,channel+':read',nonce)]))
      return codec(link,key,nonce,true)
    },
  }
}
