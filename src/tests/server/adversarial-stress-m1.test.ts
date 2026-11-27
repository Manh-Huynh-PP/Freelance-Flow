import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as cryptoMod from '../../lib/server/crypto';
import * as d1Mod from '../../lib/server/d1';

/**
 * ==============================================================================
 * ADVERSARIAL STRESS TEST SUITE: Milestone M1
 * Target 1: src/lib/server/crypto.ts (AES-256-GCM, IV randomness, fail-closed)
 * Target 2: src/lib/server/d1.ts (Parameter chunking, batching, secret masking)
 * ==============================================================================
 */

describe('Adversarial Stress Test: crypto.ts', () => {
  beforeEach(() => {
    process.env.DATA_ENCRYPTION_KEY = cryptoMod.DEFAULT_TEST_KEY;
    process.env.SESSION_SECRET = cryptoMod.DEFAULT_TEST_SECRET;
    cryptoMod._resetKeyCache();
  });

  afterEach(() => {
    cryptoMod._resetKeyCache();
  });

  // ----------------------------------------------------------------------------
  // 1. Single-Bit IV Tampering (Exhaustive 96-Bit Exploration)
  // ----------------------------------------------------------------------------
  describe('Single-Bit IV Tampering Exhaustive Challenge', () => {
    it('ADV-CRYPTO-01: should reject decryption for every single flipped bit in 96-bit IV (96 trials)', async () => {
      const plaintext = 'Adversarial IV Tampering Verification String - High Value Wire Data';
      const encrypted = await cryptoMod.encryptField(plaintext);

      const parts = encrypted.split(':');
      expect(parts).toHaveLength(3);
      expect(parts[0]).toBe('v2');

      const originalIv = Buffer.from(parts[1], 'base64');
      expect(originalIv.length).toBe(12); // exactly 96 bits

      let rejectedCount = 0;
      const totalBits = 12 * 8; // 96 bits

      for (let byteIdx = 0; byteIdx < 12; byteIdx++) {
        for (let bitIdx = 0; bitIdx < 8; bitIdx++) {
          const tamperedIv = Buffer.from(originalIv);
          tamperedIv[byteIdx] ^= (1 << bitIdx); // flip exactly one bit

          const tamperedCiphertext = `v2:${tamperedIv.toString('base64')}:${parts[2]}`;

          // Must reject cleanly and NEVER return partial plaintext
          let resultOrError: any = null;
          try {
            resultOrError = await cryptoMod.decryptField(tamperedCiphertext);
          } catch (err: any) {
            resultOrError = err;
            rejectedCount++;
          }

          expect(resultOrError).toBeInstanceOf(Error);
          expect((resultOrError as Error).message).toMatch(/Decryption failed/i);
        }
      }

      expect(rejectedCount).toBe(totalBits); // 96/96 rejected
    });
  });

  // ----------------------------------------------------------------------------
  // 2. Single-Bit Ciphertext Body Tampering
  // ----------------------------------------------------------------------------
  describe('Single-Bit Ciphertext Body Tampering Challenge', () => {
    it('ADV-CRYPTO-02: should reject decryption for every bit flip across ciphertext payload bytes', async () => {
      const plaintext = 'Zero-Trust Confidential Financial Record 9876543210';
      const encrypted = await cryptoMod.encryptField(plaintext);

      const parts = encrypted.split(':');
      const ctAndTag = Buffer.from(parts[2], 'base64');
      expect(ctAndTag.length).toBeGreaterThan(16); // must have payload + 16-byte tag

      const payloadLength = ctAndTag.length - 16;
      let rejectedCount = 0;
      let trials = 0;

      // Test all bits across the payload bytes
      for (let byteIdx = 0; byteIdx < payloadLength; byteIdx++) {
        for (let bitIdx = 0; bitIdx < 8; bitIdx++) {
          trials++;
          const tamperedCt = Buffer.from(ctAndTag);
          tamperedCt[byteIdx] ^= (1 << bitIdx);

          const tamperedCiphertext = `v2:${parts[1]}:${tamperedCt.toString('base64')}`;

          try {
            await cryptoMod.decryptField(tamperedCiphertext);
            throw new Error('LEAK: Tampered ciphertext was decrypted successfully!');
          } catch (err: any) {
            expect(err.message).toMatch(/Decryption failed/i);
            rejectedCount++;
          }
        }
      }

      expect(rejectedCount).toBe(trials);
      expect(trials).toBe(payloadLength * 8);
    });
  });

  // ----------------------------------------------------------------------------
  // 3. Single-Bit Auth Tag Tampering (Exhaustive 128-Bit Exploration)
  // ----------------------------------------------------------------------------
  describe('Single-Bit Authentication Tag Tampering Challenge', () => {
    it('ADV-CRYPTO-03: should reject decryption for every single flipped bit in 128-bit GCM tag (128 trials)', async () => {
      const plaintext = 'Integrity Protected Message Payload';
      const encrypted = await cryptoMod.encryptField(plaintext);

      const parts = encrypted.split(':');
      const ctAndTag = Buffer.from(parts[2], 'base64');
      const tagStartIndex = ctAndTag.length - 16;
      expect(tagStartIndex).toBeGreaterThan(0);

      let rejectedCount = 0;
      const totalTagBits = 16 * 8; // 128 bits

      for (let byteIdx = 0; byteIdx < 16; byteIdx++) {
        for (let bitIdx = 0; bitIdx < 8; bitIdx++) {
          const tampered = Buffer.from(ctAndTag);
          tampered[tagStartIndex + byteIdx] ^= (1 << bitIdx);

          const tamperedCiphertext = `v2:${parts[1]}:${tampered.toString('base64')}`;

          try {
            await cryptoMod.decryptField(tamperedCiphertext);
            throw new Error('LEAK: Tampered auth tag accepted!');
          } catch (err: any) {
            expect(err.message).toMatch(/Decryption failed/i);
            rejectedCount++;
          }
        }
      }

      expect(rejectedCount).toBe(totalTagBits); // 128/128 rejected
    });
  });

  // ----------------------------------------------------------------------------
  // 4. IV Randomness & Collision Resistance (1000 Samples)
  // ----------------------------------------------------------------------------
  describe('IV Randomness & Collision Resistance (1,000 Ciphertexts)', () => {
    it('ADV-CRYPTO-04: should generate 1,000 unique 12-byte IVs with zero collisions and high Shannon entropy', async () => {
      const identicalPlaintext = 'Static repeated constant text for IV collision stress testing';
      const count = 1000;

      // Encrypt 1000 times
      const ciphertexts: string[] = [];
      for (let i = 0; i < count; i++) {
        ciphertexts.push(await cryptoMod.encryptField(identicalPlaintext));
      }

      const ivSet = new Set<string>();
      const allIvBytes: number[] = [];

      for (const ct of ciphertexts) {
        const parts = ct.split(':');
        expect(parts).toHaveLength(3);
        expect(parts[0]).toBe('v2');

        const ivB64 = parts[1];
        ivSet.add(ivB64);

        const ivBuffer = Buffer.from(ivB64, 'base64');
        expect(ivBuffer.length).toBe(12); // exactly 12 bytes

        for (let j = 0; j < ivBuffer.length; j++) {
          allIvBytes.push(ivBuffer[j]);
        }
      }

      // 1. Zero collisions across 1,000 IVs
      expect(ivSet.size).toBe(count);

      // 2. Compute Shannon entropy across the 12,000 IV bytes (1000 * 12 bytes)
      const byteCounts = new Array(256).fill(0);
      for (const b of allIvBytes) {
        byteCounts[b]++;
      }

      let entropy = 0;
      const totalBytes = allIvBytes.length;
      for (let i = 0; i < 256; i++) {
        if (byteCounts[i] > 0) {
          const p = byteCounts[i] / totalBytes;
          entropy -= p * Math.log2(p);
        }
      }

      // Max theoretical entropy is 8.0 bits/byte. A CSPRNG across 12,000 bytes should easily exceed 7.85
      expect(entropy).toBeGreaterThan(7.85);
    });
  });

  // ----------------------------------------------------------------------------
  // 5. Fail-Closed Key Validation
  // ----------------------------------------------------------------------------
  describe('Fail-Closed Key Length & Format Validation', () => {
    it('ADV-CRYPTO-05: should reject invalid base64 keys and keys of length 16, 31, 33, 64 bytes immediately', () => {
      // 16 bytes (AES-128 key length, not 256)
      const key16 = Buffer.alloc(16, 0x41).toString('base64');
      expect(() => cryptoMod.getEncryptionKeyBytes(key16)).toThrow(/FAIL-CLOSED.*exactly 32 bytes/);

      // 31 bytes (one byte short)
      const key31 = Buffer.alloc(31, 0x42).toString('base64');
      expect(() => cryptoMod.getEncryptionKeyBytes(key31)).toThrow(/FAIL-CLOSED.*exactly 32 bytes/);

      // 33 bytes (one byte long)
      const key33 = Buffer.alloc(33, 0x43).toString('base64');
      expect(() => cryptoMod.getEncryptionKeyBytes(key33)).toThrow(/FAIL-CLOSED.*exactly 32 bytes/);

      // 64 bytes (512-bit key)
      const key64 = Buffer.alloc(64, 0x44).toString('base64');
      expect(() => cryptoMod.getEncryptionKeyBytes(key64)).toThrow(/FAIL-CLOSED.*exactly 32 bytes/);

      // Empty / missing key
      expect(() => cryptoMod.getEncryptionKeyBytes('')).toThrow(/FAIL-CLOSED.*missing/);
      expect(() => cryptoMod.getEncryptionKeyBytes('   ')).toThrow(/FAIL-CLOSED.*missing/);

      // Non-32-byte garbage string
      expect(() => cryptoMod.getEncryptionKeyBytes('not-a-valid-base64-key')).toThrow(/FAIL-CLOSED/);
    });
  });

  // ----------------------------------------------------------------------------
  // 6. Pathological & Boundary Payloads (Empty, Null, Undefined, Unicode, 1MB)
  // ----------------------------------------------------------------------------
  describe('Pathological Payloads & Boundary Handling', () => {
    it('ADV-CRYPTO-06: should handle empty, null, undefined gracefully without errors', async () => {
      expect(await cryptoMod.encryptField(null)).toBe('');
      expect(await cryptoMod.encryptField(undefined)).toBe('');
      expect(await cryptoMod.encryptField('')).toBe('');

      expect(await cryptoMod.decryptField(null)).toBe('');
      expect(await cryptoMod.decryptField(undefined)).toBe('');
      expect(await cryptoMod.decryptField('')).toBe('');
    });

    it('ADV-CRYPTO-07: should handle complex Unicode surrogate pairs, RTL, and null bytes with 100% fidelity', async () => {
      const complexUnicode = [
        '👨‍👩‍👧‍👦', // Emoji ZWJ family sequence
        '𝄢 Musical notation F-clef surrogate pair',
        '𠜎 CJK Extension B surrogate pair',
        'Tiếng Việt: Thử nghiệm mã hóa dữ liệu tiếng Việt có đầy đủ thanh điệu và ký tự đặc biệt: ă, â, đ, ê, ô, ơ, ư',
        'עִבְרִית וְעַרְבִית - RTL bidirectional text mixed with English LTR 12345',
        'Null\0Byte\0Separated\0Record\0Content\0With\0Control\x01\x02\x03Chars',
      ].join(' --- ');

      const encrypted = await cryptoMod.encryptField(complexUnicode);
      const decrypted = await cryptoMod.decryptField(encrypted);

      expect(decrypted).toBe(complexUnicode);
    });

    it('ADV-CRYPTO-08: should handle a 1MB payload string without memory exhaustion or corruption', async () => {
      // 1MB = 1024 * 1024 = 1,048,576 ASCII characters
      const oneMbString = 'A1b2C3d4E5f6G7h8'.repeat(65536);
      expect(oneMbString.length).toBe(1048576);

      const encrypted = await cryptoMod.encryptField(oneMbString);
      expect(encrypted.startsWith('v2:')).toBe(true);

      const decrypted = await cryptoMod.decryptField(encrypted);
      expect(decrypted.length).toBe(oneMbString.length);
      expect(decrypted).toBe(oneMbString);
    });

    it('ADV-CRYPTO-09: should reject malformed ciphertext envelopes and non-base64 characters', async () => {
      // Missing v2 prefix
      await expect(cryptoMod.decryptField('v1:aXZiNjQ=:Y3RiNjQ=')).rejects.toThrow(/Invalid ciphertext format/);
      await expect(cryptoMod.decryptField('plain-text-data')).rejects.toThrow(/Invalid ciphertext format/);

      // Wrong colon parts count
      await expect(cryptoMod.decryptField('v2:only-two-parts')).rejects.toThrow(/Malformed ciphertext format/);
      await expect(cryptoMod.decryptField('v2:a:b:c:too-many-parts')).rejects.toThrow(/Malformed ciphertext format/);
      await expect(cryptoMod.decryptField('v2::ctOnly')).rejects.toThrow(/Empty IV or ciphertext/);

      // Invalid base64 characters
      await expect(cryptoMod.decryptField('v2:not!valid!b64:Y3RiNjQ=')).rejects.toThrow(/Invalid base64/);
      await expect(cryptoMod.decryptField('v2:aXZiNjQ=:not!valid!ct!b64')).rejects.toThrow(/Invalid base64/);

      // Truncated IV length (< 12 bytes)
      const shortIvB64 = Buffer.from('short-iv-8b').toString('base64');
      const dummyCtB64 = Buffer.alloc(32).toString('base64');
      await expect(cryptoMod.decryptField(`v2:${shortIvB64}:${dummyCtB64}`)).rejects.toThrow(/Invalid IV length/);

      // Truncated CT (< 16 bytes for auth tag)
      const validIvB64 = Buffer.alloc(12, 1).toString('base64');
      const shortCtB64 = Buffer.alloc(15, 2).toString('base64');
      await expect(cryptoMod.decryptField(`v2:${validIvB64}:${shortCtB64}`)).rejects.toThrow(/too short to contain auth tag/);
    });
  });
});

