import { BadRequestException, Body, Controller, Get, Param, Put, Query, Req, UseGuards } from '@nestjs/common'
import { AuthGuard, type AuthRequest } from './auth.guard'
import { DatabaseService } from './database.service'

function bounded(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(1, Math.min(max, Math.trunc(parsed))) : fallback
}

const MAX_ID_LEN = 256
const MAX_NONCE_LEN = 256
const MAX_THREAD_CIPHERTEXT_BYTES = 256 * 1024
const MAX_ITEM_CIPHERTEXT_BYTES = 10 * 1024 * 1024
const MAX_ITEM_BATCH = 100

@Controller('v1/history')
@UseGuards(AuthGuard)
export class HistoryController {
  constructor(private readonly database: DatabaseService) {}

  @Get('threads')
  threads(@Query('before') before: string | undefined, @Query('limit') limit: string | undefined): object {
    const beforeValue = before ? Number(before) : null
    if (beforeValue !== null && !Number.isFinite(beforeValue)) throw new BadRequestException('Invalid before')
    return { items: this.database.listThreads(beforeValue, bounded(limit, 30, 100)) }
  }

  @Put('threads')
  putThread(@Req() req: AuthRequest, @Body() body: { id: string; nonce: string; ciphertext: string; archived?: boolean; updatedAt?: number }): object {
    if (req.claims.type !== 'connector') throw new BadRequestException('Only connector can sync history')
    if (!body || typeof body !== 'object') throw new BadRequestException('Invalid thread')
    if (typeof body.id !== 'string' || !body.id || body.id.length > MAX_ID_LEN) throw new BadRequestException('Invalid thread id')
    if (typeof req.claims.deviceId !== 'string' || !req.claims.deviceId || req.claims.deviceId.length > MAX_ID_LEN) throw new BadRequestException('Invalid connector id')
    if (typeof body.nonce !== 'string' || !body.nonce || body.nonce.length > MAX_NONCE_LEN) throw new BadRequestException('Invalid thread nonce')
    if (typeof body.ciphertext !== 'string' || Buffer.byteLength(body.ciphertext, 'utf8') > MAX_THREAD_CIPHERTEXT_BYTES) throw new BadRequestException('Invalid thread ciphertext')
    if (body.archived !== undefined && typeof body.archived !== 'boolean') throw new BadRequestException('Invalid archived flag')
    if (body.updatedAt !== undefined && (typeof body.updatedAt !== 'number' || !Number.isFinite(body.updatedAt) || !Number.isInteger(body.updatedAt) || body.updatedAt < 0)) {
      throw new BadRequestException('Invalid updatedAt')
    }
    this.database.upsertThread({ id: body.id, connectorId: req.claims.deviceId, nonce: body.nonce,
      ciphertext: body.ciphertext, archived: body.archived === true, updatedAt: body.updatedAt || Date.now() })
    return { saved: true }
  }

  @Get('threads/:threadId/items')
  items(@Param('threadId') threadId: string, @Query('before') before: string | undefined,
    @Query('after') after: string | undefined, @Query('limit') limit: string | undefined): object {
    if (before !== undefined && after !== undefined) throw new BadRequestException('Use before or after, not both')
    const pageLimit = bounded(limit, 30, 100)
    const beforeValue = before ? Number(before) : null
    const afterValue = after ? Number(after) : null
    if (beforeValue !== null && !Number.isFinite(beforeValue)) throw new BadRequestException('Invalid before')
    if (afterValue !== null && !Number.isFinite(afterValue)) throw new BadRequestException('Invalid after')
    const rows = this.database.listItems(threadId, beforeValue, pageLimit + 1, afterValue)
    return { items: rows.slice(0, pageLimit), hasMore: rows.length > pageLimit }
  }

  @Put('threads/:threadId/items')
  putItems(@Req() req: AuthRequest, @Param('threadId') threadId: string,
    @Body() body: { items: Array<{ id: string; order: number; nonce: string; ciphertext: string; createdAt: number }> }): object {
    if (req.claims.type !== 'connector') throw new BadRequestException('Only connector can sync history')
    if (typeof threadId !== 'string' || !threadId || threadId.length > MAX_ID_LEN) throw new BadRequestException('Invalid thread id')
    if (!body || typeof body !== 'object' || !Array.isArray(body.items) || body.items.length > MAX_ITEM_BATCH) throw new BadRequestException('Invalid batch')
    for (const item of body.items) {
      if (!item || typeof item !== 'object') throw new BadRequestException('Invalid item')
      if (typeof item.id !== 'string' || !item.id || item.id.length > MAX_ID_LEN) throw new BadRequestException('Invalid item id')
      if (typeof item.nonce !== 'string' || !item.nonce || item.nonce.length > MAX_NONCE_LEN) throw new BadRequestException('Invalid item nonce')
      if (typeof item.ciphertext !== 'string' || Buffer.byteLength(item.ciphertext, 'utf8') > MAX_ITEM_CIPHERTEXT_BYTES) throw new BadRequestException('Invalid item ciphertext')
      if (typeof item.order !== 'number' || !Number.isFinite(item.order) || !Number.isInteger(item.order)) throw new BadRequestException('Invalid item order')
      if (typeof item.createdAt !== 'number' || !Number.isFinite(item.createdAt) || !Number.isInteger(item.createdAt)) throw new BadRequestException('Invalid item createdAt')
    }
    this.database.upsertItems(threadId, body.items)
    return { saved: body.items.length }
  }
}
