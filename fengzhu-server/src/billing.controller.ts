import { BadRequestException, Body, Controller, Headers, Post, UnauthorizedException } from '@nestjs/common'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { serviceSecret } from './admin.guard'
import { DatabaseService } from './database.service'
import type { MembershipState } from './types'

@Controller('v2/billing')
export class BillingController {
  constructor(private readonly database: DatabaseService) {}

  private validate(body: BillingInput): { expiresAt?: number; timestamp: number } {
    if (!body || typeof body !== 'object') throw new BadRequestException('Invalid billing payload')
    const states: MembershipState[] = ['active', 'expiring', 'expired', 'payment_pending', 'account_exception', 'unavailable']
    if ((!body.subject && !/^[a-zA-Z0-9._:-]{1,160}$/.test(body.accountId || '')) || (body.subject !== undefined && !/^[1-9]\d{0,19}$/.test(body.subject)) || !/^[a-zA-Z0-9._:-]{1,160}$/.test(body.eventId || '')) {
      throw new BadRequestException('Invalid billing identity')
    }
    if (!states.includes(body.state)) throw new BadRequestException('Invalid membership state')
    const timestamp = Number(body.timestamp)
    if (!Number.isFinite(timestamp)) throw new BadRequestException('Invalid billing timestamp')
    if (Math.abs(Date.now() - timestamp) > 5 * 60_000) throw new UnauthorizedException('Billing event expired')
    if (body.plan !== undefined && (typeof body.plan !== 'string' || body.plan.length > 200 || body.plan.includes('|'))) {
      throw new BadRequestException('Invalid billing plan')
    }
    if (body.subscriptionId !== undefined && (typeof body.subscriptionId !== 'string' || !/^[a-zA-Z0-9._:-]{1,200}$/.test(body.subscriptionId))) {
      throw new BadRequestException('Invalid subscription')
    }
    let expiresAt: number | undefined
    if (body.expiresAt !== undefined) {
      if (typeof body.expiresAt !== 'number' && !(typeof body.expiresAt === 'string' && /^\d+$/.test(body.expiresAt))) {
        throw new BadRequestException('Invalid expiry')
      }
      const parsed = Number(body.expiresAt)
      if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new BadRequestException('Invalid expiry')
      }
      expiresAt = parsed
    }
    if (body.subject && (!Number.isSafeInteger(body.occurredAt) || Number(body.occurredAt) <= 0 || Number(body.occurredAt) > Date.now() + 300_000)) throw new BadRequestException('Invalid event time')
    return { expiresAt, timestamp: Math.trunc(timestamp) }
  }

  @Post('webhook')
  webhook(@Headers('x-khlink-signature') signature: string | undefined,
    @Body() body: BillingInput): object {
    const secret = serviceSecret(body?.subject ? 'KH_LINK_BILLING_SITE_SECRET' : 'KH_LINK_BILLING_WEBHOOK_SECRET')
    if (secret.length < 32) throw new UnauthorizedException('Invalid billing event')
    const { expiresAt, timestamp } = this.validate(body)
    const payload = billingPayload(body)
    const expected = createHmac('sha256', secret).update(payload).digest('hex')
    const actualBuf = Buffer.from(signature || '')
    const expectedBuf = Buffer.from(expected)
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) throw new UnauthorizedException('Invalid billing signature')
    if (body.subject) {
      const stable = [body.subject, body.state, body.plan || '', expiresAt ?? '', body.subscriptionId || '', body.eventId, body.occurredAt].join('|')
      try {
        return this.database.applySubjectEntitlement(body.subject, { state: body.state, plan: body.plan, expiresAt,
          providerSubscriptionId: body.subscriptionId, providerEventId: body.eventId, updatedAt: body.occurredAt! }, createHash('sha256').update(stable).digest('hex'))
      } catch { throw new BadRequestException('Billing event identity conflict') }
    }
    if (!this.database.getAccount(body.accountId!)) throw new UnauthorizedException('Unknown account')
    const stable = [body.accountId, body.state, body.plan || '', expiresAt ?? '', body.subscriptionId || '', body.eventId].join('|')
    try {
      return this.database.applyAccountEntitlement(body.accountId!, { state: body.state, plan: body.plan, expiresAt,
        providerSubscriptionId: body.subscriptionId, providerEventId: body.eventId, updatedAt: timestamp }, createHash('sha256').update(stable).digest('hex'))
    } catch { throw new BadRequestException('Billing event identity conflict') }
  }
}

export interface BillingInput {
  accountId?: string; subject?: string; state: MembershipState; plan?: string; expiresAt?: number; subscriptionId?: string;
  eventId: string; timestamp: number; occurredAt?: number
}

export function billingPayload(body: BillingInput): string {
  const fields = [body.subject ? `subject:${body.subject}` : body.accountId, body.state, body.plan || '', body.expiresAt || '', body.subscriptionId || '', body.eventId, body.timestamp]
  if (body.subject) fields.push(body.occurredAt!)
  return fields.join('|')
}
