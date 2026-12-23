import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutionContext } from '@nestjs/common'
import type { NextFunction, Request, Response as ExpressResponse } from 'express'
import Database from 'better-sqlite3'
import { WebSocket } from 'ws'
import { AdminController } from '../src/admin.controller'
import { AdminGuard, adminSignature } from '../src/admin.guard'
import { AuthController } from '../src/auth.controller'
import { AuthService } from '../src/auth.service'
import { BillingController, billingPayload, type BillingInput } from '../src/billing.controller'
import { DatabaseService } from '../src/database.service'
import { EntitlementService } from '../src/entitlement.service'
import { HistoryController } from '../src/history.controller'
import { KhQuantIdentityService } from '../src/khquant-identity.service'
import { PairingService } from '../src/pairing.service'
import { createRateLimitMiddleware, v2RateLimitRules } from '../src/rate-limit.middleware'
import { RelayGateway, sanitizeEventCreatedAt, wsTrafficCategory } from '../src/relay.gateway'
import { measureStorage, StorageStatsCache } from '../src/storage-stats'
import { createTrafficMiddleware, trafficCategory } from '../src/traffic.middleware'
import { TrafficService, trafficDay } from '../src/traffic.service'
import { V2AuthService } from '../src/v2-auth.service'
import { V2EventController } from '../src/v2-event.controller'
import { V2HistoryController } from '../src/v2-history.controller'
import { KEY_PENDING, V2SessionController } from '../src/v2-session.controller'
import type { V2Request } from '../src/v2-auth.guard'
import type { AuthRequest } from '../src/auth.guard'
import type { EncryptedFrame } from '../src/types'

function signToken(claims: unknown, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const sig = createHmac('sha256', key).update(body).digest('base64url')
  return `${body}.${sig}`
}

function makeMockRes() {
  const headers = new Map<string, string>()
  const result = { statusCode: 200, body: undefined as unknown, headers }
  const response = {
    setHeader(name: string, value: string) { headers.set(name, value); return response },
    status(code: number) { result.statusCode = code; return response },
    json(body: unknown) { result.body = body; return response },
  } as unknown as ExpressResponse
  return { response, result }
}

