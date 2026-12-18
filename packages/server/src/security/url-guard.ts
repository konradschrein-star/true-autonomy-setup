import net from 'node:net';

/**
 * Strictly parses a canonical dotted-decimal IPv4 address (no leading zeros, octal, or hex).
 */
export function parseStrictIpv4(input: string): [number, number, number, number] | null {
  const parts = input.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

export function isPrivateOrMetadataHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean === '0.0.0.0' ||
    clean === '::' ||
    clean === '::1' ||
    clean === '::0' ||
    clean.startsWith('::ffff:') ||
    clean.startsWith('0:0:0:0:0:ffff:') ||
    clean.startsWith('fe80:') ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean === 'metadata.google.internal'
  ) {
    return true;
  }

  // Reject numeric/octal/hex IPv4 obfuscations like 0177.0.0.1, 2130706433, 0x7f000001
  if (/^(0x[0-9a-f]+|\d+)$/i.test(clean)) return true;
  if (/^[0-9a-fx.]+$/i.test(clean) && !parseStrictIpv4(clean)) return true;

  const ipv4 = parseStrictIpv4(clean);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  }

  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
  }

  return false;
}

/**
 * Validates an outbound HTTP(S) URL against SSRF.
 * - Always rejects non-HTTP(S) schemes and cloud metadata IPs (169.254.0.0/16, metadata.google.internal).
 * - Rejects loopback, RFC1918, and CGNAT/Tailscale addresses unless `allowPrivateTargets` is true.
 */
export function assertSafeOutboundUrl(
  rawUrl: string,
  options: { allowPrivateTargets: boolean; label?: string },
): string {
  const label = options.label ?? 'URL';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label}.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http:// or https://.`);
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === '0.0.0.0' || host === '::' || host === 'metadata.google.internal') {
    throw new Error(`${label} target host is blocked by SSRF policy.`);
  }

  // Always block AWS/GCP/Azure link-local metadata IPv4 & IPv6-mapped metadata
  if (
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host.startsWith('::ffff:') ||
    host.startsWith('0:0:0:0:0:ffff:')
  ) {
    throw new Error(`${label} target host is blocked by SSRF policy.`);
  }

  // Always reject numeric/octal/hex IP obfuscations
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host) || (/^[0-9a-fx.]+$/i.test(host) && !parseStrictIpv4(host))) {
    throw new Error(`${label} target host is not a valid canonical hostname or IP.`);
  }

  if (!options.allowPrivateTargets && isPrivateOrMetadataHost(host)) {
    throw new Error(`${label} cannot target private or loopback networks in multi-tenant mode.`);
  }

  return parsed.toString();
}
