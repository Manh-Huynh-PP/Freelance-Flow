/**
 * scripts/create_test_account.ts
 *
 * Feature 24: Create Test Account Script
 * Creates or updates an idempotent test account in Cloudflare D1 with:
 * 1. Complete removal of external legacy authentication SDKs
 * 2. Fail-closed security gating (ALLOW_TEST_ACCOUNT=true or NODE_ENV=development)
 * 3. 122-bit UUID generation via crypto.randomUUID()
 * 4. Bcrypt cost 12 password hashing
 * 5. Safe idempotency avoiding cascade deletion of child data
 * 6. Revocation of existing test sessions
 *
 * Usage:
 *   npx tsx scripts/create_test_account.ts [email] [password] [displayName]
 */

// 1. Shim 'server-only' for standalone CLI execution
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const p = require.resolve('server-only');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require.cache[p] = {
    id: p,
    filename: p,
    loaded: true,
    exports: {},
  } as any;
} catch {
  // Ignore in environments where server-only is not installed
}

import dotenv from 'dotenv';
import path from 'path';
import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';

// Load environment variables (.env.local first, then .env) only outside test runner
if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
  dotenv.config({ path: path.resolve(process.cwd(), '.env') });
}

// ==============================================================================
// Dynamic Module Loader (ensures server-only cache stub is active before load)
// ==============================================================================

let _testAccountServerModsPromise: Promise<{
  d1: typeof import('../src/lib/server/d1');
  session: typeof import('../src/lib/server/session');
}> | null = null;

export function getCreateTestAccountServerModules() {
  if (!_testAccountServerModsPromise) {
    _testAccountServerModsPromise = (async () => {
      const d1Mod = await import('../src/lib/server/d1');
      const sessionMod = await import('../src/lib/server/session');

      const d1 = ((d1Mod as any).default?.query ? (d1Mod as any).default : d1Mod) as typeof import('../src/lib/server/d1');
      const session = ((sessionMod as any).default?.destroyAllSessions ? (sessionMod as any).default : sessionMod) as typeof import('../src/lib/server/session');

      return { d1, session };
    })();
  }
  return _testAccountServerModsPromise;
}

// ==============================================================================
// Schemas & Defaults
// ==============================================================================

export const DEFAULT_TEST_EMAIL = 'test@example.com';
export const DEFAULT_TEST_PASSWORD = 'TestPassword123!';
export const DEFAULT_TEST_NAME = 'Test Account';

export const testAccountSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(10, 'Password must be at least 10 characters').max(72),
  displayName: z.string().trim().min(1).default('Test Account'),
});

export interface CreateTestAccountOptions {
  email?: string;
  password?: string;
  displayName?: string;
  env?: Record<string, string | undefined>;
}

export interface CreateTestAccountResult {
  success: boolean;
  userId: string;
  email: string;
  password: string;
  displayName: string;
  isNewUser: boolean;
}

// ==============================================================================
// Security Gate Check (SEC-02)
// ==============================================================================

/**
 * Validates whether test account creation is permitted in the current environment.
 * Throws a fail-closed SecurityError if executed in production without explicit opt-in.
 */
export function verifySecurityGate(env: Record<string, string | undefined> = process.env): void {
  const allowTestAccount = env.ALLOW_TEST_ACCOUNT === 'true';
  const isDevelopment = env.NODE_ENV === 'development';

  if (!allowTestAccount && !isDevelopment) {
    throw new Error(
      'SECURITY GATE ERROR: Test account creation is strictly forbidden in non-development environments.\n' +
      'Current NODE_ENV: "' + (env.NODE_ENV || 'undefined') + '".\n' +
      'To permit execution in staging or automated testing, explicitly set ALLOW_TEST_ACCOUNT=true.'
    );
  }
}

// ==============================================================================
// Core Business Logic
// ==============================================================================

