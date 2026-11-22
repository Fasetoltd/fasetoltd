import crypto from 'crypto';
import type { UserRole } from '../src/types/pos.ts';

let fallbackSessionSecret = crypto.randomBytes(32).toString('hex');

export function configureFallbackSessionSecret(secret: string): void {
  if (secret && secret.trim().length >= 32) {
    fallbackSessionSecret = secret.trim();
  }
}

function getSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  return fallbackSessionSecret;
}

const TOKEN_TTL_MS = 1000 * 60 * 60 * 16; // 16 hours

export interface SessionPayload {
  uid: number;
  username: string;
  role: UserRole;
  exp: number;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

export function safeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function signSessionToken(payload: Omit<SessionPayload, 'exp'>): string {
  const full: SessionPayload = {
    ...payload,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  if (!safeEqualString(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.uid !== 'number' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    if (parsed.role !== 'admin' && parsed.role !== 'salesperson') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function generateBridgeToken(): { rawToken: string; tokenHash: string } {
  const rawToken = `vlv_br_${crypto.randomBytes(24).toString('hex')}`;
  const tokenHash = hashBridgeToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashBridgeToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}
