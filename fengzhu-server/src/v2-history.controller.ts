import { BadRequestException, Body, Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common'
import { DatabaseService } from './database.service'
import { V2AuthGuard, type V2Request } from './v2-auth.guard'
import { largeRowBytes } from './traffic.middleware'

/** Lets the traffic count split large rows (images) out of a history read. */
function noteLargeRows(req: V2Request, rows: unknown): void {
  const locals = (req as V2Request & { res?: { locals?: Record<string, unknown> } }).res?.locals
  if (locals) locals.largeHistoryBytes = largeRowBytes(rows)
}

function bounded(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(1, Math.min(max, Math.trunc(parsed))) : fallback
}

const DELETED_MARGIN_MS = 5 * 60 * 1000
const MAX_ID_LEN = 256
const MAX_NONCE_LEN = 256
const MAX_THREAD_CIPHERTEXT_BYTES = 256 * 1024
const MAX_ITEM_CIPHERTEXT_BYTES = 10 * 1024 * 1024
const MAX_ITEM_BATCH = 100

function validateThreadBody(body: unknown, connectorId: string): { id: string; connectorId: string; nonce: string; ciphertext: string; archived: boolean; updatedAt: number } {
  if (!body || typeof body !== 'object') throw new BadRequestException('Invalid thread')
  const raw = body as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id || raw.id.length > MAX_ID_LEN) throw new BadRequestException('Invalid thread id')
  if (typeof connectorId !== 'string' || !connectorId || connectorId.length > MAX_ID_LEN) throw new BadRequestException('Invalid connector id')
  if (typeof raw.nonce !== 'string' || !raw.nonce || raw.nonce.length > MAX_NONCE_LEN) throw new BadRequestException('Invalid thread nonce')
  if (typeof raw.ciphertext !== 'string' || Buffer.byteLength(raw.ciphertext, 'utf8') > MAX_THREAD_CIPHERTEXT_BYTES) throw new BadRequestException('Invalid thread ciphertext')
  if (raw.archived !== undefined && typeof raw.archived !== 'boolean') throw new BadRequestException('Invalid archived flag')
  if (raw.updatedAt !== undefined && (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || !Number.isInteger(raw.updatedAt) || raw.updatedAt < 0)) {
    throw new BadRequestException('Invalid updatedAt')
  }
  return {
    id: raw.id,
    connectorId,
    nonce: raw.nonce,
    ciphertext: raw.ciphertext,
    archived: raw.archived === true,
    updatedAt: typeof raw.updatedAt === 'number' && raw.updatedAt > 0 ? raw.updatedAt : Date.now(),
  }
}

function validateItemsBody(threadId: string, body: unknown): Array<{ id: string; order: number; nonce: string; ciphertext: string; createdAt: number }> {
  if (typeof threadId !== 'string' || !threadId || threadId.length > MAX_ID_LEN) throw new BadRequestException('Invalid thread id')
  if (!body || typeof body !== 'object') throw new BadRequestException('Invalid batch')
  const rawItems = (body as { items?: unknown }).items
  if (!Array.isArray(rawItems) || rawItems.length > MAX_ITEM_BATCH) throw new BadRequestException('Invalid batch')
  const validated: Array<{ id: string; order: number; nonce: string; ciphertext: string; createdAt: number }> = []
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') throw new BadRequestException('Invalid item')
    const item = entry as Record<string, unknown>
    if (typeof item.id !== 'string' || !item.id || item.id.length > MAX_ID_LEN) throw new BadRequestException('Invalid item id')
    if (typeof item.nonce !== 'string' || !item.nonce || item.nonce.length > MAX_NONCE_LEN) throw new BadRequestException('Invalid item nonce')
    if (typeof item.ciphertext !== 'string' || Buffer.byteLength(item.ciphertext, 'utf8') > MAX_ITEM_CIPHERTEXT_BYTES) throw new BadRequestException('Invalid item ciphertext')
    if (typeof item.order !== 'number' || !Number.isFinite(item.order) || !Number.isInteger(item.order)) throw new BadRequestException('Invalid item order')
    if (typeof item.createdAt !== 'number' || !Number.isFinite(item.createdAt) || !Number.isInteger(item.createdAt)) throw new BadRequestException('Invalid item createdAt')
    validated.push({ id: item.id, order: item.order, nonce: item.nonce, ciphertext: item.ciphertext, createdAt: item.createdAt })
  }
  return validated
}

@Controller('v2/history')
@UseGuards(V2AuthGuard)
export class V2HistoryController {
  constructor(private readonly database: DatabaseService) {}

