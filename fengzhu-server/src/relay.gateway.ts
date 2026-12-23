import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common'
import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { AuthService } from './auth.service'
import { DatabaseService } from './database.service'
import { EntitlementService } from './entitlement.service'
import { TrafficService } from './traffic.service'
import type { AccessClaims, AccountAccessClaims, EncryptedFrame } from './types'

// Small frames the connector sends on its own every few seconds. Counting
// them would use up a free month without the user doing anything.
const CONTROL_FRAMES = new Set(['connector.presence', 'thread.status.snapshot', 'thread.status', 'connector.offline', 'accounts.state', 'codex.usage', 'claude.usage', 'dsh.usage'])
const KNOWN_WS_FRAME_KINDS = new Set([
  ...CONTROL_FRAMES,
  'command',
  'command.control',
  'command.result',
  'file.command',
  'file.result',
  'approval.resolve',
  'approval.request',
  'approval.resolved',
  'approval.result',
  'agent.error',
  'agent.event',
  'codex.error',
  'codex.event',
  'codex.question.skipped',
  'connector.online',
  'context.compaction',
  'control.release',
  'followup.cancelled',
  'followup.failed',
  'followup.queued',
  'followup.snapshot',
  'followup.started',
  'history.sync.failed',
  'history.updated',
  'threads.updated',
  'steer.accepted',
  'steer.deferred',
  'thread.settings',
  'thread.usage',
  'accounts.progress',
  'direct.resume.offer',
  'direct.resume.ack',
  'event',
])
const MAX_CONTROL_FRAME_BYTES = 16 * 1024
const MAX_SOCKETS_PER_DEVICE = 4
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024
const MAX_CLOCK_SKEW_MS = 5 * 60_000
import { V2AuthService } from './v2-auth.service'

type AuthSocket = WebSocket & { claims?: AccessClaims; isAlive?: boolean }
type AccountSocket = WebSocket & { accountClaims?: AccountAccessClaims; isAlive?: boolean }

const DEFAULT_WS_PING_INTERVAL_MS = 30_000

export function wsTrafficCategory(kind: unknown): string {
  const clean = String(kind ?? '').replace(/[\r\n]+/g, '')
  return KNOWN_WS_FRAME_KINDS.has(clean) ? `ws.${clean}` : 'ws.other'
}

export function sanitizeEventCreatedAt(raw: unknown, now = Date.now()): number {
  return typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw)
    && raw > 0 && Math.abs(raw - now) <= MAX_CLOCK_SKEW_MS
    ? raw
    : now
}

@Injectable()
export class RelayGateway implements OnModuleDestroy {
  private wss?: WebSocketServer
  private accountWss?: WebSocketServer
  private server?: HttpServer
  private upgradeHandler?: (request: IncomingMessage, socket: Duplex, head: Buffer) => void
  private pingTimer?: NodeJS.Timeout
  private readonly sockets = new Map<string, Set<AuthSocket>>()
  private readonly accountSockets = new Map<string, Map<string, Set<AccountSocket>>>()
  constructor(private readonly auth: AuthService, private readonly v2Auth: V2AuthService,
    private readonly entitlement: EntitlementService, private readonly database: DatabaseService,
    @Optional() private readonly traffic?: TrafficService) {}

