import type { UserRole } from '../src/types/pos.ts';

const TOKEN_TTL_MS = 1000 * 60 * 60 * 16; // 16 hours
const PBKDF2_ITERATIONS = 100000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Ephemeral in-memory fallback signing key when SESSION_SECRET is not set via Wrangler secrets
let fallbackSecretHex: string | null = null;

function getEffectiveSessionSecret(configuredSecret?: string): string {
  if (configuredSecret && configuredSecret.trim().length >= 16) {
    return configuredSecret.trim();
  }
  if (!fallbackSecretHex) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    fallbackSecretHex = bytesToHex(bytes);
  }
  return fallbackSecretHex;
}

export interface SessionPayload {
  uid: number;
  username: string;
  role: UserRole;
  exp: number;
}

export function generateRandomHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function safeEqualString(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  return timingSafeEqualBytes(aBytes, bBytes);
}

async function derivePbkdf2Hex(password: string, saltBytes: Uint8Array, iterations: number): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltBuffer = new Uint8Array(saltBytes).buffer;
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derivedHex = await derivePbkdf2Hex(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${derivedHex}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') {
    return false;
  }
  const iterations = Number(parts[1]);
  const saltBytes = hexToBytes(parts[2]);
  const expectedBytes = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 100000 || !saltBytes || !expectedBytes) {
    return false;
  }
  const derivedHex = await derivePbkdf2Hex(password, saltBytes, iterations);
  const derivedBytes = hexToBytes(derivedHex);
  if (!derivedBytes) return false;
  return timingSafeEqualBytes(expectedBytes, derivedBytes);
}

async function hmacSignBase64Url(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function signSessionToken(
  payload: Omit<SessionPayload, 'exp'>,
  configuredSecret?: string
): Promise<string> {
  const full: SessionPayload = {
    ...payload,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(full)));
  const sig = await hmacSignBase64Url(encoded, getEffectiveSessionSecret(configuredSecret));
  return `${encoded}.${sig}`;
}

export async function verifySessionToken(
  token: string,
  configuredSecret?: string
): Promise<SessionPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = await hmacSignBase64Url(encoded, getEffectiveSessionSecret(configuredSecret));
  if (!safeEqualString(sig, expectedSig)) return null;

  const decodedBytes = base64UrlToBytes(encoded);
  if (!decodedBytes) return null;

  try {
    const parsed = JSON.parse(decoder.decode(decodedBytes)) as SessionPayload;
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

export async function hashBridgeToken(rawToken: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(rawToken));
  return bytesToHex(new Uint8Array(digest));
}

export async function generateBridgeToken(): Promise<{ rawToken: string; tokenHash: string }> {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const rawToken = `vlv_br_${bytesToHex(bytes)}`;
  const tokenHash = await hashBridgeToken(rawToken);
  return { rawToken, tokenHash };
}
