import { describe, it, expect, beforeEach } from 'vitest';
import { loadRateLimitModule } from './test-harness';

describe('Server Rate Limiter Suite (src/tests/server/rate-limit.test.ts)', () => {
  let rateLimitMod: any;

  beforeEach(async () => {
    rateLimitMod = await loadRateLimitModule();
    if (rateLimitMod.__oracleInstance) {
      rateLimitMod.__oracleInstance.reset();
    }
  });

  describe('Sliding Window & Threshold Counting', () => {
    it('TC-RATELIMIT-01: should allow requests within threshold and decrement remaining count', async () => {
      const key = 'auth:ip:192.168.1.100';
      const maxReq = 5;
      const windowSec = 60;
      const lockSec = 900;
      const startTime = 1700000000000;

      // 1st request
      const r1 = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime);
      expect(r1.allowed).toBe(true);
      expect(r1.remaining).toBe(4);

      // 2nd request
      const r2 = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 1000);
      expect(r2.allowed).toBe(true);
      expect(r2.remaining).toBe(3);

      // 5th request (threshold hit)
      await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 2000);
      await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 3000);
      const r5 = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 4000);
      expect(r5.allowed).toBe(true);
      expect(r5.remaining).toBe(0);
    });

    it('TC-RATELIMIT-02: should trigger lockout and calculate retryAfter when threshold is exceeded', async () => {
      const key = 'auth:email:victim@example.com';
      const maxReq = 5;
      const windowSec = 60;
      const lockSec = 900; // 15 minutes lockout (SEC-01)
      const startTime = 1700000000000;

      // Exhaust 5 allowed attempts
      for (let i = 0; i < 5; i++) {
        await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + i * 1000);
      }

      // 6th attempt: triggers lock
      const lockedRes = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 6000);
      expect(lockedRes.allowed).toBe(false);
      expect(lockedRes.remaining).toBe(0);
      expect(lockedRes.retryAfter).toBe(900);

      // Subsequent attempt 300 seconds later: should still be locked with ~600 seconds remaining
      const midLockRes = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 6000 + 300 * 1000);
      expect(midLockRes.allowed).toBe(false);
      expect(midLockRes.remaining).toBe(0);
      expect(midLockRes.retryAfter).toBe(600);
    });
  });

  describe('Window Expiration & Reset', () => {
    it('TC-RATELIMIT-03: should reset counter after windowSeconds have elapsed without locking', async () => {
      const key = 'share:ip:10.0.0.1';
      const maxReq = 60;
      const windowSec = 60;
      const lockSec = 120;
      const startTime = 1700000000000;

      // Consume 10 requests at startTime
      for (let i = 0; i < 10; i++) {
        await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime);
      }

      // Request after window expires (61 seconds later)
      const resetTime = startTime + 61 * 1000;
      const resetRes = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, resetTime);

      expect(resetRes.allowed).toBe(true);
      expect(resetRes.remaining).toBe(59); // Reset to count = 1
    });

    it('TC-RATELIMIT-04: should unlock after lockSeconds have fully elapsed', async () => {
      const key = 'auth:ip:127.0.0.1';
      const maxReq = 2;
      const windowSec = 10;
      const lockSec = 30;
      const startTime = 1700000000000;

      await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime);
      await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime);
      // Exceeded -> locked for 30s
      const locked = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime);
      expect(locked.allowed).toBe(false);

      // Check after 31s
      const afterLock = await rateLimitMod.consumeRateLimit(key, maxReq, windowSec, lockSec, startTime + 31 * 1000);
      expect(afterLock.allowed).toBe(true);
      expect(afterLock.remaining).toBe(1);
    });
  });

  describe('Key Isolation & Dual-Key Protection (SEC-01)', () => {
    it('TC-RATELIMIT-05: should isolate rate limits between different IPs and emails', async () => {
      const ip1 = 'auth:ip:1.1.1.1';
      const ip2 = 'auth:ip:2.2.2.2';
      const maxReq = 3;

      // Lock IP 1
      for (let i = 0; i < 4; i++) {
        await rateLimitMod.consumeRateLimit(ip1, maxReq, 60, 300);
      }

      const ip1Status = await rateLimitMod.consumeRateLimit(ip1, maxReq, 60, 300);
      expect(ip1Status.allowed).toBe(false);

      // IP 2 must remain completely unaffected
      const ip2Status = await rateLimitMod.consumeRateLimit(ip2, maxReq, 60, 300);
      expect(ip2Status.allowed).toBe(true);
      expect(ip2Status.remaining).toBe(2);
    });

    it('TC-RATELIMIT-06: should enforce dual rate limiting for login endpoints (IP + Email)', async () => {
      const clientIpKey = 'auth:ip:203.0.113.195';
      const targetEmailKey = 'auth:email:ceo@company.com';

      // Simulate brute force targeting a single email from a single IP
      const maxEmailAttempts = 5;
      const maxIpAttempts = 20;

      // 5 failed attempts
      for (let i = 0; i < 5; i++) {
        await rateLimitMod.consumeRateLimit(clientIpKey, maxIpAttempts, 900, 900);
        await rateLimitMod.consumeRateLimit(targetEmailKey, maxEmailAttempts, 900, 900);
      }

      // 6th attempt: email is locked, even though IP hasn't hit its 20 attempt cap
      const ipCheck = await rateLimitMod.consumeRateLimit(clientIpKey, maxIpAttempts, 900, 900);
      const emailCheck = await rateLimitMod.consumeRateLimit(targetEmailKey, maxEmailAttempts, 900, 900);

      expect(ipCheck.allowed).toBe(true); // IP limit not reached (attempt 6/20)
      expect(emailCheck.allowed).toBe(false); // Email limit reached! Lockout protects the account!
    });
  });
});
