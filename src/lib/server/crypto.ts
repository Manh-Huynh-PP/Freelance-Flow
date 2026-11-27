import 'server-only';
import { createHash } from 'node:crypto';

/**
 * ==============================================================================
 * Freelance-flow Server Cryptography Module
 * ==============================================================================
 * Implements AES-256-GCM authenticated encryption using the Web Crypto API
 * and token hashing/generation utilities.
 * 
 * Wire format: v2:<iv_base64>:<ciphertext_tag_base64>
 * IV length: 12 bytes (96 bits)
 * Tag length: 128 bits (16 bytes, appended by Web Crypto)
 * ==============================================================================
 */

export const DEFAULT_TEST_KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='; // 32 bytes base64 ('0123456789abcdef0123456789abcdef')
export const DEFAULT_TEST_SECRET = 'freelance-flow-test-session-secret-pepper-32b!';

// Safe initialization of test defaults in test runner environment
if (process.env.NODE_ENV === 'test') {
  if (!process.env.DATA_ENCRYPTION_KEY) {
    process.env.DATA_ENCRYPTION_KEY = DEFAULT_TEST_KEY;
  }
  if (!process.env.SESSION_SECRET) {
    process.env.SESSION_SECRET = DEFAULT_TEST_SECRET;
  }
}

// Safe fallback for subtle crypto in Node/jsdom environments
function getSubtleCrypto(): SubtleCrypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeCrypto = require('node:crypto');
  return (nodeCrypto.webcrypto as any).subtle;
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    return globalThis.crypto.getRandomValues(bytes);
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeCrypto = require('node:crypto');
  return (nodeCrypto.webcrypto as any).getRandomValues(bytes);
}

let cachedCryptoKey: CryptoKey | null = null;
let keyImportPromise: Promise<CryptoKey> | null = null;

/**
 * Validates and extracts the 32-byte DATA_ENCRYPTION_KEY from environment variables or custom input.
 * Fails closed immediately if missing or length is not exactly 32 bytes (256 bits).
 */
export function getEncryptionKeyBytes(rawKey?: string): Uint8Array {
  const keyToUse = rawKey !== undefined ? rawKey : process.env.DATA_ENCRYPTION_KEY;
  if (!keyToUse || keyToUse.trim() === '') {
    throw new Error('FAIL-CLOSED: DATA_ENCRYPTION_KEY environment variable is missing');
  }

  let keyBytes: Uint8Array;
  try {
    const buf = Buffer.from(keyToUse.trim(), 'base64');
    keyBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    throw new Error('FAIL-CLOSED: DATA_ENCRYPTION_KEY must be a valid base64-encoded string');
  }

  if (keyBytes.length !== 32) {
    throw new Error(
      `FAIL-CLOSED: DATA_ENCRYPTION_KEY must be exactly 32 bytes (256 bits), got ${keyBytes.length} bytes`
    );
  }

  return keyBytes;
}

/**
 * Convenience validator for external scripts and tests.
 */
export function validateEncryptionKey(rawKey?: string): void {
  getEncryptionKeyBytes(rawKey);
}

/**
 * Validates and retrieves the SESSION_SECRET environment variable.
 * Must be at least 32 characters long.
 */
export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.trim().length < 32) {
    throw new Error(
      'SESSION_SECRET environment variable is missing or shorter than 32 characters (fail-closed)'
    );
  }
  return secret.trim();
}

/**
 * Retrieves or imports the cached Web Crypto AES-GCM CryptoKey.
 */