describe('Round-2 server & ops deep audit regressions', () => {
  let directory: string
  let savedEnv: NodeJS.ProcessEnv
  let database: DatabaseService
  const signingKey = Buffer.alloc(32, 9)

  beforeEach(() => {
    savedEnv = { ...process.env }
    directory = mkdtempSync(join(tmpdir(), 'khlink-r2-'))
    process.env.SQLITE_PATH = join(directory, 'bridge.db')
    process.env.TOKEN_SIGNING_KEY = signingKey.toString('base64')
    process.env.FENGZHU_ADMIN_PASSWORD = 'super-strong-test-password-1234'
    process.env.KH_LINK_ADMIN_SECRET = 'administration-test-secret-32-characters'
    process.env.KH_LINK_BILLING_SITE_SECRET = 'billing-site-test-secret-32-characters'
    process.env.KH_LINK_BILLING_WEBHOOK_SECRET = 'billing-webhook-test-secret-32-chars'
    delete process.env.KH_LINK_ADMIN_SECRET_FILE
    delete process.env.KH_LINK_BILLING_SITE_SECRET_FILE
    delete process.env.KH_LINK_BILLING_WEBHOOK_SECRET_FILE
    delete process.env.KH_LINK_ADMIN_ALLOWED_IPS
    delete process.env.KH_LINK_TRUSTED_PROXIES
    delete process.env.KH_LINK_FREE_MONTHLY_BYTES
    database = new DatabaseService()
    database.onModuleInit()
  })

  afterEach(() => {
    database.onModuleDestroy()
    process.env = savedEnv
    rmSync(directory, { recursive: true, force: true })
  })

  describe('[S-1] AuthService.verifyAccess token isolation and validation', () => {
    it('rejects v2 tokens, extra dot segments, malformed JSON, and invalid claim shapes', () => {
      const auth = new AuthService(database)
      auth.onModuleInit()
      database.upsertDevice({ id: 'shared-dev', name: 'Dev', type: 'connector' })

      const accountId = database.upsertAccount({ subject: '101', displayName: 'User', disabled: false })
      database.upsertAccountDevice({ accountId, id: 'shared-dev', name: 'Dev', type: 'connector' })
      const v2Auth = new V2AuthService(database)
      const v2Session = v2Auth.issue(accountId, 'shared-dev', 'connector') as { accessToken: string }

      // Valid v2 token MUST NOT authenticate against v1 AuthService.verifyAccess
      expect(() => auth.verifyAccess(v2Session.accessToken)).toThrow('Malformed token')

      // Valid v1 token still succeeds
      const v1Token = signToken({ sub: 'admin', deviceId: 'shared-dev', type: 'connector', exp: Date.now() + 60_000 }, signingKey)
      expect(auth.verifyAccess(v1Token)).toMatchObject({ sub: 'admin', deviceId: 'shared-dev', type: 'connector' })

      // Extra dot segment rejected
      expect(() => auth.verifyAccess(`${v1Token}.extra`)).toThrow('Malformed token')

      // Non-JSON payload signed with valid key throws UnauthorizedException (not SyntaxError)
      const badBody = Buffer.from('{not-json').toString('base64url')
      const badSig = createHmac('sha256', signingKey).update(badBody).digest('base64url')
      expect(() => auth.verifyAccess(`${badBody}.${badSig}`)).toThrow('Malformed token')

      // Wrong sub / version / type / non-finite exp all rejected
      expect(() => auth.verifyAccess(signToken({ sub: 'user-1', deviceId: 'shared-dev', type: 'connector', exp: Date.now() + 60_000 }, signingKey))).toThrow('Malformed token')
      expect(() => auth.verifyAccess(signToken({ sub: 'admin', deviceId: 'shared-dev', type: 'connector', exp: Date.now() + 60_000, version: 2 }, signingKey))).toThrow('Malformed token')
      expect(() => auth.verifyAccess(signToken({ sub: 'admin', deviceId: 'shared-dev', type: 'evil', exp: Date.now() + 60_000 }, signingKey))).toThrow('Malformed token')
      expect(() => auth.verifyAccess(signToken({ sub: 'admin', deviceId: 'shared-dev', type: 'connector', exp: null }, signingKey))).toThrow('Malformed token')
    })
  })

  describe('[S-2 & S-11] Rate limit normalization, caps, trusted proxies, and traffic case-insensitivity', () => {
    it('normalizes mixed-case paths, bounds bucket cardinality, and enforces per-IP poll limit across random IDs', () => {
      const middleware = createRateLimitMiddleware(v2RateLimitRules, { maxBuckets: 300 })
      const next = jest.fn() as unknown as NextFunction

      // Mixed-case & trailing slash hit the same v2-oauth-complete bucket (limit 10)
      for (let i = 0; i < 10; i++) {
        const path = i % 2 === 0 ? '/API/V2/Session/OAuth/Complete/' : '/api/v2/session/oauth/complete'
        const req = { path, method: 'POST', headers: {}, socket: { remoteAddress: '203.0.113.10' } } as unknown as Request
        const { response, result } = makeMockRes()
        middleware(req, response, next)
        expect(result.statusCode).toBe(200)
      }
      const blocked = makeMockRes()
      middleware({ path: '/Api/V2/Session/Oauth/Complete', method: 'POST', headers: {}, socket: { remoteAddress: '203.0.113.10' } } as unknown as Request, blocked.response, next)
      expect(blocked.result.statusCode).toBe(429)

      // Pairing poll cycling distinct random IDs trips the per-IP rule (240/min)
      for (let i = 0; i < 240; i++) {
        const longId = `pair-${i}-${'x'.repeat(120)}`
        const req = { path: `/API/V2/Pairing/${longId}/Poll/`, method: 'POST', headers: {}, socket: { remoteAddress: '203.0.113.20' } } as unknown as Request
        const { response, result } = makeMockRes()
        middleware(req, response, next)
        expect(result.statusCode).toBe(200)
      }
      const pollBlocked = makeMockRes()
      middleware({ path: '/api/v2/pairing/another-id/poll', method: 'POST', headers: {}, socket: { remoteAddress: '203.0.113.20' } } as unknown as Request, pollBlocked.response, next)
      expect(pollBlocked.result.statusCode).toBe(429)
    })

    it('evicts oldest buckets when maxBuckets is reached', () => {
      const middleware = createRateLimitMiddleware([
        { name: 'cap-test', method: 'POST', matches: (p) => p === '/api/v2/test', limit: 1, windowMs: 60_000 },
      ], { maxBuckets: 2 })
      const next = jest.fn() as unknown as NextFunction
      const hit = (ip: string) => {
        const res = makeMockRes()
        middleware({ path: '/api/v2/test', method: 'POST', headers: {}, socket: { remoteAddress: ip } } as unknown as Request, res.response, next)
        return res.result.statusCode
      }
      expect(hit('10.0.0.1')).toBe(200)
      expect(hit('10.0.0.2')).toBe(200)
      // Third distinct IP evicts oldest (10.0.0.1), keeping map bounded at 2
      expect(hit('10.0.0.3')).toBe(200)
      expect(hit('10.0.0.2')).toBe(429)
      expect(hit('10.0.0.1')).toBe(200)
    })

    it('only trusts x-real-ip / x-forwarded-for (non-array) from trusted proxies in both rate limit and AdminGuard', () => {
      const middleware = createRateLimitMiddleware([
        { name: 'ip-test', method: 'POST', matches: (p) => p === '/api/v2/test', limit: 1, windowMs: 60_000 },
      ])
      const next = jest.fn() as unknown as NextFunction

      // Direct untrusted client cannot bypass rate limit by spoofing x-real-ip
      const first = makeMockRes()
      middleware({ path: '/api/v2/test', method: 'POST', headers: { 'x-real-ip': '1.1.1.1' }, socket: { remoteAddress: '198.51.100.5' } } as unknown as Request, first.response, next)
      expect(first.result.statusCode).toBe(200)
      const second = makeMockRes()
      middleware({ path: '/api/v2/test', method: 'POST', headers: { 'x-real-ip': '2.2.2.2' }, socket: { remoteAddress: '198.51.100.5' } } as unknown as Request, second.response, next)
      expect(second.result.statusCode).toBe(429)

      // Behind loopback trusted proxy, x-real-ip separates distinct clients
      const p1 = makeMockRes()
      middleware({ path: '/api/v2/test', method: 'POST', headers: { 'x-real-ip': '198.51.100.10' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request, p1.response, next)
      const p2 = makeMockRes()
      middleware({ path: '/api/v2/test', method: 'POST', headers: { 'x-real-ip': '198.51.100.11' }, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request, p2.response, next)
      expect(p1.result.statusCode).toBe(200)
      expect(p2.result.statusCode).toBe(200)

      // AdminGuard IP allowlist rejects spoofed x-real-ip from non-trusted peer and rejects array headers
      process.env.KH_LINK_ADMIN_ALLOWED_IPS = '203.0.113.50'
      const guard = new AdminGuard(database)
      const makeCtx = (remoteAddress: string, headers: Record<string, unknown>, nonce: string): ExecutionContext => {
        const ts = String(Math.floor(Date.now() / 1000))
        const path = '/api/v2/admin/query'
        const req = {
          method: 'POST',
          originalUrl: path,
          body: {},
          socket: { remoteAddress },
          headers: {
            ...headers,
            'x-khlink-timestamp': ts,
            'x-khlink-nonce': nonce,
            'x-khlink-admin-signature': adminSignature(process.env.KH_LINK_ADMIN_SECRET!, 'POST', path, ts, nonce, {}),
          },
        }
        return { switchToHttp: () => ({ getRequest: () => req }) } as ExecutionContext
      }

      // Spoofed x-real-ip from untrusted socket is rejected
      expect(() => guard.canActivate(makeCtx('198.51.100.99', { 'x-real-ip': '203.0.113.50' }, 'nonce-untrusted-peer-123456'))).toThrow(/not allowed/)
      // Array x-real-ip from loopback is ignored/rejected
      expect(() => guard.canActivate(makeCtx('127.0.0.1', { 'x-real-ip': ['203.0.113.50'] }, 'nonce-array-header-12345678'))).toThrow(/not allowed/)
      // Valid single-string x-real-ip from loopback is accepted
      expect(guard.canActivate(makeCtx('::ffff:127.0.0.1', { 'x-real-ip': '203.0.113.50' }, 'nonce-trusted-loopback-1234'))).toBe(true)
      // Custom KH_LINK_TRUSTED_PROXIES override works
      process.env.KH_LINK_TRUSTED_PROXIES = '10.99.0.2'
      expect(() => guard.canActivate(makeCtx('127.0.0.1', { 'x-real-ip': '203.0.113.50' }, 'nonce-old-loopback-12345678'))).toThrow(/not allowed/)
      expect(guard.canActivate(makeCtx('10.99.0.2', { 'x-real-ip': '203.0.113.50' }, 'nonce-custom-proxy-12345678'))).toBe(true)
    })

    it('counts mixed-case history/events routes in traffic middleware and categorizes case-insensitively', () => {
      process.env.KH_LINK_FREE_MONTHLY_BYTES = '10000'
      const traffic = new TrafficService(database)
      const account = database.upsertAccount({ subject: '201', displayName: 'Mix', disabled: false })
      expect(trafficCategory('GET', '/API/V2/History/Threads?since=5')).toBe('history.threads.read.changes')
      expect(trafficCategory('PUT', '/Api/V2/History/Threads/t1/Items')).toBe('history.items.upload')
      expect(trafficCategory('GET', '/API/V2/Events?after=0')).toBe('events.read')

      const listeners: Record<string, () => void> = {}
      const res = { statusCode: 200, locals: {}, write: () => true, end: () => res, on: (e: string, fn: () => void) => { listeners[e] = fn } }
      const req = { method: 'GET', originalUrl: '/API/V2/History/Threads?limit=10', headers: {}, accountClaims: { sub: account, deviceId: 'dev-1' } }
      createTrafficMiddleware(traffic)(req as never, res as never, () => {})
      ;(res as unknown as { end: (s: string) => void }).end('z'.repeat(250))
      listeners.finish()
      expect(traffic.usage(account).usedBytes).toBe(250)
      traffic.onModuleDestroy()
    })
  })

  describe('[S-4] Chunked measureStorage and StorageStatsCache lifecycle', () => {
    it('measureStorage produces identical totals across small rowid/sequence chunks', () => {
      const a1 = database.upsertAccount({ subject: '301', displayName: 'A1', disabled: false })
      const a2 = database.upsertAccount({ subject: '302', displayName: 'A2', disabled: false })
      database.upsertAccountThread(a1, { id: 't1', connectorId: 'c1', nonce: 'n', ciphertext: 'c', archived: false, updatedAt: 1 })
      database.upsertAccountThread(a2, { id: 't2', connectorId: 'c2', nonce: 'n', ciphertext: 'c', archived: false, updatedAt: 1 })
      database.upsertAccountItems(a1, 't1', [
        { id: 'i1', order: 1, nonce: 'n', ciphertext: 'a'.repeat(100), createdAt: 1 },
        { id: 'i2', order: 2, nonce: 'n', ciphertext: 'b'.repeat(250), createdAt: 2 },
        { id: 'i3', order: 3, nonce: 'n', ciphertext: 'c'.repeat(50), createdAt: 3 },
      ])
      database.upsertAccountItems(a2, 't2', [
        { id: 'j1', order: 1, nonce: 'n', ciphertext: 'd'.repeat(120), createdAt: 1 },
      ])
      for (let i = 0; i < 5; i++) {
        database.appendAccountEvent(i % 2 === 0 ? a1 : a2, { id: `e-${i}`, kind: 'command', nonce: 'n', ciphertext: 'e'.repeat(10 * (i + 1)) } as EncryptedFrame, 'c1')
      }

      const raw = new Database(database.path, { readonly: true })
      try {
        const full = measureStorage(raw, 50_000)
        const chunked2 = measureStorage(raw, 2)
        const chunked1 = measureStorage(raw, 1)
        expect(chunked2).toEqual(full)
        expect(chunked1).toEqual(full)
        expect(full.historyBytes).toBe(520)
        expect(full.eventBytes).toBe(150)
        expect(full.accounts[a1]).toEqual({ historyBytes: 400, eventBytes: 90 })
        expect(full.accounts[a2]).toEqual({ historyBytes: 120, eventBytes: 60 })
      } finally {
        raw.close()
      }
    })

    it('settles on silent exit 0, applies 10-minute failure cooldown, and terminates worker on dispose/onModuleDestroy', async () => {
      // Worker that exits with code 0 without sending a message
      const silentWorker = join(directory, 'silent-worker.js')
      writeFileSync(silentWorker, 'process.exit(0)\n')
      const cache = new StorageStatsCache(database.path, () => database.adminStorage(), 60_000, silentWorker, 10 * 60_000)
      const t0 = 1_000_000
      expect(cache.current(t0).measuring).toBe(true)
      await cache.settled()
      // Within 10-minute cooldown, must NOT re-spawn
      expect(cache.current(Date.now() + 1_000).measuring).toBe(false)
      // After 10-minute cooldown, spawns again
      expect(cache.current(Date.now() + 10 * 60_000 + 5_000).measuring).toBe(true)
      await cache.settled()

      // Worker that sleeps until terminated by dispose()
      const slowWorker = join(directory, 'slow-worker.js')
      writeFileSync(slowWorker, 'setInterval(() => {}, 60000)\n')
      const slowCache = new StorageStatsCache(database.path, () => database.adminStorage(), 60_000, slowWorker)
      expect(slowCache.current().measuring).toBe(true)
      slowCache.dispose()
      await slowCache.settled()
      expect(slowCache.current().measuring).toBe(false)

      // AdminController.onModuleDestroy disposes its storage cache cleanly
      const traffic = new TrafficService(database)
      const admin = new AdminController(database, { accountDeviceOnline: () => false, accountOnlineCount: () => 0, onlineConnectorCount: () => 0, disconnectAccount: jest.fn() } as never, new EntitlementService(database), traffic)
      admin.query({ module: 'traffic' })
      expect(() => admin.onModuleDestroy()).not.toThrow()
      traffic.onModuleDestroy()
    })
  })

  describe('[S-5 & S-7] History validation, FK 409, byte-capped reads, and index seek plans', () => {
    it('validates putThread and putItems inputs and maps foreign key errors to HTTP 409 ConflictException', () => {
      const accountId = database.upsertAccount({ subject: '401', displayName: 'Hist', disabled: false })
      const v2 = new V2HistoryController(database)
      const v1 = new HistoryController(database)
      const v2Req = { accountClaims: { sub: accountId, deviceId: 'pc.connector', type: 'connector', version: 2, exp: Date.now() + 60_000 } } as unknown as V2Request
      const v1Req = { claims: { sub: 'admin', deviceId: 'pc.connector', type: 'connector', exp: Date.now() + 60_000 } } as unknown as AuthRequest

      // Invalid putThread inputs -> 400
      expect(() => v2.putThread(v2Req, null as never)).toThrow('Invalid thread')
      expect(() => v2.putThread(v2Req, { id: 'x'.repeat(257), nonce: 'n', ciphertext: 'c' })).toThrow('Invalid thread id')
      expect(() => v2.putThread(v2Req, { id: 't1', nonce: 'n'.repeat(257), ciphertext: 'c' })).toThrow('Invalid thread nonce')
      expect(() => v2.putThread(v2Req, { id: 't1', nonce: 'n', ciphertext: 'c'.repeat(256 * 1024 + 1) })).toThrow('Invalid thread ciphertext')
      expect(() => v1.putThread(v1Req, { id: 't1', nonce: 'n', ciphertext: 'c', updatedAt: 1.5 })).toThrow('Invalid updatedAt')

      // Invalid putItems inputs -> 400
      expect(() => v2.putItems(v2Req, 't1', null as never)).toThrow('Invalid batch')
      expect(() => v2.putItems(v2Req, 't1', { items: [{ id: 'i1', order: 1.5, nonce: 'n', ciphertext: 'c', createdAt: 1 }] })).toThrow('Invalid item order')
      expect(() => v2.putItems(v2Req, 't1', { items: [{ id: 'i1', order: 1, nonce: 'n', ciphertext: 'c', createdAt: Number.NaN }] })).toThrow('Invalid item createdAt')
      expect(() => v2.putItems(v2Req, 't1', { items: [{ id: 'i1', order: 1, nonce: 'n', ciphertext: 'x'.repeat(10 * 1024 * 1024 + 1), createdAt: 1 }] })).toThrow('Invalid item ciphertext')
      expect(() => v1.putItems(v1Req, 't1', { items: [{ id: 'x'.repeat(257), order: 1, nonce: 'n', ciphertext: 'c', createdAt: 1 }] })).toThrow('Invalid item id')

      // Missing parent thread -> HTTP 409 ConflictException (not 500 SQLITE_CONSTRAINT_FOREIGNKEY)
      try {
        v2.putItems(v2Req, 'missing-thread', { items: [{ id: 'i1', order: 1, nonce: 'n', ciphertext: 'c', createdAt: 1 }] })
        throw new Error('should have thrown')
      } catch (err: any) {
        expect(err.getStatus?.()).toBe(409)
        expect(err.message).toContain('Thread does not exist')
      }
      try {
        v1.putItems(v1Req, 'missing-thread', { items: [{ id: 'i1', order: 1, nonce: 'n', ciphertext: 'c', createdAt: 1 }] })
        throw new Error('should have thrown')
      } catch (err: any) {
        expect(err.getStatus?.()).toBe(409)
      }
    })

    it('enforces cumulative byte cap while always returning at least 1 row and setting hasMore/more cleanly', () => {
      const accountId = database.upsertAccount({ subject: '402', displayName: 'Cap', disabled: false })
      database.upsertAccountThread(accountId, { id: 't1', connectorId: 'pc', nonce: 'n', ciphertext: 'a'.repeat(500), archived: false, updatedAt: 10 })
      database.upsertAccountThread(accountId, { id: 't2', connectorId: 'pc', nonce: 'n', ciphertext: 'b'.repeat(500), archived: false, updatedAt: 20 })
      database.upsertAccountThread(accountId, { id: 't3', connectorId: 'pc', nonce: 'n', ciphertext: 'c'.repeat(500), archived: false, updatedAt: 30 })

      // Threads page byte-capped: returns 1 row (exceeding cap alone is still allowed), hasMore: true
      const tp = database.listAccountThreadsPage(accountId, null, 10, 400)
      expect(tp.items).toHaveLength(1)
      expect(tp.hasMore).toBe(true)

      const tcs = database.listAccountThreadsChangedSince(accountId, 0, 10, 900)
      expect(tcs.items).toHaveLength(1)
      expect(tcs.more).toBe(true)
      const tcs2 = database.listAccountThreadsChangedSince(accountId, tcs.cursor, 10, 10_000)
      expect(tcs2.items).toHaveLength(2)
      expect(tcs2.more).toBe(false)

      // Items page and changedSince byte-capped
      database.upsertAccountItems(accountId, 't1', [
        { id: 'i1', order: 1, nonce: 'n', ciphertext: 'x'.repeat(1_000), createdAt: 1 },
        { id: 'i2', order: 2, nonce: 'n', ciphertext: 'y'.repeat(1_000), createdAt: 2 },
        { id: 'i3', order: 3, nonce: 'n', ciphertext: 'z'.repeat(1_000), createdAt: 3 },
      ])
      const ip = database.listAccountItemsPage(accountId, 't1', null, 10, null, 800)
      expect(ip.items).toHaveLength(1)
      expect(ip.hasMore).toBe(true)
      expect((ip.items[0] as { id: string }).id).toBe('i3')

      const ics = database.listAccountItemsChangedSince(accountId, 't1', 0, 10, 1_500)
      expect(ics.items).toHaveLength(1)
      expect(ics.more).toBe(true)
      const icsNext = database.listAccountItemsChangedSince(accountId, 't1', ics.cursor, 10, 10_000)
      expect(icsNext.items).toHaveLength(2)
      expect(icsNext.more).toBe(false)

      // Events page byte-capped
      database.appendAccountEvent(accountId, { id: 'ev1', kind: 'command', nonce: 'n', ciphertext: 'q'.repeat(1_000) } as EncryptedFrame, 'pc')
      database.appendAccountEvent(accountId, { id: 'ev2', kind: 'command', nonce: 'n', ciphertext: 'r'.repeat(1_000) } as EncryptedFrame, 'pc')
      const ep = database.listAccountEventsPage(accountId, 'phone', 0, 50, false, 800)
      expect(ep.items).toHaveLength(1)
      expect(ep.hasMore).toBe(true)
      const evController = new V2EventController(database)
      const evRes = evController.list({ accountClaims: { sub: accountId, deviceId: 'phone', type: 'android', version: 2, exp: Date.now() + 60_000 } } as unknown as V2Request) as { items: unknown[]; hasMore: boolean }
      expect(evRes.items).toHaveLength(2)
      expect(evRes.hasMore).toBe(false)
    })

    it('uses index seeks for before queries and creates idx_account_history_threads_v2_updated', () => {
      const raw = new Database(database.path, { readonly: true })
      try {
        const idx = raw.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_account_history_threads_v2_updated'").get() as { sql?: string } | undefined
        expect(idx?.sql).toContain('updated_at DESC')

        const threadPlan = raw.prepare('EXPLAIN QUERY PLAN SELECT id FROM account_history_threads_v2 WHERE account_id=? AND updated_at<? ORDER BY updated_at DESC LIMIT ?').all('a', 100, 10) as Array<{ detail: string }>
        expect(threadPlan.map(r => r.detail).join(' ')).toContain('idx_account_history_threads_v2_updated')

        const itemPlan = raw.prepare('EXPLAIN QUERY PLAN SELECT id FROM account_history_items_v2 WHERE account_id=? AND thread_id=? AND item_order<? ORDER BY item_order DESC LIMIT ?').all('a', 't', 100, 10) as Array<{ detail: string }>
        expect(itemPlan.map(r => r.detail).join(' ')).toContain('item_order<?')
      } finally {
        raw.close()
      }
    })
  })

  describe('[S-3, S-6, S-8, S-9, S-15] RelayGateway concurrency, auth, backpressure, clock clamping, and traffic hygiene', () => {
    let server: Server
    let gateway: RelayGateway
    let traffic: TrafficService
    let auth: AuthService
    let v2Auth: V2AuthService
    let accountId: string

    beforeEach(async () => {
      process.env.KH_LINK_FREE_MONTHLY_BYTES = '10000000'
      auth = new AuthService(database)
      auth.onModuleInit()
      v2Auth = new V2AuthService(database)
      traffic = new TrafficService(database)
      accountId = database.upsertAccount({ subject: '501', displayName: 'Relay', disabled: false })
      database.upsertAccountDevice({ accountId, id: 'pc-1.connector', name: 'PC', type: 'connector' })
      database.upsertAccountDevice({ accountId, id: 'phone-1', name: 'Phone', type: 'android' })
      database.upsertDevice({ id: 'legacy-1', name: 'Legacy 1', type: 'connector' })
      database.upsertDevice({ id: 'legacy-2', name: 'Legacy 2', type: 'android' })

      server = createServer()
      gateway = new RelayGateway(auth, v2Auth, new EntitlementService(database, traffic), database, traffic)
      gateway.attach(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    })

    afterEach(async () => {
      gateway.onModuleDestroy()
      traffic.onModuleDestroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })

    const port = () => (server.address() as { port: number }).port

    it('[S-8] rejects unauthenticated upgrades with HTTP 401 before WebSocket handshake', async () => {
      for (const path of ['/bridge/ws', '/bridge/v2/ws']) {
        const status = await new Promise<number>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port()}${path}`, { headers: { Authorization: 'Bearer invalid.token' } })
          ws.once('unexpected-response', (_req, res) => resolve(res.statusCode || 0))
          ws.once('open', () => { ws.close(); reject(new Error('should not open')) })
          ws.once('error', () => { /* expected after unexpected-response */ })
        })
        expect(status).toBe(401)
      }
    })

    it('[S-3] async close of a swept socket does not delete a freshly reconnected socket', async () => {
      const token = (v2Auth.issue(accountId, 'phone-1', 'android') as { accessToken: string }).accessToken
      const openOne = () => new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port()}/bridge/v2/ws`, { headers: { Authorization: `Bearer ${token}` } })
        ws.once('message', () => resolve(ws))
        ws.once('error', reject)
      })
      const first = await openOne()
      const internal = (gateway as unknown as { accountSockets: Map<string, Map<string, Set<{ isAlive?: boolean }>>> }).accountSockets
      for (const s of internal.get(accountId)!.get('phone-1')!) s.isAlive = false
      const firstClosed = new Promise<void>((resolve) => first.once('close', () => resolve()))
      expect(gateway.sweepHalfOpenSockets()).toBe(1)

      // Immediately reconnect BEFORE/DURING first socket's async close teardown
      const second = await openOne()
      await firstClosed
      await new Promise((r) => setTimeout(r, 30))
      expect(gateway.accountDeviceOnline(accountId, 'phone-1')).toBe(true)
      second.close()
    })

    it('[S-8] caps concurrent sockets per device at 4 and terminates stalled sockets exceeding 8 MiB buffer', async () => {
      const token = (v2Auth.issue(accountId, 'phone-1', 'android') as { accessToken: string }).accessToken
      const sockets: WebSocket[] = []
      const closedFirst = new Promise<void>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port()}/bridge/v2/ws`, { headers: { Authorization: `Bearer ${token}` } })
        sockets.push(ws)
        ws.once('close', () => resolve())
      })
      await new Promise<void>((resolve) => sockets[0].once('message', () => resolve()))
      for (let i = 1; i < 5; i++) {
        const ws = new WebSocket(`ws://127.0.0.1:${port()}/bridge/v2/ws`, { headers: { Authorization: `Bearer ${token}` } })
        sockets.push(ws)
        await new Promise<void>((resolve, reject) => { ws.once('message', () => resolve()); ws.once('error', reject) })
      }
      await closedFirst
      const peers = (gateway as unknown as { accountSockets: Map<string, Map<string, Set<WebSocket>>> }).accountSockets.get(accountId)!.get('phone-1')!
      expect(peers.size).toBe(4)
      for (const ws of sockets) ws.close()

      // safeSend terminates stalled socket with bufferedAmount > 8 MiB
      const fakeStalled = { readyState: WebSocket.OPEN, bufferedAmount: 8 * 1024 * 1024 + 1, send: jest.fn(), terminate: jest.fn() }
      const sent = (gateway as unknown as { safeSend: (s: unknown, p: string) => boolean }).safeSend(fakeStalled, 'payload')
      expect(sent).toBe(false)
      expect(fakeStalled.terminate).toHaveBeenCalledTimes(1)
      expect(fakeStalled.send).not.toHaveBeenCalled()
    })

    it('[S-6 & S-15] clamps bad client createdAt, bills oversized CONTROL_FRAMES, and buckets unknown kinds to ws.other', async () => {
      expect(sanitizeEventCreatedAt(1000, 1_000_000_000)).toBe(1_000_000_000)
      expect(sanitizeEventCreatedAt(1_000_000_000 - 60_000, 1_000_000_000)).toBe(1_000_000_000 - 60_000)
      expect(wsTrafficCategory('command.result')).toBe('ws.command.result')
      expect(wsTrafficCategory('evil\ninjection')).toBe('ws.other')

      const connToken = (v2Auth.issue(accountId, 'pc-1.connector', 'connector') as { accessToken: string }).accessToken
      const ws = new WebSocket(`ws://127.0.0.1:${port()}/bridge/v2/ws`, { headers: { Authorization: `Bearer ${connToken}` } })
      const received: Array<Record<string, unknown>> = []
      await new Promise<void>((resolve, reject) => { ws.once('message', () => resolve()); ws.once('error', reject) })
      ws.on('message', (raw) => received.push(JSON.parse(raw.toString())))
      const waitAck = (id: string) => new Promise<void>((resolve) => {
        const t = setInterval(() => { if (received.some(m => m.type === 'ack' && m.id === id)) { clearInterval(t); resolve() } }, 5)
      })

      // 1. Small control frame -> exempt (0 bytes billed)
      ws.send(JSON.stringify({ id: 'ctrl-small', kind: 'connector.presence', nonce: 'n', ciphertext: 'ok' }))
      await waitAck('ctrl-small')
      expect(traffic.usage(accountId).usedBytes).toBe(0)

      // 2. Oversized control frame (> 16 KB) -> billed!
      ws.send(JSON.stringify({ id: 'ctrl-big', kind: 'connector.presence', nonce: 'n', ciphertext: 'x'.repeat(20 * 1024) }))
      await waitAck('ctrl-big')
      expect(traffic.usage(accountId).usedBytes).toBeGreaterThan(20 * 1024)

      // 3. Unknown kind with newline + wildly skewed createdAt (year 2000)
      const beforeSend = Date.now()
      ws.send(JSON.stringify({ id: 'bad-clock', kind: 'evil\nkind', nonce: 'n', ciphertext: 'abc', createdAt: 946684800000 }))
      await waitAck('bad-clock')
      const events = database.listAccountEvents(accountId, 'phone-1', 0, 10)
      const stored = events.find(e => e.id === 'bad-clock')!
      expect(stored.createdAt).toBeGreaterThanOrEqual(beforeSend - 1000)

      // Traffic category must be ws.other (no evil\nkind)
      traffic.flush()
      const today = trafficDay()
      const cats = database.categoryTraffic([accountId], today, today).map(r => r.category)
      expect(cats).toContain('ws.other')
      expect(cats).toContain('ws.connector.presence')
      expect(cats.some(c => c.includes('evil'))).toBe(false)

      // Direct TrafficService.addCategory also strips \r\n
      traffic.addCategory(accountId, 'bad\r\ncat', 10, 20)
      traffic.flush()
      expect(database.categoryTraffic([accountId], today, today).some(r => r.category === 'bad cat')).toBe(true)
      ws.close()
    })

    it('[S-9] AuthController.revoke disconnects legacy WS and RelayGateway.handle rejects revoked legacy devices', async () => {
      const legacyToken = signToken({ sub: 'admin', deviceId: 'legacy-1', type: 'connector', exp: Date.now() + 60_000 }, signingKey)
      const ws = new WebSocket(`ws://127.0.0.1:${port()}/bridge/ws`, { headers: { Authorization: `Bearer ${legacyToken}` } })
      await new Promise<void>((resolve, reject) => { ws.once('message', () => resolve()); ws.once('error', reject) })

      const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)))
      const controller = new AuthController(auth, database, gateway)
      controller.revoke({ claims: { sub: 'admin', deviceId: 'legacy-2', type: 'android', exp: Date.now() + 60_000 } } as unknown as AuthRequest, { deviceId: 'legacy-1' })
      expect(await closed).toBe(4401)

      // Also verify RelayGateway.handle() closes a legacy socket revoked in DB even without disconnectLegacy()
      const legacy2Token = signToken({ sub: 'admin', deviceId: 'legacy-2', type: 'android', exp: Date.now() + 60_000 }, signingKey)
      const ws2 = new WebSocket(`ws://127.0.0.1:${port()}/bridge/ws`, { headers: { Authorization: `Bearer ${legacy2Token}` } })
      await new Promise<void>((resolve, reject) => { ws2.once('message', () => resolve()); ws2.once('error', reject) })
      database.revokeDevice('legacy-2')
      const closed2 = new Promise<number>((resolve) => ws2.once('close', (code) => resolve(code)))
      ws2.send(JSON.stringify({ id: 'after-revoke', kind: 'command', nonce: 'n', ciphertext: 'c' }))
      expect(await closed2).toBe(4401)
    })
  })

  describe('[S-9, S-10, S-14] Revocation, billing deduplication, and device/key-handoff integrity', () => {
    it('[S-9] revoking desktop or banning/revoking-all expires active pairings and rejects pairing claim/consume', () => {
      const accountId = database.upsertAccount({ subject: '601', displayName: 'Rev', disabled: false })
      database.upsertAccountDevice({ accountId, id: 'pc-1', name: 'PC 1', type: 'desktop' })
      const pairing = new PairingService(database)
      const qr = pairing.create(accountId, 'pc-1') as { id: string; secret: string }

      database.revokeAccountDevice(accountId, 'pc-1')
      expect(database.getPairing(qr.id)?.status).toBe('expired')
      expect(() => pairing.claim({ id: qr.id, secret: qr.secret, deviceId: 'phone-1', deviceName: 'Phone', publicKey: Buffer.alloc(32, 1).toString('base64') })).toThrow(/revoked/)

      // revoke-all expires pairings too
      database.upsertAccountDevice({ accountId, id: 'pc-2', name: 'PC 2', type: 'desktop' })
      const qr2 = pairing.create(accountId, 'pc-2') as { id: string; secret: string }
      database.applyAdminAction({ subject: '601', operation: 'revoke-all', actorSubject: '1', reason: 'test', eventId: 'evt-revoke-all-123456' }, accountId)
      expect(database.getPairing(qr2.id)?.status).toBe('expired')
      expect(() => pairing.consume(qr2.id, qr2.secret)).toThrow(/revoked/)
    })

    it('[S-9] V2SessionController.complete persists disabled_at & disconnects, and rejects banned accounts before mutating devices', async () => {
      const accountId = database.upsertAccount({ subject: '602', displayName: 'Dis', disabled: false })
      database.upsertAccountDevice({ accountId, id: 'pc-old', name: 'PC', type: 'desktop', publicKey: 'key-old' })
      const relay = { disconnectAccount: jest.fn() }
      const auth = new V2AuthService(database)

      // Disabled profile for existing account persists disabled_at and disconnects BEFORE throwing
      const disabledIdentity = { completeAuthorization: async () => ({ profile: { subject: '602', displayName: 'Dis', disabled: true }, khQuantMembership: { state: 'active' } }) }
      const c1 = new V2SessionController(disabledIdentity as never, database, auth, new EntitlementService(database), relay as never)
      await expect(c1.complete({ state: 's', code: 'c', codeVerifier: 'v', deviceId: 'pc-old', deviceName: 'PC', publicKey: 'key-old' })).rejects.toThrow('disabled')
      expect(database.getAccount(accountId)?.disabledAt).toBeTruthy()
      expect(relay.disconnectAccount).toHaveBeenCalledWith(accountId)

      // Re-enable and ban account; complete() must reject BEFORE releasing another account's device or mutating devices
      const otherAccount = database.upsertAccount({ subject: '603', displayName: 'Other', disabled: false })
      database.upsertAccountDevice({ accountId: otherAccount, id: 'pc-other', name: 'Other PC', type: 'desktop', publicKey: 'key-other' })
      database.upsertAccount({ subject: '602', displayName: 'Dis', disabled: false })
      database.applyAdminAction({ subject: '602', operation: 'ban', actorSubject: '1', reason: 'banned', eventId: 'evt-ban-602-1234567' }, accountId)
      relay.disconnectAccount.mockClear()

      const activeIdentity = { completeAuthorization: async () => ({ profile: { subject: '602', displayName: 'Dis', disabled: false }, khQuantMembership: { state: 'active' } }) }
      const c2 = new V2SessionController(activeIdentity as never, database, auth, new EntitlementService(database), relay as never)
      await expect(c2.complete({ state: 's', code: 'c', codeVerifier: 'v', deviceId: 'pc-other', deviceName: 'Other PC', publicKey: 'key-other' })).rejects.toThrow('banned')
      expect(relay.disconnectAccount).toHaveBeenCalledWith(accountId)
      // Other account's device must remain untouched!
      expect(database.getAccountDevice(otherAccount, 'pc-other')).toBeTruthy()
    })

    it('[S-10] billing pending >= same-timestamp update, deletion on login, accountId deduplication, and plan/expiresAt validation', () => {
      const controller = new BillingController(database)
      const sendSite = (body: BillingInput) => controller.webhook(
        createHmac('sha256', process.env.KH_LINK_BILLING_SITE_SECRET!).update(billingPayload(body)).digest('hex'),
        body,
      )
      const sendAccount = (body: BillingInput) => controller.webhook(
        createHmac('sha256', process.env.KH_LINK_BILLING_WEBHOOK_SECRET!).update(billingPayload(body)).digest('hex'),
        body,
      )
      const now = Date.now()
      const future = now + 86_400_000

      // Two pending events with identical occurredAt: second one wins (>=)
      expect(sendSite({ subject: '701', state: 'expired', plan: 'Basic', eventId: 'ev-same-1', timestamp: now, occurredAt: now - 500 })).toEqual({ accepted: true, changed: true, pending: true })
      expect(sendSite({ subject: '701', state: 'active', plan: 'Pro', expiresAt: future, eventId: 'ev-same-2', timestamp: now, occurredAt: now - 500 })).toEqual({ accepted: true, changed: true, pending: true })

      // First login consumes and deletes pending_entitlements_v2 row
      const accountId = database.upsertAccount({ subject: '701', displayName: 'Bill', disabled: false })
      expect(new EntitlementService(database).forAccount(accountId)).toMatchObject({ source: 'kh_link', plan: 'Pro', canWrite: true })
      const raw = new Database(database.path, { readonly: true })
      try {
        expect(raw.prepare('SELECT 1 FROM pending_entitlements_v2 WHERE subject=?').get('701')).toBeUndefined()
      } finally {
        raw.close()
      }

      // Subsequent subject webhook for existing account must NOT repopulate pending_entitlements_v2
      sendSite({ subject: '701', state: 'expired', plan: 'Pro', eventId: 'ev-after-login', timestamp: now, occurredAt: now })
      const raw2 = new Database(database.path, { readonly: true })
      try {
        expect(raw2.prepare('SELECT 1 FROM pending_entitlements_v2 WHERE subject=?').get('701')).toBeUndefined()
      } finally {
        raw2.close()
      }

      // accountId-mode deduplication + conflict detection + string expiresAt coercion
      const accBody: BillingInput = { accountId, state: 'active', plan: 'Direct', expiresAt: String(future) as unknown as number, eventId: 'acc-ev-1', timestamp: now }
      expect(sendAccount(accBody)).toEqual({ accepted: true, changed: true })
      expect(sendAccount({ ...accBody, timestamp: now + 100 })).toEqual({ accepted: true, changed: false })
      expect(() => sendAccount({ ...accBody, state: 'expired', timestamp: now + 200 })).toThrow(/identity conflict/)

      // Invalid plan (contains '|' or non-string) and invalid expiresAt rejected
      expect(() => sendAccount({ ...accBody, eventId: 'acc-ev-bad-plan', plan: 'bad|plan' })).toThrow('Invalid billing plan')
      expect(() => sendAccount({ ...accBody, eventId: 'acc-ev-bad-plan2', plan: 123 as unknown as string })).toThrow('Invalid billing plan')
      expect(() => sendAccount({ ...accBody, eventId: 'acc-ev-bad-exp', expiresAt: 123.45 })).toThrow('Invalid expiry')
    })

    it('[S-14] enforces device type immutability, atomic 10-phone cap in completePairing, field bounds, and provideKey guards', async () => {
      const accountId = database.upsertAccount({ subject: '801', displayName: 'DevSec', disabled: false })
      database.upsertAccountDevice({ accountId, id: 'pc-a', name: 'PC A', type: 'desktop', publicKey: 'key-a' })
      database.upsertAccountDevice({ accountId, id: 'pc-b', name: 'PC B', type: 'desktop', publicKey: 'key-b', keyEnvelope: KEY_PENDING })

      // Same-account type mismatch throws ConflictException
      expect(() => database.upsertAccountDevice({ accountId, id: 'pc-a', name: 'Hijack', type: 'android' })).toThrow(/different type/)

      // Atomic 10-phone cap inside completePairing() throws ConflictException even if two pairings were claimed at 9 phones
      const pairing = new PairingService(database)
      for (let i = 1; i <= 9; i++) {
        database.upsertAccountDevice({ accountId, id: `phone-${i}`, name: `Phone ${i}`, type: 'android', publicKey: Buffer.alloc(32, i).toString('base64') })
      }
      const p10 = pairing.create(accountId, 'pc-a') as { id: string; secret: string }
      const p11 = pairing.create(accountId, 'pc-a') as { id: string; secret: string }
      pairing.claim({ id: p10.id, secret: p10.secret, deviceId: 'phone-10', deviceName: 'Phone 10', publicKey: Buffer.alloc(32, 10).toString('base64') })
      pairing.claim({ id: p11.id, secret: p11.secret, deviceId: 'phone-11', deviceName: 'Phone 11', publicKey: Buffer.alloc(32, 11).toString('base64') })
      pairing.confirm(accountId, p10.id, 'env-10')
      pairing.confirm(accountId, p11.id, 'env-11')
      expect(pairing.consume(p10.id, p10.secret)).toBeTruthy()
      try {
        pairing.consume(p11.id, p11.secret)
        throw new Error('should have thrown')
      } catch (err: any) {
        expect(err.getStatus?.()).toBe(409)
        expect(err.message).toContain('ten phones')
      }

      // provideKey rejects pending caller desktop (and its connector) and self-provisioning
      const sealed = JSON.stringify({
        version: 3, algorithm: 'X25519-XChaCha20-Poly1305',
        senderPublicKey: Buffer.alloc(32, 1).toString('base64'),
        nonce: Buffer.alloc(24, 2).toString('base64'),
        ciphertext: Buffer.alloc(48, 3).toString('base64'),
      })
      const sessionCtrl = new V2SessionController({ completeAuthorization: async () => { throw new Error('unused') } } as never, database, new V2AuthService(database), new EntitlementService(database))
      const reqB = { accountClaims: { sub: accountId, deviceId: 'pc-b', type: 'desktop', version: 2, exp: Date.now() + 60_000 } } as unknown as V2Request
      const reqBConn = { accountClaims: { sub: accountId, deviceId: 'pc-b.connector', type: 'connector', version: 2, exp: Date.now() + 60_000 } } as unknown as V2Request
      expect(() => sessionCtrl.provideKey(reqB, { deviceId: 'pc-b', keyEnvelope: sealed })).toThrow(/own key/)
      expect(() => sessionCtrl.provideKey(reqBConn, { deviceId: 'pc-b', keyEnvelope: sealed })).toThrow(/own key/)
      expect(() => sessionCtrl.provideKey(reqBConn, { deviceId: 'phone-1', keyEnvelope: sealed })).toThrow(/waiting for its own key/)

      // Field bounds on complete() and claim()
      await expect(sessionCtrl.complete({ state: 's', code: 'c', codeVerifier: 'v', deviceId: 'bad id!', deviceName: 'ok', publicKey: 'ok' })).rejects.toThrow('Device identity is required')
      await expect(sessionCtrl.complete({ state: 's', code: 'c', codeVerifier: 'v', deviceId: 'ok-id', deviceName: 'a'.repeat(129), publicKey: 'ok' })).rejects.toThrow('Device identity is required')
      await expect(sessionCtrl.complete({ state: 's', code: 'c', codeVerifier: 'v', deviceId: 'ok-id', deviceName: 'ok', publicKey: 'k'.repeat(257) })).rejects.toThrow('Device identity is required')
      expect(() => pairing.claim({ id: p10.id, secret: p10.secret, deviceId: 'bad id!', deviceName: 'Phone', publicKey: Buffer.alloc(32, 1).toString('base64') })).toThrow('Valid phone identity')
    })
  })

  describe('[S-16] KhQuantIdentityService fetch timeouts and clean error handling', () => {
    const origFetch = global.fetch

    beforeEach(() => {
      Object.assign(process.env, {
        KHQUANT_OIDC_ISSUER: 'https://accounts.example.test',
        KHQUANT_OIDC_CLIENT_ID: 'kh-link-desktop',
        KHQUANT_OIDC_AUTHORIZE_URL: 'https://accounts.example.test/oauth/authorize',
        KHQUANT_OIDC_TOKEN_URL: 'https://accounts.example.test/oauth/token',
        KHQUANT_OIDC_PROFILE_URL: 'https://accounts.example.test/userinfo',
        KHQUANT_OIDC_ENTITLEMENT_URL: 'https://accounts.example.test/entitlements',
      })
    })

    afterEach(() => {
      global.fetch = origFetch
    })

    it('passes AbortSignal on all 3 fetch calls and degrades membership errors to unavailable', async () => {
      const seenSignals: unknown[] = []
      global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        seenSignals.push(init?.signal)
        const href = String(url)
        if (href.includes('/oauth/token')) return { ok: true, json: async () => ({ access_token: 'tok' }) } as unknown as Response
        if (href.includes('/userinfo')) return { ok: true, json: async () => ({ sub: '901', name: 'Alice' }) } as unknown as Response
        // Entitlement throws a network timeout
        throw new Error('network timeout')
      }) as unknown as typeof fetch

      const service = new KhQuantIdentityService()
      const verifier = 'v'.repeat(64)
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const { state } = service.beginAuthorization({ codeChallenge: challenge, redirectUri: 'http://127.0.0.1:45123/cb' })
      const res = await service.completeAuthorization({ state, code: 'code', codeVerifier: verifier })
      expect(res.profile).toMatchObject({ subject: '901', displayName: 'Alice' })
      expect(res.khQuantMembership).toEqual({ state: 'unavailable' })
      expect(seenSignals).toHaveLength(3)
      for (const sig of seenSignals) expect(sig).toBeInstanceOf(AbortSignal)
    })

    it('converts non-JSON and network failures on token/profile into Nest HTTP exceptions', async () => {
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json') } }) as unknown as Response) as unknown as typeof fetch
      const service = new KhQuantIdentityService()
      const verifier = 'w'.repeat(64)
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const first = service.beginAuthorization({ codeChallenge: challenge, redirectUri: 'http://127.0.0.1:45123/cb' })
      await expect(service.completeAuthorization({ state: first.state, code: 'c', codeVerifier: verifier })).rejects.toThrow('response is invalid')

      global.fetch = jest.fn(async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
      const second = service.beginAuthorization({ codeChallenge: challenge, redirectUri: 'http://127.0.0.1:45123/cb' })
      await expect(service.completeAuthorization({ state: second.state, code: 'c', codeVerifier: verifier })).rejects.toThrow('provider is unavailable')
    })
  })

  describe('[S-17] Batched download writes, skip event scan for trim, and conditional index drop', () => {
    it('batches download events + cursor without per-row DELETE, supports includeEvents=false, and only drops UNIQUE active_desktop index', () => {
      const oldAt = Date.now() - 95 * 86_400_000
      const now = Date.now()
      database.recordAdminDownloads([
        { requestId: 'dl-old-1234', version: '1.0.0', platform: 'android', source: 'direct', ip: '127.0.0.1', at: oldAt },
        { requestId: 'dl-new-1234', version: '1.0.0', platform: 'android', source: 'direct', ip: '127.0.0.1', at: now },
      ], { file: '/tmp/downloads.log', state: { inode: 42, position: 128, pending: '' } })
      // Old event was NOT deleted per-row; both exist until pruneDownloadDetails()
      expect((database.adminDownloadStats() as { total: number }).total).toBe(2)
      expect(database.downloadCursor('/tmp/downloads.log')).toEqual({ inode: 42, position: 128, pending: '' })
      database.pruneDownloadDetails()
      expect((database.adminDownloadStats() as { total: number }).total).toBe(1)

      // measureAccountThreads with includeEvents: false skips event counting
      const acc = database.upsertAccount({ subject: '950', displayName: 'Trim', disabled: false })
      database.upsertAccountThread(acc, { id: 't1', connectorId: 'pc', nonce: 'n', ciphertext: 'c', archived: false, updatedAt: 1 })
      database.upsertAccountItems(acc, 't1', [{ id: 'i1', order: 1, nonce: 'n', ciphertext: '12345', createdAt: 1 }])
      database.appendAccountEvent(acc, { id: 'e1', kind: 'history.updated', threadId: 't1', nonce: 'n', ciphertext: '123456789' } as EncryptedFrame, 'pc')
      expect(database.measureAccountThreads(acc, ['t1'], { includeEvents: false })).toEqual({ threads: 1, items: 1, itemBytes: 5, events: 0, eventBytes: 0 })
      expect(database.measureAccountThreads(acc, ['t1'])).toEqual({ threads: 1, items: 1, itemBytes: 5, events: 1, eventBytes: 9 })

      // migrate() upgrades legacy UNIQUE idx_account_devices_v2_active_desktop to non-unique
      database.onModuleDestroy()
      const raw = new Database(database.path)
      raw.exec('DROP INDEX idx_account_devices_v2_active_desktop')
      raw.exec("CREATE UNIQUE INDEX idx_account_devices_v2_active_desktop ON account_devices_v2(account_id) WHERE type='desktop' AND revoked_at IS NULL")
      raw.close()
      database = new DatabaseService()
      database.onModuleInit()
      const verify = new Database(database.path, { readonly: true })
      try {
        const row = verify.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_account_devices_v2_active_desktop'").get() as { sql: string }
        expect(row.sql).not.toMatch(/UNIQUE/i)
      } finally {
        verify.close()
      }
    })
  })

  describe('[S-2] ops/nginx-bridge.conf hardening checks', () => {
    it('uses case-insensitive regex locations with optional trailing slashes and covers identity & pairing poll', () => {
      const conf = readFileSync(join(__dirname, '..', '..', 'ops', 'nginx-bridge.conf'), 'utf8')
      expect(conf).toMatch(/location\s+~\*\s+\^\/fengzhu-bridge\/api\/v1\/auth\//)
      expect(conf).toMatch(/identity\/authorization\|identity\/callback/)
      expect(conf).toMatch(/location\s+~\*\s+\^\/fengzhu-bridge\/api\/v2\/pairing\/\[\^\/\]\+\/poll\/\?\$/)
      expect(conf).toContain('zone=fengzhu_bridge_poll')
    })
  })
})
