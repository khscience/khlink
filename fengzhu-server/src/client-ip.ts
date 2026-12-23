const DEFAULT_TRUSTED_PROXIES = ['127.0.0.1', '::1', '::ffff:127.0.0.1']

function trustedProxies(): string[] {
  const raw = process.env.KH_LINK_TRUSTED_PROXIES
  if (raw === undefined || !raw.trim()) return DEFAULT_TRUSTED_PROXIES
  if (raw.trim().toLowerCase() === 'none') return []
  return raw.split(',').map((value) => value.trim()).filter(Boolean)
}

export function isTrustedProxy(remoteAddress: string | undefined): boolean {
  if (typeof remoteAddress !== 'string' || !remoteAddress.trim()) return false
  return trustedProxies().includes(remoteAddress.trim())
}

/**
 * Resolves the client IP address, trusting `x-real-ip` / `x-forwarded-for`
 * (single string, non-array) ONLY when the immediate peer is a trusted proxy
 * (loopback by default, overridable via `KH_LINK_TRUSTED_PROXIES`).
 */
export function resolveClientIp(
  request: { headers?: Record<string, unknown>; socket?: { remoteAddress?: string } },
  fallback = '',
): string {
  const remote = typeof request.socket?.remoteAddress === 'string' ? request.socket.remoteAddress.trim() : ''
  if (isTrustedProxy(remote)) {
    const realIp = request.headers?.['x-real-ip']
    if (typeof realIp === 'string') {
      const trimmed = realIp.trim()
      if (trimmed && !trimmed.includes(',')) return trimmed
    }
    const forwarded = request.headers?.['x-forwarded-for']
    if (typeof forwarded === 'string') {
      const proxies = trustedProxies()
      const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean)
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        if (!proxies.includes(parts[i])) return parts[i]
      }
      if (parts.length) return parts[0]
    }
  }
  return remote || fallback
}