async function getCryptoKey(): Promise<CryptoKey> {
  if (cachedCryptoKey) {
    return cachedCryptoKey;
  }

  if (!keyImportPromise) {
    const keyBytes = getEncryptionKeyBytes();
    keyImportPromise = (async () => {
      const subtle = getSubtleCrypto();
      const key = await subtle.importKey(
        'raw',
        keyBytes,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      cachedCryptoKey = key;
      return key;
    })();
  }

  return keyImportPromise;
}

/**
 * Resets the in-memory key cache. Primarily used in test suites.
 */
export function _resetKeyCache(): void {
  cachedCryptoKey = null;
  keyImportPromise = null;
}

/**
 * Base64 encoding helper compatible with Node and Web standards.
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/**
 * Base64 decoding helper compatible with Node and Web standards.
 */
function base64ToUint8Array(base64Str: string): Uint8Array {
  const buf = Buffer.from(base64Str, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

const BASE64_REGEX = /^[A-Za-z0-9+/=]+$/;

/**
 * Encrypts a plaintext string using AES-256-GCM with a fresh 12-byte random IV.
 * Returns wire format: `v2:<iv_base64>:<ciphertext_tag_base64>`.
 * 
 * If text is null, undefined, or empty string, returns an empty string.
 */
export async function encryptField(text: string | null | undefined): Promise<string> {
  if (text === null || text === undefined || text === '') {
    return '';
  }

  const key = await getCryptoKey();
  const iv = getRandomBytes(12);
  const encodedText = new TextEncoder().encode(text);
  const subtle = getSubtleCrypto();

  const encryptedBuffer = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      tagLength: 128,
    },
    key,
    encodedText
  );

  const ivBase64 = uint8ArrayToBase64(iv);
  const ctBase64 = uint8ArrayToBase64(new Uint8Array(encryptedBuffer));

  return `v2:${ivBase64}:${ctBase64}`;
}

/**
 * Decrypts a `v2:<iv_base64>:<ciphertext_tag_base64>` AES-256-GCM ciphertext.
 * 
 * Fails closed:
 * - If input does not start with `v2:`, throws an error.
 * - If authentication tag verification fails (tampered data), throws an error.
 * - Never returns corrupt plaintext or fallback string.
 * 
 * If ciphertext is null, undefined, or empty string, returns an empty string.
 */
export async function decryptField(ciphertext: string | null | undefined): Promise<string> {
  if (ciphertext === null || ciphertext === undefined || ciphertext === '') {
    return '';
  }

  if (!ciphertext.startsWith('v2:')) {
    throw new Error('Decryption failed: Invalid ciphertext format (expected v2 prefix)');
  }

  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Decryption failed: Malformed ciphertext format');
  }

  const [, ivBase64, ctBase64] = parts;
  if (!ivBase64 || !ctBase64) {
    throw new Error('Decryption failed: Empty IV or ciphertext chunk');
  }

  if (!BASE64_REGEX.test(ivBase64) || !BASE64_REGEX.test(ctBase64)) {
    throw new Error('Decryption failed: Invalid base64 characters in ciphertext or IV');
  }

  const iv = base64ToUint8Array(ivBase64);
  if (iv.length !== 12) {
    throw new Error(`Decryption failed: Invalid IV length (expected 12 bytes, got ${iv.length})`);
  }

  const ctAndTag = base64ToUint8Array(ctBase64);
  if (ctAndTag.length < 16) {
    throw new Error('Decryption failed: Ciphertext too short to contain auth tag');
  }

  const key = await getCryptoKey();
  const subtle = getSubtleCrypto();

  try {
    const decryptedBuffer = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        tagLength: 128,
      },
      key,
      ctAndTag
    );

    return new TextDecoder().decode(decryptedBuffer);
  } catch (err: any) {
    throw new Error(`Decryption failed: Authenticated tag or ciphertext mismatch (${err?.message || 'integrity check failed'})`);
  }
}

/**
 * Generates a cryptographically secure random token (256 bits of entropy).
 * Formatted as a 64-character lowercase hex string.
 */
export function randomToken(): string {
  const bytes = getRandomBytes(32);
  return Buffer.from(bytes).toString('hex');
}

/**
 * Computes the SHA-256 hash of a token combined with the server-side SESSION_SECRET pepper.
 * Returns a 64-character hex digest.
 */
export function hashToken(token: string): string {
  if (!token || typeof token !== 'string') {
    throw new Error('Token must not be empty');
  }
  const secret = getSessionSecret();
  return createHash('sha256').update(token + secret).digest('hex');
}