describe('Adversarial Stress Test: d1.ts', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CLOUDFLARE_ACCOUNT_ID = 'test-cf-account-id';
    process.env.CLOUDFLARE_D1_DATABASE_ID = 'test-cf-database-id';
    process.env.CLOUDFLARE_API_TOKEN = 'test-super-secret-cf-api-token-12345';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  // ----------------------------------------------------------------------------
  // 7. Multi-Row Insert Chunking Decomposition (91, 100, 250, 500 parameters)
  // ----------------------------------------------------------------------------
  describe('Multi-Row Insert Parameter Chunking (tryChunkMultiRowInsert)', () => {
    it('ADV-D1-01: should chunk 91 parameters (91 single-column rows) into 2 statements <= 90 params', () => {
      const rowsCount = 91;
      const placeholders = Array(rowsCount).fill('(?)').join(', ');
      const sql = `INSERT INTO tags (name) VALUES ${placeholders};`;
      const params = Array.from({ length: rowsCount }, (_, i) => `tag-${i}`);

      expect(params.length).toBe(91);

      const chunked = d1Mod.tryChunkMultiRowInsert(sql, params);
      expect(chunked).not.toBeNull();
      expect(chunked).toHaveLength(2);

      // Statement 1: 90 params
      expect(chunked![0].params).toHaveLength(90);
      expect(chunked![0].sql).toMatch(/^INSERT INTO tags \(name\) VALUES (\(\?\), ){89}\(\?\);$/);

      // Statement 2: 1 param
      expect(chunked![1].params).toHaveLength(1);
      expect(chunked![1].sql).toBe('INSERT INTO tags (name) VALUES (?);');

      // Total parameters preserved exactly
      const combinedParams = [...chunked![0].params, ...chunked![1].params];
      expect(combinedParams).toEqual(params);
    });

    it('ADV-D1-02: should chunk 100 parameters (50 two-column rows) into 2 statements <= 90 params', () => {
      // 50 rows * 2 cols = 100 params
      // Floor(90 / 2) = 45 rows per chunk max -> 90 params chunk 1, 5 rows (10 params) chunk 2
      const rowsCount = 50;
      const placeholders = Array(rowsCount).fill('(?, ?)').join(', ');
      const sql = `INSERT INTO clients (id, name) VALUES ${placeholders};`;
      const params = Array.from({ length: rowsCount * 2 }, (_, i) => `val-${i}`);

      expect(params.length).toBe(100);

      const chunked = d1Mod.tryChunkMultiRowInsert(sql, params);
      expect(chunked).not.toBeNull();
      expect(chunked).toHaveLength(2);

      // Chunk 1: 45 rows = 90 params
      expect(chunked![0].params).toHaveLength(90);
      expect(chunked![0].params.length).toBeLessThanOrEqual(d1Mod.D1_MAX_PARAMS_PER_STATEMENT);

      // Chunk 2: 5 rows = 10 params
      expect(chunked![1].params).toHaveLength(10);
      expect(chunked![1].params.length).toBeLessThanOrEqual(d1Mod.D1_MAX_PARAMS_PER_STATEMENT);

      // Reconstructed params must match original array exactly
      const combinedParams = [...chunked![0].params, ...chunked![1].params];
      expect(combinedParams).toEqual(params);
    });

    it('ADV-D1-03: should chunk 250 parameters (50 five-column rows) into 3 statements <= 90 params', () => {
      // 50 rows * 5 cols = 250 params
      // Floor(90 / 5) = 18 rows per chunk max (18 * 5 = 90 params)
      // Chunk 1: 18 rows = 90 params
      // Chunk 2: 18 rows = 90 params
      // Chunk 3: 14 rows = 70 params
      const rowsCount = 50;
      const placeholders = Array(rowsCount).fill('(?, ?, ?, ?, ?)').join(', ');
      const sql = `INSERT OR REPLACE INTO projects (id, user_id, name, description, status) VALUES ${placeholders};`;
      const params = Array.from({ length: 250 }, (_, i) => `p-${i}`);

      const chunked = d1Mod.tryChunkMultiRowInsert(sql, params);
      expect(chunked).not.toBeNull();
      expect(chunked).toHaveLength(3);

      expect(chunked![0].params).toHaveLength(90);
      expect(chunked![1].params).toHaveLength(90);
      expect(chunked![2].params).toHaveLength(70);

      for (const stmt of chunked!) {
        expect(stmt.params.length).toBeLessThanOrEqual(d1Mod.D1_MAX_PARAMS_PER_STATEMENT);
        expect(stmt.sql.startsWith('INSERT OR REPLACE INTO projects')).toBe(true);
      }

      const combined = [...chunked![0].params, ...chunked![1].params, ...chunked![2].params];
      expect(combined).toEqual(params);
    });

    it('ADV-D1-04: should chunk 500 parameters (100 five-column rows) into 6 statements <= 90 params', () => {
      // 100 rows * 5 cols = 500 params
      // Floor(90 / 5) = 18 rows (90 params)
      // 18 * 5 = 90 rows (5 chunks of 18 rows) + 1 chunk of 10 rows (50 params) = 6 chunks
      const rowsCount = 100;
      const placeholders = Array(rowsCount).fill('(?, ?, ?, ?, ?)').join(', ');
      const sql = `INSERT INTO tasks (id, user_id, project_id, name, status) VALUES ${placeholders} ON CONFLICT (user_id, id) DO NOTHING;`;
      const params = Array.from({ length: 500 }, (_, i) => `task-param-${i}`);

      const chunked = d1Mod.tryChunkMultiRowInsert(sql, params);
      expect(chunked).not.toBeNull();
      expect(chunked).toHaveLength(6);

      expect(chunked![0].params).toHaveLength(90);
      expect(chunked![1].params).toHaveLength(90);
      expect(chunked![2].params).toHaveLength(90);
      expect(chunked![3].params).toHaveLength(90);
      expect(chunked![4].params).toHaveLength(90);
      expect(chunked![5].params).toHaveLength(50);

      // Verify suffix preservation across all chunks
      for (const stmt of chunked!) {
        expect(stmt.params.length).toBeLessThanOrEqual(90);
        expect(stmt.sql).toMatch(/ON CONFLICT \(user_id, id\) DO NOTHING;$/);
      }

      const combined = chunked!.flatMap((s: { params: any[] }) => s.params);
      expect(combined).toEqual(params);
    });

    it('ADV-D1-05: should return null for non-insert statements or single-row statements exceeding 90 params', () => {
      // Non-insert statement: SELECT with IN (...)
      const selectSql = `SELECT * FROM users WHERE id IN (${Array(95).fill('?').join(', ')});`;
      const selectParams = Array(95).fill('some-id');
      expect(d1Mod.tryChunkMultiRowInsert(selectSql, selectParams)).toBeNull();

      // Single row with 95 columns (cannot be decomposed across rows)
      const singleRowSql = `INSERT INTO big_table VALUES (${Array(95).fill('?').join(', ')});`;
      const singleRowParams = Array(95).fill('col-val');
      expect(d1Mod.tryChunkMultiRowInsert(singleRowSql, singleRowParams)).toBeNull();
    });
  });

  // ----------------------------------------------------------------------------
  // 8. Tabular Builder Chunking (buildChunkedInsert)
  // ----------------------------------------------------------------------------
  describe('Tabular Builder Chunking (buildChunkedInsert)', () => {
    it('ADV-D1-06: should generate chunked inserts deterministically with <= 90 params per chunk', () => {
      const columns = ['id', 'user_id', 'title', 'content', 'created_at']; // 5 columns
      const rows = Array.from({ length: 60 }, (_, i) => [
        `id-${i}`,
        'user-uuid-1234',
        `Title ${i}`,
        `Content ${i}`,
        '2026-10-30',
      ]); // 60 rows * 5 = 300 params

      const statements = d1Mod.buildChunkedInsert('notes', columns, rows);

      // maxRowsPerChunk = floor(90 / 5) = 18
      // 60 / 18 = 3 chunks of 18 + 1 chunk of 6 = 4 chunks
      expect(statements).toHaveLength(4);

      expect(statements[0].params).toHaveLength(18 * 5); // 90
      expect(statements[1].params).toHaveLength(18 * 5); // 90
      expect(statements[2].params).toHaveLength(18 * 5); // 90
      expect(statements[3].params).toHaveLength(6 * 5);  // 30

      for (const stmt of statements) {
        expect(stmt.params.length).toBeLessThanOrEqual(90);
        expect(stmt.sql).toMatch(/^INSERT OR REPLACE INTO "notes" \("id", "user_id", "title", "content", "created_at"\) VALUES/);
      }

      // Reconstructed params match exactly
      const allParams = statements.flatMap((s: { params: any[] }) => s.params);
      expect(allParams).toEqual(rows.flat());
    });

    it('ADV-D1-07: should handle empty rows and reject zero columns', () => {
      expect(d1Mod.buildChunkedInsert('notes', ['id'], [])).toEqual([]);
      expect(() => d1Mod.buildChunkedInsert('notes', [], [['a']])).toThrow('zero columns');
    });
  });

  // ----------------------------------------------------------------------------
  // 9. Batch Partition Logic
  // ----------------------------------------------------------------------------
  describe('Batch Partition Logic', () => {
    it('ADV-D1-08: should partition multi-row inserts inside batch while rejecting non-chunkable statements > 90 params', async () => {
      // Mock global fetch to return success envelope
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init: any) => {
        const body = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            errors: [],
            messages: [],
            result: body.batch.map(() => ({ success: true, results: [] })),
          }),
        } as any;
      });

      // Construct a batch containing:
      // 1. A small normal statement (2 params)
      // 2. A multi-row insert with 100 params (50 rows * 2 cols) -> should auto-split into 2 statements
      // 3. Another normal statement (1 param)
      const batchInput = [
        { sql: 'DELETE FROM sessions WHERE expires_at < ?;', params: ['2026-01-01', '2026-01-02'] },
        {
          sql: `INSERT INTO tags (id, name) VALUES ${Array(50).fill('(?, ?)').join(', ')};`,
          params: Array(100).fill('val'),
        },
        { sql: 'SELECT * FROM users WHERE id = ?;', params: ['u-1'] },
      ];

      const results = await d1Mod.batch(batchInput);
      expect(results).toHaveLength(4); // 1 + 2 + 1 = 4 statements submitted to Cloudflare
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const requestPayload = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(requestPayload.batch).toHaveLength(4);
      for (const stmt of requestPayload.batch) {
        expect(stmt.params.length).toBeLessThanOrEqual(90);
      }
    });

    it('ADV-D1-09: should reject a batch containing a non-multi-row statement with > 90 params with statement index', async () => {
      const badBatch = [
        { sql: 'SELECT 1;', params: [] },
        { sql: `SELECT * FROM users WHERE id IN (${Array(95).fill('?').join(', ')});`, params: Array(95).fill('x') },
      ];

      await expect(d1Mod.batch(badBatch)).rejects.toThrow(/D1 parameter limit exceeded at statement index 1.*95 parameters/);
    });
  });

  // ----------------------------------------------------------------------------
  // 10. Secret Masking & Error Hygiene
  // ----------------------------------------------------------------------------
  describe('Secret Masking & Error Hygiene', () => {
    it('ADV-D1-10: should never leak API tokens, account IDs, or query parameters in network errors', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ETIMEDOUT socket hang up'));

      const sensitiveToken = 'test-super-secret-cf-api-token-12345';
      const sensitiveParam = 'HIGHLY_CONFIDENTIAL_USER_PASSWORD_HASH_OR_SSN';

      try {
        await d1Mod.query('SELECT * FROM users WHERE secret = ?', [sensitiveParam]);
        throw new Error('Query was supposed to fail');
      } catch (err: any) {
        // Assert that secrets do NOT appear in the error message
        expect(err.message).not.toContain(sensitiveToken);
        expect(err.message).not.toContain(sensitiveParam);
        expect(err.message).not.toContain('test-cf-account-id');
        expect(err.message).not.toContain('test-cf-database-id');
        expect(err.message).toContain('D1 network error');
      }
    });

    it('ADV-D1-11: should never leak API tokens or query parameters in Cloudflare API error responses', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({
          success: false,
          errors: [{ code: 10014, message: 'D1_TOO_MANY_PARAMETERS: Maximum bound parameters exceeded' }],
          messages: [],
          result: [],
        }),
      } as any);

      const sensitiveToken = 'test-super-secret-cf-api-token-12345';
      const sensitiveData = 'CARD_4111_2222_3333_4444';

      try {
        await d1Mod.query('INSERT INTO audit_log (data) VALUES (?)', [sensitiveData]);
        throw new Error('Query was supposed to fail');
      } catch (err: any) {
        expect(err.message).toContain('HTTP 400');
        expect(err.message).toContain('[Code 10014] D1_TOO_MANY_PARAMETERS');
        expect(err.message).not.toContain(sensitiveToken);
        expect(err.message).not.toContain(sensitiveData);
        expect(err.message).not.toContain('test-cf-account-id');
      }
    });

    it('ADV-D1-12: should fail-closed when Cloudflare environment credentials are missing', async () => {
      delete process.env.CLOUDFLARE_API_TOKEN;

      await expect(d1Mod.query('SELECT 1')).rejects.toThrow(
        /Cloudflare D1 configuration error: Missing required environment variables.*CLOUDFLARE_API_TOKEN/
      );
    });
  });
});
