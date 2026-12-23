import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseService } from '../src/database.service'
import { EventRetentionService, eventRetentionDays } from '../src/event-retention.service'
import type { EncryptedFrame } from '../src/types'

describe('removing old relay events', () => {
  const DAY = 86_400_000
  const NOW = Date.UTC(2026, 11, 9)
  let directory: string
  let previousPath: string | undefined
  let previousDays: string | undefined
  let database: DatabaseService
  let account: string
  let log: jest.SpyInstance

  const append = (id: string, createdAt: number) =>
    database.appendAccountEvent(account, { id, kind: 'history.updated', threadId: 't', nonce: 'n', ciphertext: 'x', createdAt } as EncryptedFrame, 'pc-a')
  const remaining = () => database.listAccountEvents(account, 'phone-a', 0, 100_000).map((event) => event.id)

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'fengzhu-events-'))
    previousPath = process.env.SQLITE_PATH
    previousDays = process.env.KH_LINK_EVENT_RETENTION_DAYS
    delete process.env.KH_LINK_EVENT_RETENTION_DAYS
    process.env.SQLITE_PATH = join(directory, 'bridge.db')
    database = new DatabaseService()
    database.onModuleInit()
    account = database.upsertAccount({ subject: 'wp-1', displayName: 'A', disabled: false })
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
  })

  afterEach(() => {
    log.mockRestore()
    database.onModuleDestroy()
    if (previousPath === undefined) delete process.env.SQLITE_PATH
    else process.env.SQLITE_PATH = previousPath
    if (previousDays === undefined) delete process.env.KH_LINK_EVENT_RETENTION_DAYS
    else process.env.KH_LINK_EVENT_RETENTION_DAYS = previousDays
    rmSync(directory, { recursive: true, force: true })
  })

  it('keeps 7 days by default and can be turned off', () => {
    expect(eventRetentionDays(undefined)).toBe(7)
    expect(eventRetentionDays('')).toBe(7)
    expect(eventRetentionDays('3')).toBe(3)
    expect(eventRetentionDays('0')).toBe(0)
    expect(eventRetentionDays('nope')).toBe(7)
  })

  it('finds the first event inside the window by sequence', () => {
    expect(database.accountEventsCutoff(NOW)).toBe(0)
    const first = append('a', NOW - 10 * DAY)
    append('b', NOW - 9 * DAY)
    const third = append('c', NOW - 2 * DAY)
    append('d', NOW - DAY)
    expect(database.accountEventsCutoff(NOW - 7 * DAY)).toBe(third)
    expect(database.accountEventsCutoff(NOW - 20 * DAY)).toBe(first)
    expect(database.accountEventsCutoff(NOW + DAY)).toBeGreaterThan(third + 1)
  })

  it('removes old events in batches and keeps recent ones', () => {
    for (let index = 0; index < 2_003; index++) append(`old-${index}`, NOW - 30 * DAY + index)
    append('recent-1', NOW - DAY)
    append('recent-2', NOW)
    const service = new EventRetentionService(database)
    expect(service.tick(NOW)).toBe(2_000)
    expect(remaining()).toHaveLength(5)
    expect(service.tick(NOW)).toBe(3)
    expect(remaining()).toEqual(['recent-1', 'recent-2'])
    expect(service.tick(NOW)).toBe(0)
    expect(remaining()).toEqual(['recent-1', 'recent-2'])
  })

  it('keeps newer events even when an old sender clock puts the search past them', () => {
    append('old', NOW - 30 * DAY)
    append('new', NOW - DAY)
    append('new-with-old-clock', NOW - 30 * DAY)
    append('newest', NOW)
    new EventRetentionService(database).tick(NOW)
    expect(remaining()).toEqual(['new', 'newest'])
  })

  it('does nothing when turned off', () => {
    process.env.KH_LINK_EVENT_RETENTION_DAYS = '0'
    append('old', NOW - 30 * DAY)
    expect(new EventRetentionService(database).tick(NOW)).toBe(0)
    expect(remaining()).toEqual(['old'])
  })
})
