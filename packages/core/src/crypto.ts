import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

const AES_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function generateMasterKekHex(): string {
  return randomBytes(32).toString('hex');
}

function parseHexKey(hexKey: string): Buffer {
  const clean = hexKey.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error('Encryption key must be exactly 64 hex characters (32 bytes).');
  }
  return Buffer.from(clean, 'hex');
}

export function encryptWithKey(plaintext: string, keyBuf: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES_ALGO, keyBuf, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decryptWithKey(encoded: string, keyBuf: Buffer): string {
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length < IV_BYTES + TAG_BYTES) {
    throw new Error('Encrypted payload is malformed.');
  }
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(AES_ALGO, keyBuf, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function generateWrappedTenantDek(masterKekHex: string): string {
  const dekHex = randomBytes(32).toString('hex');
  return encryptWithKey(dekHex, parseHexKey(masterKekHex));
}

export function unwrapTenantDek(wrappedDek: string, masterKekHex: string): Buffer {
  const dekHex = decryptWithKey(wrappedDek, parseHexKey(masterKekHex));
  return parseHexKey(dekHex);
}

export function encryptTenantSecret(
  plaintext: string,
  wrappedDek: string,
  masterKekHex: string,
): string {
  const dek = unwrapTenantDek(wrappedDek, masterKekHex);
  return encryptWithKey(plaintext, dek);
}

export function decryptTenantSecret(
  ciphertext: string,
  wrappedDek: string,
  masterKekHex: string,
): string {
  const dek = unwrapTenantDek(wrappedDek, masterKekHex);
  return decryptWithKey(ciphertext, dek);
}

export function encryptWithMasterKey(plaintext: string, masterKekHex: string): string {
  return encryptWithKey(plaintext, parseHexKey(masterKekHex));
}

export function decryptWithMasterKey(ciphertext: string, masterKekHex: string): string {
  return decryptWithKey(ciphertext, parseHexKey(masterKekHex));
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyWebhookSignature(
  secret: string,
  timestampIso: string,
  rawBody: string,
  providedHeader: string,
  maxSkewSeconds = 300,
  nowMs = Date.now(),
): boolean {
  const parsedTs = Date.parse(timestampIso);
  if (!Number.isFinite(parsedTs)) return false;
  if (Math.abs(nowMs - parsedTs) > maxSkewSeconds * 1000) return false;

  const expected = `sha256=${hmacSha256Hex(secret, `${timestampIso}.${rawBody}`)}`;
  return timingSafeEqualStr(expected, providedHeader.trim());
}

export function generateToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function generateApiKey(): {
  plaintextKey: string;
  keyPrefix: string;
  keyHashSha256: string;
} {
  const raw = randomBytes(32).toString('base64url');
  const plaintextKey = `ta_live_${raw}`;
  return {
    plaintextKey,
    keyPrefix: plaintextKey.slice(0, 14),
    keyHashSha256: sha256Hex(plaintextKey),
  };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1]!;
  const expectedHex = parts[2]!;
  const actualHex = scryptSync(password, salt, 64).toString('hex');
  return timingSafeEqualStr(expectedHex, actualHex);
}

// =============================================================================
// RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30s period) — pure node:crypto
// =============================================================================

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Invalid base32 character in TOTP secret.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(
  rawSeedOrUri: string,
  nowMs = Date.now(),
  defaultPeriodSeconds = 30,
  defaultDigits = 6,
): { code: string; secondsRemaining: number; validUntil: string } {
  let base32Secret = rawSeedOrUri.trim();
  let periodSeconds = defaultPeriodSeconds;
  let digits = defaultDigits;
  let algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1';

  if (base32Secret.toLowerCase().startsWith('otpauth://')) {
    const parsed = new URL(base32Secret);
    base32Secret = parsed.searchParams.get('secret')?.trim() ?? '';
    const p = Number(parsed.searchParams.get('period'));
    if (Number.isInteger(p) && p >= 10 && p <= 120) periodSeconds = p;
    const d = Number(parsed.searchParams.get('digits'));
    if (d === 6 || d === 8) digits = d;
    const alg = (parsed.searchParams.get('algorithm') ?? 'sha1').toLowerCase();
    if (alg === 'sha256' || alg === 'sha512' || alg === 'sha1') algorithm = alg;
  }

  const key = decodeBase32(base32Secret);
  if (key.length === 0) {
    throw new Error('TOTP secret must not be empty.');
  }
  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSeconds / periodSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const digest = createHmac(algorithm, key).update(counterBuf).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);

  const code = String(binary % 10 ** digits).padStart(digits, '0');
  const nextBoundarySec = (counter + 1) * periodSeconds;
  const secondsRemaining = Math.max(1, nextBoundarySec - epochSeconds);

  return {
    code,
    secondsRemaining,
    validUntil: new Date(nextBoundarySec * 1000).toISOString(),
  };
}

export function generateTotpSecretBase32(byteLength = 20): string {
  const buf = randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

export function verifyTotpCode(
  rawSeedOrUri: string,
  suppliedCode: string,
  nowMs = Date.now(),
  windowSteps = 1,
): boolean {
  const clean = suppliedCode.replace(/[\s-]/g, '');
  if (!/^\d{6,8}$/.test(clean)) return false;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    try {
      const candidate = generateTotpCode(rawSeedOrUri, nowMs + delta * 30_000);
      if (timingSafeEqualStr(candidate.code, clean)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function buildOtpAuthUri(issuer: string, accountEmail: string, base32Secret: string): string {
  const cleanIssuer = issuer.trim() || 'True Autonomy';
  const label = encodeURIComponent(`${cleanIssuer}:${accountEmail.trim().toLowerCase()}`);
  const iss = encodeURIComponent(cleanIssuer);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(base32Secret)}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

// =============================================================================
// Secret Scrubbing for Audit Logs & Metadata (never persist raw credentials)
// =============================================================================

const SENSITIVE_KEY_RE =
  /(password|passwd|totp_?seed|totp_?secret|attach_?token|portal_?token|hq_?run_?token|bot_?token|session_?token|access_?token|device_?key|private_?key|api_?key|secret|authorization|credential|card_?number|cvv|cvc)/i;

export function scrubSecrets<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubSecrets(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = scrubSecrets(v);
    }
  }
  return out as T;
}