  @Get('threads')
  threads(@Req() req: V2Request, @Query('before') before?: string, @Query('limit') limit?: string, @Query('since') since?: string): object {
    const account = req.accountClaims.sub
    // Only what changed since the phone's cursor, with deletions of the last
    // few minutes around it (stamped with the clock, not the cursor).
    const sinceAt = since !== undefined ? Number(since) : NaN
    if (Number.isFinite(sinceAt) && sinceAt >= 0) {
      const page = this.database.listAccountThreadsChangedSince(account, sinceAt, bounded(limit, 30, 100))
      return { ...page, deleted: this.database.listAccountDeletedThreadsSince(account, sinceAt - DELETED_MARGIN_MS) }
    }
    // The cursor is read before the page, so a row stored in between is
    // fetched again rather than missed.
    const cursor = before ? undefined : this.database.accountThreadsCursor(account)
    const beforeValue = before ? Number(before) : null
    if (beforeValue !== null && !Number.isFinite(beforeValue)) throw new BadRequestException('Invalid before')
    const page = this.database.listAccountThreadsPage(account, beforeValue, bounded(limit, 30, 100))
    // The first page also names conversations deleted on the relay, so phones
    // drop their copies (older apps ignore the field), and gives the cursor
    // to ask for changes from.
    return before
      ? { items: page.items, hasMore: page.hasMore }
      : { items: page.items, hasMore: page.hasMore, deleted: this.database.listAccountDeletedThreads(account), cursor }
  }

  @Put('threads')
  putThread(@Req() req: V2Request, @Body() body: { id: string; nonce: string; ciphertext: string; archived?: boolean; updatedAt?: number }): object {
    if (req.accountClaims.type !== 'connector') throw new BadRequestException('Only connector can sync history')
    const validated = validateThreadBody(body, req.accountClaims.deviceId)
    const saved = this.database.upsertAccountThread(req.accountClaims.sub, validated)
    // A deleted conversation re-sent unchanged is accepted and dropped.
    return { saved }
  }

  @Get('threads/:threadId/items')
  items(@Req() req: V2Request, @Param('threadId') threadId: string, @Query('before') before?: string,
    @Query('after') after?: string, @Query('limit') limit?: string, @Query('changedSince') changedSince?: string): object {
    if (before !== undefined && after !== undefined) throw new BadRequestException('Use before or after, not both')
    const pageLimit = bounded(limit, 30, 100)
    // An open conversation's refresh: only the items stored since the phone's
    // cursor (new ones and ones changed in place).
    if (changedSince !== undefined) {
      const since = Number(changedSince)
      if (!Number.isFinite(since) || since < 0) throw new BadRequestException('Invalid changedSince')
      const page = this.database.listAccountItemsChangedSince(req.accountClaims.sub, threadId, since, pageLimit)
      const trimmed = this.database.accountThreadTrimmedBefore(req.accountClaims.sub, threadId)
      noteLargeRows(req, (page as { items?: unknown }).items)
      return { ...page, ...(trimmed !== null ? { trimmedBefore: trimmed } : {}) }
    }
    // Taken before the rows: an item stored meanwhile is still after it.
    const cursor = this.database.accountItemsCursor(req.accountClaims.sub)
    const beforeValue = before ? Number(before) : null
    const afterValue = after ? Number(after) : null
    if (beforeValue !== null && !Number.isFinite(beforeValue)) throw new BadRequestException('Invalid before')
    if (afterValue !== null && !Number.isFinite(afterValue)) throw new BadRequestException('Invalid after')
    const page = this.database.listAccountItemsPage(req.accountClaims.sub, threadId, beforeValue, pageLimit, afterValue)
    // Older items removed by a clean-up: phones drop their copies below the
    // cut and say so instead of paging further (older apps ignore it).
    const trimmedBefore = this.database.accountThreadTrimmedBefore(req.accountClaims.sub, threadId)
    noteLargeRows(req, page.items)
    return { items: page.items, hasMore: page.hasMore, cursor, ...(trimmedBefore !== null ? { trimmedBefore } : {}) }
  }

  @Put('threads/:threadId/items')
  putItems(@Req() req: V2Request, @Param('threadId') threadId: string,
    @Body() body: { items: Array<{ id: string; order: number; nonce: string; ciphertext: string; createdAt: number }> }): object {
    if (req.accountClaims.type !== 'connector') throw new BadRequestException('Only connector can sync history')
    const validated = validateItemsBody(threadId, body)
    return { saved: this.database.upsertAccountItems(req.accountClaims.sub, threadId, validated) }
  }
}
