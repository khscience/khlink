import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { resolveClientIp } from './client-ip'

type Rule = {
  name: string
  method: string
  matches: (path: string) => boolean
  limit: number
  windowMs: number
  key?: (request: Request) => string
}

type Bucket = { count: number; resetAt: number }

const DEFAULT_MAX_BUCKETS = 50_000
const MAX_SUFFIX_LEN = 64

function clientAddress(request: Request): string {
  return resolveClientIp(request, 'unknown')
}

export function createRateLimitMiddleware(rules: Rule[], options?: { maxBuckets?: number }): RequestHandler {
  const buckets = new Map<string, Bucket>()
  const maxBuckets = Math.max(1, options?.maxBuckets ?? DEFAULT_MAX_BUCKETS)
  let lastPruneAt = 0

  return (request: Request, response: Response, next: NextFunction) => {
    const method = String(request.method || '').toUpperCase()
    const paths = [request.path, request.originalUrl, request.url]
      .filter(Boolean)
      .map((value) => (String(value).split('?')[0].replace(/\/+$/, '') || '/').toLowerCase())
    const matched = rules.filter((candidate) => candidate.method === method && paths.some((path) => candidate.matches(path)))
    if (!matched.length) return next()

    const now = Date.now()
    if (now - lastPruneAt > 60_000) {
      for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key)
      lastPruneAt = now
    }

    const address = clientAddress(request)
    let limited: { rule: Rule; bucket: Bucket } | null = null
    let tightest: { rule: Rule; bucket: Bucket; remaining: number } | null = null

    for (const rule of matched) {
      const suffix = rule.key ? String(rule.key(request) || '').slice(0, MAX_SUFFIX_LEN) : ''
      const key = `${rule.name}|${address}|${suffix}`
      const current = buckets.get(key)
      let bucket: Bucket
      if (current && current.resetAt > now) {
        bucket = current
      } else {
        if (current) buckets.delete(key)
        if (buckets.size >= maxBuckets) {
          for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
          while (buckets.size >= maxBuckets) {
            const oldest = buckets.keys().next().value
            if (oldest === undefined) break
            buckets.delete(oldest)
          }
        }
        bucket = { count: 0, resetAt: now + rule.windowMs }
      }
      bucket.count += 1
      buckets.set(key, bucket)
      const remaining = Math.max(0, rule.limit - bucket.count)
      if (!tightest || remaining < tightest.remaining) tightest = { rule, bucket, remaining }
      if (bucket.count > rule.limit && !limited) limited = { rule, bucket }
    }

    const report = limited || tightest!
    response.setHeader('X-RateLimit-Limit', String(report.rule.limit))
    response.setHeader('X-RateLimit-Remaining', String(Math.max(0, report.rule.limit - report.bucket.count)))
    response.setHeader('X-RateLimit-Reset', String(Math.ceil(report.bucket.resetAt / 1000)))
    if (limited) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil((limited.bucket.resetAt - now) / 1000))))
      response.status(429).json({ code: 'rate_limited', message: '请求过于频繁，请稍后再试' })
      return
    }
    next()
  }
}

function pairingPollId(request: Request): string {
  const paramId = request.params?.id
  if (typeof paramId === 'string' && paramId) return paramId.slice(0, MAX_SUFFIX_LEN)
  const raw = String(request.path || request.originalUrl || request.url || '').split('?')[0]
  const match = /(?:^|\/)v2\/pairing\/([^/]+)\/poll\/?$/i.exec(raw)
  return (match?.[1] || '').slice(0, MAX_SUFFIX_LEN)
}

export const v2RateLimitRules: Rule[] = [
  { name: 'v2-oauth-authorization', method: 'POST', matches: (path) => path.endsWith('/api/v2/session/oauth/authorization') || path.endsWith('/v2/session/oauth/authorization'), limit: 20, windowMs: 60_000 },
  { name: 'v2-oauth-complete', method: 'POST', matches: (path) => path.endsWith('/api/v2/session/oauth/complete') || path.endsWith('/v2/session/oauth/complete'), limit: 10, windowMs: 60_000 },
  { name: 'v2-identity-authorization', method: 'POST', matches: (path) => path.endsWith('/api/v2/identity/authorization') || path.endsWith('/v2/identity/authorization'), limit: 20, windowMs: 60_000 },
  { name: 'v2-identity-callback', method: 'POST', matches: (path) => path.endsWith('/api/v2/identity/callback') || path.endsWith('/v2/identity/callback'), limit: 10, windowMs: 60_000 },
  { name: 'v2-session-refresh', method: 'POST', matches: (path) => path.endsWith('/api/v2/session/refresh') || path.endsWith('/v2/session/refresh'), limit: 20, windowMs: 60_000 },
  { name: 'v2-pairing-claim', method: 'POST', matches: (path) => path.endsWith('/api/v2/pairing/claim') || path.endsWith('/v2/pairing/claim'), limit: 20, windowMs: 60_000 },
  { name: 'v1-auth-challenge', method: 'POST', matches: (path) => path.endsWith('/api/v1/auth/challenge') || path.endsWith('/v1/auth/challenge'), limit: 30, windowMs: 60_000 },
  { name: 'v1-auth-login', method: 'POST', matches: (path) => path.endsWith('/api/v1/auth/login') || path.endsWith('/v1/auth/login'), limit: 15, windowMs: 60_000 },
  { name: 'v1-auth-refresh', method: 'POST', matches: (path) => path.endsWith('/api/v1/auth/refresh') || path.endsWith('/v1/auth/refresh'), limit: 30, windowMs: 60_000 },
  { name: 'v2-pairing-poll-ip', method: 'POST', matches: (path) => /(?:^|\/)v2\/pairing\/[^/]+\/poll$/.test(path), limit: 240, windowMs: 60_000 },
  { name: 'v2-pairing-poll', method: 'POST', matches: (path) => /(?:^|\/)v2\/pairing\/[^/]+\/poll$/.test(path), limit: 120, windowMs: 60_000,
    key: pairingPollId },
]
