import { describe, it, expect, beforeAll } from 'vitest';
import {
  loadCryptoModule,
  SpecCryptoOracle,
  TEST_ENCRYPTION_KEY_BASE64,
  TEST_SESSION_SECRET,
} from './test-harness';

describe('Server Cryptography Suite (src/tests/server/crypto.test.ts)', () => {
  let cryptoMod: any;
  const oracle = new SpecCryptoOracle();

  beforeAll(async () => {
    cryptoMod = await loadCryptoModule();
  });

  describe('AES-256-GCM Encryption / Decryption Roundtrip', () => {
    it('TC-CRYPTO-01: should encrypt and decrypt standard ASCII strings correctly', async () => {
      const plaintext = 'Freelance Flow Project Management Confidential Client Note';
      const encrypted = await cryptoMod.encryptField(plaintext);

      expect(encrypted).toBeTruthy();
      expect(encrypted).toMatch(/^v2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);

      const decrypted = await cryptoMod.decryptField(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it('TC-CRYPTO-02: should encrypt and decrypt Vietnamese unicode strings correctly', async () => {
      const plaintext = 'Hợp đồng thiết kế hệ thống Freelance-flow cho khách hàng Doanh Nghiệp Việt Nam 100% bảo mật';
      const encrypted = await cryptoMod.encryptField(plaintext);

      expect(encrypted).toMatch(/^v2:/);
      const decrypted = await cryptoMod.decryptField(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it('TC-CRYPTO-03: should encrypt and decrypt complex JSON-stringified payloads', async () => {
      const payload = JSON.stringify({
        clientId: 'client-uuid-1234',
        financials: { total: 50000000, currency: 'VND', taxCode: '0314567890' },
        contacts: ['manh@example.com', 'admin@flow.dev'],
      });

      const encrypted = await cryptoMod.encryptField(payload);
      const decrypted = await cryptoMod.decryptField(encrypted);

      expect(decrypted).toBe(payload);
      expect(JSON.parse(decrypted)).toEqual(JSON.parse(payload));
    });

    it('TC-CRYPTO-04: should handle null, undefined, and empty string safely', async () => {
      expect(await cryptoMod.encryptField(null)).toBe('');
      expect(await cryptoMod.encryptField(undefined)).toBe('');
      expect(await cryptoMod.encryptField('')).toBe('');

      expect(await cryptoMod.decryptField(null)).toBe('');
      expect(await cryptoMod.decryptField(undefined)).toBe('');
      expect(await cryptoMod.decryptField('')).toBe('');
    });
  });

  describe('Random IV Uniqueness & Format Invariants', () => {
    it('TC-CRYPTO-05: should generate unique 12-byte IVs for repeated encryptions of identical plaintext', async () => {
      const plaintext = 'Identical Plaintext Message';
      const encryptions = await Promise.all(
        Array.from({ length: 25 }, () => cryptoMod.encryptField(plaintext))
      );

      const ivs = new Set<string>();
      const ciphertexts = new Set<string>();

      for (const enc of encryptions) {
        const parts = enc.split(':');
        expect(parts).toHaveLength(3);
        expect(parts[0]).toBe('v2');

        const ivBuffer = Buffer.from(parts[1], 'base64');
        expect(ivBuffer.length).toBe(12); // 96-bit IV requirement for GCM

        ivs.add(parts[1]);
        ciphertexts.add(parts[2]);
      }

      // Every single IV and ciphertext must be distinct
      expect(ivs.size).toBe(25);
      expect(ciphertexts.size).toBe(25);
    });
  });

  describe('Tamper Rejection & Authenticated Integrity (Fail-Closed)', () => {
    it('TC-CRYPTO-06: should reject ciphertext missing the v2 prefix', async () => {
      const plaintext = 'Sensitive data';
      const encrypted = await cryptoMod.encryptField(plaintext);
      const stripped = encrypted.replace(/^v2:/, '');

      await expect(cryptoMod.decryptField(stripped)).rejects.toThrow();
    });

    it('TC-CRYPTO-07: should reject ciphertext when IV is corrupted or truncated', async () => {
      const plaintext = 'Tamper testing message';
      const encrypted = await cryptoMod.encryptField(plaintext);
      const parts = encrypted.split(':');

      // Corrupt IV (flip byte)
      const ivBytes = Buffer.from(parts[1], 'base64');
      ivBytes[0] ^= 0xff;
      const corruptedIV = `v2:${ivBytes.toString('base64')}:${parts[2]}`;

      await expect(cryptoMod.decryptField(corruptedIV)).rejects.toThrow();
    });

    it('TC-CRYPTO-08: should reject ciphertext when payload body is modified', async () => {
      const plaintext = 'Secret Bank Account 123456789';
      const encrypted = await cryptoMod.encryptField(plaintext);
      const parts = encrypted.split(':');

      const ctBytes = Buffer.from(parts[2], 'base64');
      // Flip a bit in the encrypted body (before the 16-byte tag)
      ctBytes[0] ^= 0x01;
      const tamperedCT = `v2:${parts[1]}:${ctBytes.toString('base64')}`;

      await expect(cryptoMod.decryptField(tamperedCT)).rejects.toThrow();
    });

    it('TC-CRYPTO-09: should reject ciphertext when GCM auth tag is tampered', async () => {
      const plaintext = 'Immutable audit message';
      const encrypted = await cryptoMod.encryptField(plaintext);
      const parts = encrypted.split(':');

      const ctBytes = Buffer.from(parts[2], 'base64');
      // Flip a bit in the last byte (auth tag)
      ctBytes[ctBytes.length - 1] ^= 0x5a;
      const tamperedTag = `v2:${parts[1]}:${ctBytes.toString('base64')}`;

      await expect(cryptoMod.decryptField(tamperedTag)).rejects.toThrow();
    });

    it('TC-CRYPTO-10: should fail-closed when key is invalid or shorter than 32 bytes', () => {
      // 16 bytes key (invalid for AES-256)
      const shortKeyB64 = Buffer.from('short-key-16byte').toString('base64');
      expect(() => {
        new SpecCryptoOracle(shortKeyB64);
      }).toThrow(/FAIL-CLOSED/);

      // Null / empty key
      expect(() => {
        new SpecCryptoOracle('');
      }).toThrow(/FAIL-CLOSED/);
    });
  });

  describe('Token Hashing & Random Token Utilities', () => {
    it('TC-CRYPTO-11: should generate 64-char hex random token with 256 bits entropy', () => {
      const token = cryptoMod.randomToken();
      expect(token).toMatch(/^[a-f0-9]{64}$/);

      // Verify uniqueness across 500 samples
      const tokenSet = new Set<string>();
      for (let i = 0; i < 500; i++) {
        tokenSet.add(cryptoMod.randomToken());
      }
      expect(tokenSet.size).toBe(500);
    });

    it('TC-CRYPTO-12: should hash tokens deterministically using SHA-256 with session secret pepper', () => {
      const token = 'a'.repeat(64);
      const hash1 = cryptoMod.hashToken(token);
      const hash2 = cryptoMod.hashToken(token);

      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[a-f0-9]{64}$/);

      // Match against authoritative oracle
      const expected = oracle.hashToken(token);
      expect(hash1).toBe(expected);

      // Different token must yield different hash
      const differentHash = cryptoMod.hashToken('b'.repeat(64));
      expect(differentHash).not.toBe(hash1);
    });
  });
});
