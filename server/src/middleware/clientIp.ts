/**
 * The caller's real IP behind App Runner.
 *
 * Express is not set to trust proxies (and must not be: requireLocalhost in routes/admin.ts reads
 * req.ip), so req.ip is App Runner's proxy. The proxy appends the address it saw to
 * X-Forwarded-For. Anything to the left of it was sent by the caller and can be faked, so read
 * the list from the right and take the first public address.
 */

import { Request } from 'express';
import net from 'net';

function isPrivate(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT range, used inside AWS
    );
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

function normalise(raw: string): string {
  let ip = raw.trim();
  if (ip.toLowerCase().startsWith('::ffff:') && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  return ip;
}

/** The caller's public IP, or null when none can be found (e.g. local development). */
export function getClientIp(req: Request): string | null {
  const header = req.headers['x-forwarded-for'];
  const hops = (Array.isArray(header) ? header.join(',') : header || '')
    .split(',')
    .map(normalise)
    .filter((ip) => net.isIP(ip));
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!isPrivate(hops[i])) return hops[i];
  }
  const socketIp = normalise(req.socket.remoteAddress || '');
  return net.isIP(socketIp) && !isPrivate(socketIp) ? socketIp : null;
}

/**
 * Rate-limit key for an IP. An IPv6 user usually holds a whole /64, so a per-address limit
 * could be dodged by rotating addresses inside it: key IPv6 by its /64 prefix.
 */
export function ipRateLimitKey(ip: string): string {
  if (!net.isIPv6(ip)) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const missing = 8 - headParts.length - tailParts.length;
  const full = ip.includes('::') ? [...headParts, ...Array(missing).fill('0'), ...tailParts] : headParts;
  return `${full.slice(0, 4).map((p) => p || '0').join(':')}::/64`;
}