  private safeSend(socket: WebSocket, payload: string): boolean {
    if (socket.readyState !== WebSocket.OPEN) return false
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      try { socket.terminate() } catch { /* ignore */ }
      return false
    }
    try {
      socket.send(payload, () => { /* ignore mid-write socket close errors */ })
      return true
    } catch {
      /* ignore synchronous write errors on closing socket */
      return false
    }
  }

  attach(server: HttpServer): void {
    if (this.wss) return
    this.server = server
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
    this.wss.on('error', () => { /* prevent unhandled server error from terminating relay */ })
    this.wss.on('connection', (socket: AuthSocket, request) => {
      socket.on('error', () => { /* prevent maxPayload/malformed frame error from crashing relay */ })
      if (!socket.claims) {
        try {
          const header = request.headers.authorization || ''
          if (!header.startsWith('Bearer ')) throw new Error('missing bearer')
          socket.claims = this.auth.verifyAccess(header.slice(7))
        } catch {
          socket.close(4401, 'unauthorized')
          return
        }
      }
      const id = socket.claims.deviceId
      socket.isAlive = true
      const set = this.sockets.get(id) || new Set<AuthSocket>()
      while (set.size >= MAX_SOCKETS_PER_DEVICE) {
        const oldest = set.values().next().value
        if (!oldest) break
        set.delete(oldest)
        try { oldest.terminate() } catch { /* ignore */ }
      }
      set.add(socket); this.sockets.set(id, set)
      socket.on('pong', () => { socket.isAlive = true })
      socket.on('message', (raw) => { socket.isAlive = true; this.handle(socket, raw.toString()) })
      socket.on('close', () => {
        set.delete(socket)
        if (!set.size && this.sockets.get(id) === set) this.sockets.delete(id)
      })
      this.safeSend(socket, JSON.stringify({ type: 'ready', deviceId: id, protocolVersion: 1,
        latestSequence: this.database.latestEventSequence() }))
    })
    this.accountWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 })
    this.accountWss.on('error', () => { /* prevent unhandled server error from terminating relay */ })
    this.accountWss.on('connection', (socket: AccountSocket, request) => {
      socket.on('error', () => { /* prevent maxPayload/malformed frame error from crashing relay */ })
      if (!socket.accountClaims) {
        try {
          const header = request.headers.authorization || ''
          if (!header.startsWith('Bearer ')) throw new Error('missing bearer')
          socket.accountClaims = this.v2Auth.verify(header.slice(7))
        } catch {
          socket.close(4401, 'unauthorized'); return
        }
      }
      const claims = socket.accountClaims
      socket.isAlive = true
      this.database.touchAccountDevice(claims.sub, claims.deviceId)
      const devices = this.accountSockets.get(claims.sub) || new Map<string, Set<AccountSocket>>()
      const peers = devices.get(claims.deviceId) || new Set<AccountSocket>()
      while (peers.size >= MAX_SOCKETS_PER_DEVICE) {
        const oldest = peers.values().next().value
        if (!oldest) break
        peers.delete(oldest)
        try { oldest.terminate() } catch { /* ignore */ }
      }
      peers.add(socket); devices.set(claims.deviceId, peers); this.accountSockets.set(claims.sub, devices)
      socket.on('pong', () => { socket.isAlive = true })
      socket.on('message', (raw) => { socket.isAlive = true; this.handleAccount(socket, raw.toString()) })
      socket.on('close', () => {
        peers.delete(socket)
        if (!peers.size && devices.get(claims.deviceId) === peers) devices.delete(claims.deviceId)
        if (!devices.size && this.accountSockets.get(claims.sub) === devices) this.accountSockets.delete(claims.sub)
      })
      this.safeSend(socket, JSON.stringify({ type: 'ready', accountId: claims.sub, deviceId: claims.deviceId, protocolVersion: 2,
        latestSequence: this.database.latestAccountEventSequence(claims.sub), entitlement: this.entitlement.forAccount(claims.sub) }))
    })
    this.upgradeHandler = (request, socket, head) => {
      socket.on('error', () => { /* prevent unhandled socket error before upgrade */ })
      let path: string
      try { path = new URL(request.url || '/', 'http://localhost').pathname } catch { socket.destroy(); return }
      if (path !== '/bridge/ws' && path !== '/bridge/v2/ws') { socket.destroy(); return }
      const rejectUnauthorized = () => {
        try { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n') } catch { /* ignore */ }
        socket.destroy()
      }
      const header = request.headers.authorization || ''
      if (!header.startsWith('Bearer ')) { rejectUnauthorized(); return }
      const token = header.slice(7)
      if (path === '/bridge/ws') {
        let claims: AccessClaims
        try { claims = this.auth.verifyAccess(token) } catch { rejectUnauthorized(); return }
        this.wss!.handleUpgrade(request, socket, head, (webSocket) => {
          ;(webSocket as AuthSocket).claims = claims
          this.wss!.emit('connection', webSocket, request)
        })
      } else {
        let accountClaims: AccountAccessClaims
        try { accountClaims = this.v2Auth.verify(token) } catch { rejectUnauthorized(); return }
        this.accountWss!.handleUpgrade(request, socket, head, (webSocket) => {
          ;(webSocket as AccountSocket).accountClaims = accountClaims
          this.accountWss!.emit('connection', webSocket, request)
        })
      }
    }
    this.server.on('upgrade', this.upgradeHandler)
    const pingMs = Math.max(1_000, Number(process.env.KH_LINK_WS_PING_MS) || DEFAULT_WS_PING_INTERVAL_MS)
    this.pingTimer = setInterval(() => this.sweepHalfOpenSockets(), pingMs)
    this.pingTimer.unref?.()
  }

  /**
   * Reap half-open sockets that stopped answering WebSocket pings (common after
   * mobile cellular/Wi-Fi switches or NAT timeouts) so dead sockets neither
   * keep devices falsely online nor multiply traffic quota charges.
   */
  sweepHalfOpenSockets(): number {
    let reaped = 0
    const probe = (socket: AuthSocket | AccountSocket): boolean => {
      if (socket.readyState !== WebSocket.OPEN) return false
      if (socket.isAlive === false) {
        reaped++
        try { socket.terminate() } catch { /* ignore */ }
        return false
      }
      socket.isAlive = false
      try { socket.ping() } catch { /* ignore */ }
      return true
    }
    for (const [id, peers] of [...this.sockets]) {
      for (const socket of [...peers]) if (!probe(socket)) peers.delete(socket)
      if (!peers.size && this.sockets.get(id) === peers) this.sockets.delete(id)
    }
    for (const [accountId, devices] of [...this.accountSockets]) {
      for (const [deviceId, peers] of [...devices]) {
        for (const socket of [...peers]) if (!probe(socket)) peers.delete(socket)
        if (!peers.size && devices.get(deviceId) === peers) devices.delete(deviceId)
      }
      if (!devices.size && this.accountSockets.get(accountId) === devices) this.accountSockets.delete(accountId)
    }
    return reaped
  }

  onModuleDestroy(): void {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = undefined }
    if (this.server && this.upgradeHandler) this.server.off('upgrade', this.upgradeHandler)
    for (const peers of this.sockets.values()) for (const socket of peers) socket.terminate()
    for (const devices of this.accountSockets.values()) for (const peers of devices.values()) for (const socket of peers) socket.terminate()
    this.wss?.close(); this.accountWss?.close()
  }

  accountDeviceOnline(accountId: string, deviceId: string): boolean {
    return [...(this.accountSockets.get(accountId)?.get(deviceId) || [])].some(socket => socket.readyState === WebSocket.OPEN)
  }

  accountOnlineCount(accountId?: string): number {
    return [...this.accountSockets].filter(([id]) => !accountId || id === accountId)
      .reduce((sum, [id, devices]) => sum + [...devices.keys()].filter(deviceId => this.accountDeviceOnline(id, deviceId)).length, 0)
  }

  onlineConnectorCount(): number {
    let count = 0
    for (const devices of this.accountSockets.values()) for (const peers of devices.values())
      if ([...peers].some(socket => socket.readyState === WebSocket.OPEN && ['connector', 'desktop'].includes(socket.accountClaims?.type || ''))) count++
    return count
  }

  disconnectAccount(accountId: string, deviceId?: string): void {
    const devices = this.accountSockets.get(accountId)
    if (devices) for (const [id, peers] of devices) if (!deviceId || id === deviceId)
      for (const socket of peers) socket.close(4401, 'Account or device revoked')
  }

  disconnectLegacy(deviceId: string): void {
    const peers = this.sockets.get(deviceId)
    if (peers) for (const socket of peers) socket.close(4401, 'Device revoked')
  }

  private handle(socket: AuthSocket, raw: string): void {
    try {
      const frame = JSON.parse(raw) as EncryptedFrame
      if (!frame || typeof frame !== 'object' || typeof frame.id !== 'string' || !frame.id ||
        typeof frame.kind !== 'string' || !frame.kind || typeof frame.nonce !== 'string' || !frame.nonce ||
        typeof frame.ciphertext !== 'string' || !frame.ciphertext) throw new Error('invalid frame')
      const sourceDeviceId = socket.claims!.deviceId
      const device = this.database.getDevice(sourceDeviceId)
      if (!device || device.revokedAt) {
        socket.close(4401, 'Device revoked')
        return
      }
      const createdAt = sanitizeEventCreatedAt(frame.createdAt)
      const ephemeral = frame.kind === 'file.command' || frame.kind === 'file.result' ||
        frame.kind === 'thread.status.snapshot' || frame.kind === 'connector.presence'
      const sequence = ephemeral ? 0 : this.database.appendEvent({ ...frame, createdAt }, sourceDeviceId)
      const outgoing = JSON.stringify({ ...frame, sourceDeviceId, sequence, createdAt })
      for (const [deviceId, peers] of this.sockets) {
        if (deviceId === sourceDeviceId) continue
        if (frame.targetDeviceId && frame.targetDeviceId !== deviceId) continue
        for (const peer of peers) this.safeSend(peer, outgoing)
      }
      this.safeSend(socket, JSON.stringify({ type: 'ack', id: frame.id, sequence }))
    } catch (error) {
      this.safeSend(socket, JSON.stringify({ type: 'error', message: error instanceof Error ? error.message : 'invalid frame' }))
    }
  }

  private handleAccount(socket: AccountSocket, raw: string): void {
    try {
      const frame = JSON.parse(raw) as EncryptedFrame
      if (!frame || typeof frame !== 'object' || typeof frame.id !== 'string' || !frame.id ||
        typeof frame.kind !== 'string' || !frame.kind || typeof frame.nonce !== 'string' || !frame.nonce ||
        typeof frame.ciphertext !== 'string' || !frame.ciphertext) throw new Error('invalid frame')
      const claims = socket.accountClaims!
      const account = this.database.getAccount(claims.sub)
      const device = this.database.getAccountDevice(claims.sub, claims.deviceId)
      if (!account || account.disabledAt || this.database.isAccountBanned(claims.sub) || !device || device.revokedAt) {
        socket.close(4401, 'Account or device revoked'); return
      }
      const now = Date.now()
      if (device.lastSeenAt < now - 60000) this.database.touchAccountDevice(claims.sub, claims.deviceId)
      const remoteWrite = claims.type !== 'connector' && ['command', 'command.control', 'file.command', 'approval.resolve'].includes(frame.kind)
      const entitlement = remoteWrite ? this.entitlement.forAccount(claims.sub) : null
      if (entitlement && !entitlement.canWrite) {
        this.safeSend(socket, JSON.stringify({ type: 'error', code: 'membership_read_only', id: frame.id, message: this.entitlement.readOnlyMessage(entitlement) })); return
      }
      const createdAt = sanitizeEventCreatedAt(frame.createdAt, now)
      const ephemeral = frame.kind === 'file.command' || frame.kind === 'file.result' ||
        frame.kind === 'thread.status.snapshot' || frame.kind === 'connector.presence'
      const sequence = ephemeral ? 0 : this.database.appendAccountEvent(claims.sub, { ...frame, createdAt }, claims.deviceId)
      const outgoing = JSON.stringify({ ...frame, sourceDeviceId: claims.deviceId, sequence, createdAt })
      const devices = this.accountSockets.get(claims.sub) || new Map()
      let delivered = 0
      const receivers: Array<[string, number]> = []
      // A connector only acts on what phones and desktops send (commands,
      // approvals); another connector's history, status and results are
      // useless to it, and with several computers on one account forwarding
      // them used a large share of the account's traffic (2026-11-14).
      const fromConnector = claims.type === 'connector'
      for (const [deviceId, peers] of devices) {
        if (deviceId === claims.deviceId || (frame.targetDeviceId && frame.targetDeviceId !== deviceId)) continue
        const targetDevice = this.database.getAccountDevice(claims.sub, deviceId)
        if (!targetDevice || targetDevice.revokedAt) {
          for (const peer of peers) peer.close(4401, 'Account or device revoked')
          continue
        }
        let copies = 0
        for (const peer of peers) {
          if (peer.readyState !== WebSocket.OPEN || (fromConnector && peer.accountClaims?.type === 'connector')) continue
          if (this.safeSend(peer, outgoing)) copies++
        }
        if (copies) { receivers.push([deviceId, copies]); delivered += copies }
      }
      // Content counts toward the month (what came in and what went out);
      // small presence and status heartbeats do not.
      const rawBytes = Buffer.byteLength(raw)
      const exemptControl = CONTROL_FRAMES.has(frame.kind) && rawBytes <= MAX_CONTROL_FRAME_BYTES
      if (!exemptControl && this.traffic) {
        const size = Buffer.byteLength(outgoing)
        this.traffic.add(claims.sub, rawBytes + size * delivered)
        this.traffic.addDevice(claims.sub, claims.deviceId, rawBytes, 0)
        for (const [deviceId, copies] of receivers) this.traffic.addDevice(claims.sub, deviceId, 0, size * copies)
        this.traffic.addCategory(claims.sub, wsTrafficCategory(frame.kind), rawBytes, size * delivered)
      }
      this.safeSend(socket, JSON.stringify({ type: 'ack', id: frame.id, sequence }))
    } catch (error) {
      this.safeSend(socket, JSON.stringify({ type: 'error', message: error instanceof Error ? error.message : 'invalid frame' }))
    }
  }
}
