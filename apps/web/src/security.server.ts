export function documentHeaders(nonce: string, lab: boolean, development: boolean) {
  const rules = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' 'nonce-" + nonce + "'",
    "style-src 'self'" + (development ? " 'unsafe-inline'" : ''),
    "img-src 'self' data:" + (lab ? ' blob:' : ''),
    "connect-src 'self'" + (development ? ' ws: wss:' : ''),
    "worker-src 'self'" + (lab ? ' blob:' : ''),
  ]
  return {
    'Content-Security-Policy': rules.join('; '),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'X-Content-Type-Options': 'nosniff',
  }
}
