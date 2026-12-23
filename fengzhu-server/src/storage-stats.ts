import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type BetterSqlite3 from 'better-sqlite3'

export interface StorageStats {
  databaseBytes: number
  historyBytes: number
  eventBytes: number
  /** Stored (encrypted) bytes per account id. */
  accounts: Record<string, { historyBytes: number; eventBytes: number }>
}

export const DEFAULT_STORAGE_CHUNK_SIZE = 50_000
const DEFAULT_FAILURE_COOLDOWN_MS = 10 * 60_000

/** What the relay keeps on disk: the database file and each account's stored history and pending events. */
export function measureStorage(db: BetterSqlite3.Database, chunkSize = DEFAULT_STORAGE_CHUNK_SIZE): StorageStats {
  const pages = db.pragma('page_count', { simple: true }) as number
  const pageSize = db.pragma('page_size', { simple: true }) as number
  const accounts: StorageStats['accounts'] = {}
  let historyBytes = 0; let eventBytes = 0
  const batch = Math.max(1, Math.trunc(chunkSize))

  // Scan in bounded rowid/sequence chunks (autocommit per chunk) so SQLite
  // releases the WAL read snapshot between batches and never starves checkpoints.
  const historyStmt = db.prepare(`
    SELECT account_id AS id, COALESCE(SUM(len), 0) AS bytes, MAX(rid) AS lastId, COUNT(*) AS count
    FROM (
      SELECT rowid AS rid, account_id, length(ciphertext) AS len
      FROM account_history_items_v2
      WHERE rowid > ?
      ORDER BY rowid ASC
      LIMIT ?
    )
    GROUP BY account_id
  `)
  let cursor = 0
  while (true) {
    const rows = historyStmt.all(cursor, batch) as Array<{ id: string; bytes: number; lastId: number; count: number }>
    if (!rows.length) break
    let seen = 0
    for (const row of rows) {
      const bytes = row.bytes || 0
      const entry = accounts[row.id] || (accounts[row.id] = { historyBytes: 0, eventBytes: 0 })
      entry.historyBytes += bytes
      historyBytes += bytes
      if (row.lastId > cursor) cursor = row.lastId
      seen += row.count
    }
    if (seen < batch) break
  }

  const eventStmt = db.prepare(`
    SELECT account_id AS id, COALESCE(SUM(len), 0) AS bytes, MAX(seq) AS lastId, COUNT(*) AS count
    FROM (
      SELECT sequence AS seq, account_id, length(ciphertext) AS len
      FROM account_events_v2
      WHERE sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    )
    GROUP BY account_id
  `)
  cursor = 0
  while (true) {
    const rows = eventStmt.all(cursor, batch) as Array<{ id: string; bytes: number; lastId: number; count: number }>
    if (!rows.length) break
    let seen = 0
    for (const row of rows) {
      const bytes = row.bytes || 0
      const entry = accounts[row.id] || (accounts[row.id] = { historyBytes: 0, eventBytes: 0 })
      entry.eventBytes += bytes
      eventBytes += bytes
      if (row.lastId > cursor) cursor = row.lastId
      seen += row.count
    }
    if (seen < batch) break
  }

  return { databaseBytes: pages * pageSize, historyBytes, eventBytes, accounts }
}

/**
 * Keeps the last measurement and refreshes it in the background at most once
 * an hour. Callers get what is known now (null before the first one finishes).
 * Without the compiled worker (tests run the TypeScript) it measures inline.
 */
export class StorageStatsCache {
  private value: (StorageStats & { measuredAt: number }) | null = null
  private inFlight: Promise<void> | null = null
  private activeWorker: Worker | null = null
  private failedAt: number | null = null
  private disposed = false

  constructor(
    private readonly path: string,
    private readonly inline: () => StorageStats,
    private readonly maxAgeMs = 60 * 60_000,
    private readonly workerPath = join(__dirname, 'storage-stats.worker.js'),
    private readonly failureCooldownMs = DEFAULT_FAILURE_COOLDOWN_MS,
  ) {}

  current(now = Date.now()): { stats: (StorageStats & { measuredAt: number }) | null; measuring: boolean } {
    if (this.disposed) return { stats: this.value, measuring: false }
    const stale = !this.value || now - this.value.measuredAt > this.maxAgeMs
    const coolingDown = this.failedAt !== null && now - this.failedAt < this.failureCooldownMs
    if (!this.inFlight && stale && !coolingDown) {
      this.inFlight = this.refresh(now).finally(() => { this.inFlight = null })
    }
    return { stats: this.value, measuring: !!this.inFlight }
  }

  /** Resolves when the measurement in progress (if any) is done. */
  settled(): Promise<void> { return this.inFlight || Promise.resolve() }

  dispose(): void {
    this.disposed = true
    const worker = this.activeWorker
    this.activeWorker = null
    if (worker) {
      void worker.terminate().catch(() => undefined)
    }
  }

  private async refresh(startedAt: number): Promise<void> {
    if (!existsSync(this.workerPath)) {
      try {
        this.value = { ...this.inline(), measuredAt: Date.now() }
        this.failedAt = null
      } catch {
        this.failedAt = startedAt
      }
      return
    }
    const result = await new Promise<{ ok: boolean; value?: StorageStats; error?: string }>((resolve) => {
      let done = false
      let thread: Worker | null = null
      const finish = (outcome: { ok: boolean; value?: StorageStats; error?: string }) => {
        if (done) return
        done = true
        if (thread && this.activeWorker === thread) this.activeWorker = null
        resolve(outcome)
      }
      try {
        thread = new Worker(this.workerPath, { workerData: { path: this.path } })
      } catch (error) {
        finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
        return
      }
      this.activeWorker = thread
      thread.once('message', (msg) => finish(msg))
      thread.once('error', (error) => finish({ ok: false, error: error.message }))
      thread.once('exit', (code) => finish({ ok: false, error: `exit ${code}` }))
    })
    if (this.disposed) return
    if (result.ok && result.value) {
      this.value = { ...result.value, measuredAt: Date.now() }
      this.failedAt = null
    } else {
      this.failedAt = Date.now()
    }
  }
}