export async function createTestAccount(
  options: CreateTestAccountOptions = {}
): Promise<CreateTestAccountResult> {
  // 1. Enforce Fail-Closed Security Gating
  verifySecurityGate(options.env || process.env);

  // Load server modules
  const { d1, session } = await getCreateTestAccountServerModules();

  // 2. Validate Inputs
  const parsed = testAccountSchema.parse({
    email: options.email || process.env.TEST_ACCOUNT_EMAIL || DEFAULT_TEST_EMAIL,
    password: options.password || process.env.TEST_ACCOUNT_PASSWORD || DEFAULT_TEST_PASSWORD,
    displayName: options.displayName || process.env.TEST_ACCOUNT_NAME || DEFAULT_TEST_NAME,
  });

  const normalizedEmail = parsed.email.toLowerCase();

  // 3. Cryptographic Hash with Bcrypt Cost 12 (SEC-14)
  const salt = await bcrypt.genSalt(12);
  const passwordHash = await bcrypt.hash(parsed.password, salt);

  // 4. Check for Existing User to Preserve UUID and Prevent CASCADE Deletions
  const existingRows = await d1.query<{ id: string; email: string }>(
    'SELECT id, email FROM users WHERE email = ? COLLATE NOCASE',
    [normalizedEmail]
  );

  let userId: string;
  let isNewUser = false;

  if (existingRows.length > 0) {
    userId = existingRows[0].id;
    // Update existing user credentials and ensure active status
    await d1.query(
      `UPDATE users
       SET password_hash = ?,
           display_name = ?,
           disabled = 0,
           updated_at = datetime('now')
       WHERE id = ?`,
      [passwordHash, parsed.displayName, userId]
    );
  } else {
    // Generate fresh 122-bit entropy UUID v4
    userId = randomUUID();
    isNewUser = true;

    // Direct insertion into D1 users table
    await d1.query(
      `INSERT INTO users (id, email, password_hash, display_name, disabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, datetime('now'), datetime('now'))`,
      [userId, normalizedEmail, passwordHash, parsed.displayName]
    );
  }

  // 5. Invalidate Any Prior Sessions for Clean Test State
  await session.destroyAllSessions(userId);

  return {
    success: true,
    userId,
    email: normalizedEmail,
    password: parsed.password,
    displayName: parsed.displayName,
    isNewUser,
  };
}

// ==============================================================================
// CLI Runner
// ==============================================================================

async function main() {
  console.log('\n============================================================');
  console.log(' Freelance Flow - Create Test Account (Feature 24)');
  console.log('============================================================\n');

  try {
    const args = process.argv.slice(2);
    const emailArg = args[0];
    const passwordArg = args[1];
    const nameArg = args[2];

    const result = await createTestAccount({
      email: emailArg,
      password: passwordArg,
      displayName: nameArg,
    });

    console.log('============================================================');
    console.log(` TEST ACCOUNT ${result.isNewUser ? 'CREATED' : 'UPDATED'} SUCCESSFULLY`);
    console.log('============================================================');
    console.log(`User ID:       ${result.userId}`);
    console.log(`Email:         ${result.email}`);
    console.log(`Password:      ${result.password}`);
    console.log(`Display Name:  ${result.displayName}`);
    console.log(`Account State: Active (disabled = 0)`);
    console.log(`Sessions:      Cleared and ready for fresh authentication`);
    console.log('============================================================\n');
    process.exit(0);
  } catch (err: any) {
    console.error('\n============================================================');
    console.error(' TEST ACCOUNT CREATION FAILED');
    console.error('============================================================');
    console.error(err?.message || 'An unexpected error occurred');
    console.error('============================================================\n');
    process.exit(1);
  }
}

// Direct CLI invocation guard
const isCliExecution = Boolean(
  process.argv[1] && (
    path.resolve(process.argv[1]) === path.resolve(__filename || '') ||
    process.argv[1].endsWith('create_test_account.ts') ||
    process.argv[1].endsWith('create_test_account.js')
  )
);

if (isCliExecution) {
  main();
}
