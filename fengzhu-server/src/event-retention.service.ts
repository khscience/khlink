import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { DatabaseService } from './database.service'

// Events (commands, results, history.updated notices...) are a delivery
// queue: phones and connectors read only those after their last one, and the
// conversations themselves live in the history tables. Nothing removed them,
// so by 2026-12-09 the relay held ~9.7 million (since 10-21) and grew by about
// 25,000 an hour. Old ones are now removed in small batches, so the database
// is never held for long: after each batch the relay waits ten times what the
// batch took (at least 2 s), so removal takes at most about a tenth of its time.
// The freed pages are reused (VACUUM shrinks the file).
//
// KH_LINK_EVENT_RETENTION_DAYS: days kept (default 7; 0 turns this off).
const DAY_MS = 86_400_000
const BATCH = 2_000
const BUSY_DELAY_MS = 2_000
const IDLE_DELAY_MS = 3_600_000

export function eventRetentionDays(value = process.env.KH_LINK_EVENT_RETENTION_DAYS): number {
  if (value === undefined || value === '') return 7
  const days = Number(value)
  return Number.isFinite(days) && days >= 0 ? days : 7
}

@Injectable()
export class EventRetentionService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout
  private cutoff = 0
  private before = 0
  private removed = 0
  private startedAt = 0
  private elapsed = 0

  constructor(private readonly database: DatabaseService) {}

  onModuleInit(): void {
    if (!eventRetentionDays()) return
    this.schedule(60_000)
  }

  onModuleDestroy(): void { if (this.timer) clearTimeout(this.timer) }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => this.tick(), delay)
    this.timer.unref()
  }

  /** One batch; answers how many events it removed. */
  tick(now = Date.now()): number {
    let removed = 0
    try {
      const days = eventRetentionDays()
      if (!days) return 0
      if (!this.cutoff) {
        this.before = now - days * DAY_MS
        this.cutoff = this.database.accountEventsCutoff(this.before)
        this.removed = 0
        this.startedAt = now
      }
      const started = Date.now()
      removed = this.cutoff ? this.database.pruneAccountEventsBelow(this.cutoff, this.before, BATCH) : 0
      this.elapsed = Date.now() - started
      if (removed && !this.removed) console.log(`[event-retention] removing events older than ${days} days (sequence below ${this.cutoff}); first batch of ${removed} took ${this.elapsed}ms`)
      this.removed += removed
      if (removed < BATCH) {
        if (this.removed) console.log(`[event-retention] removed ${this.removed} events older than ${days} days in ${Math.round((Date.now() - this.startedAt) / 1000)}s`)
        this.cutoff = 0
      }
    } catch (error) {
      console.error(`[event-retention] ${error instanceof Error ? error.message : String(error)}`)
      this.cutoff = 0
      removed = 0
    } finally {
      if (this.timer !== undefined) this.schedule(removed >= BATCH ? Math.max(BUSY_DELAY_MS, this.elapsed * 10) : IDLE_DELAY_MS)
    }
    return removed
  }
}
