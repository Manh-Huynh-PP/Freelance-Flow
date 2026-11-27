/**
 * scripts/admin-set-password.ts
 *
 * Feature 23: Admin Set Password CLI
 * Securely resets user passwords in Cloudflare D1 with silent terminal input,
 * Zod password policy validation (SEC-15), bcrypt cost 12 (SEC-14), and
 * immediate multi-device session revocation (SEC-05).
 *
 * Usage:
 *   Interactive:  npx tsx scripts/admin-set-password.ts [email]
 *   Automated/CI: npx tsx scripts/admin-set-password.ts <email> --password <newPassword>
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
import readline from 'readline';
import { z } from 'zod';
import bcrypt from 'bcryptjs';

// Load environment variables (.env.local first, then .env) only outside test runner
if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
  dotenv.config({ path: path.resolve(process.cwd(), '.env') });
}

// ==============================================================================
// Dynamic Module Loader (ensures server-only cache stub is active before load)
// ==============================================================================

let _adminServerModsPromise: Promise<{
  d1: typeof import('../src/lib/server/d1');
  session: typeof import('../src/lib/server/session');
}> | null = null;

export function getAdminServerModules() {
  if (!_adminServerModsPromise) {
    _adminServerModsPromise = (async () => {
      const d1Mod = await import('../src/lib/server/d1');
      const sessionMod = await import('../src/lib/server/session');

      const d1 = ((d1Mod as any).default?.query ? (d1Mod as any).default : d1Mod) as typeof import('../src/lib/server/d1');
      const session = ((sessionMod as any).default?.destroyAllSessions ? (sessionMod as any).default : sessionMod) as typeof import('../src/lib/server/session');

      return { d1, session };
    })();
  }
  return _adminServerModsPromise;
}

// ==============================================================================
// Schemas & Constants
// ==============================================================================

export const emailSchema = z
  .string()
  .trim()
  .email('Invalid email address format');

// Password Policy: 10 to 72 characters (SEC-15)
export const passwordPolicySchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(72, 'Password must not exceed 72 characters');

export interface UserRow {
  id: string;
  email: string;
  disabled: number;
}

export interface AdminSetPasswordOptions {
  email: string;
  password?: string;
  confirmPassword?: string;
  silent?: boolean;
}

export interface AdminSetPasswordResult {
  success: boolean;
  userId: string;
  email: string;
  passwordHash: string;
  sessionsRevoked: boolean;
  message: string;
}

// ==============================================================================
// Silent Terminal Prompt Helper
// ==============================================================================

/**
 * Prompts for user input without terminal echo or bash history recording.
 * Supports backspace in raw TTY mode; falls back to standard readline for non-TTY/piped input.
 */
export async function promptSilent(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return new Promise((resolve) => {
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: false,
      });
      rl.question(promptText, (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    });
  }

  return new Promise((resolve) => {
    process.stdout.write(promptText);
    let buffer = '';

    const onData = (chunk: Buffer) => {
      const str = chunk.toString('utf8');
      for (const char of str) {
        if (char === '\r' || char === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(buffer);
          return;
        } else if (char === '\u0003') {
          // Ctrl+C
          cleanup();
          process.stdout.write('\nAborted.\n');
          process.exit(130);
        } else if (char === '\u0004') {
          // Ctrl+D
          cleanup();
          process.stdout.write('\n');
          resolve(buffer);
          return;
        } else if (char === '\b' || char === '\x7f') {
          // Backspace
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
        } else {
          buffer += char;
        }
      }
    };

    const cleanup = () => {
      process.stdin.removeListener('data', onData);
      if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
    };

    if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

/**
 * Prompts for standard non-silent input (e.g. email address).
 */
export async function promptStandard(promptText: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

// ==============================================================================
// Core Business Logic
// ==============================================================================

/**
 * Resets a user's password in D1 and invalidates all active sessions.
 */
export async function adminSetPassword(
  options: AdminSetPasswordOptions
): Promise<AdminSetPasswordResult> {
  // Load server modules
  const { d1, session } = await getAdminServerModules();

  // 1. Validate Email Format
  const emailParse = emailSchema.safeParse(options.email);
  if (!emailParse.success) {
    throw new Error(`Email validation error: ${emailParse.error.errors[0]?.message || 'Invalid email'}`);
  }
  const normalizedEmail = emailParse.data.toLowerCase();

  // 2. Obtain and Validate Password
  const password = options.password;
  if (!password) {
    throw new Error('Password must not be empty');
  }

  if (options.confirmPassword !== undefined && options.confirmPassword !== password) {
    throw new Error('Password mismatch: The entered passwords do not match.');
  }

  const passwordParse = passwordPolicySchema.safeParse(password);
  if (!passwordParse.success) {
    throw new Error(`Password policy violation: ${passwordParse.error.errors[0]?.message || 'Must be 10-72 characters'}`);
  }

  // 3. Verify User Exists in Cloudflare D1
  const rows = await d1.query<UserRow>(
    'SELECT id, email, disabled FROM users WHERE email = ? COLLATE NOCASE',
    [normalizedEmail]
  );

  if (!rows || rows.length === 0) {
    throw new Error(`User not found: No user registered with email "${normalizedEmail}" in Cloudflare D1.`);
  }

  const user = rows[0];

  // 4. Cryptographic Hashing with Bcrypt Cost 12 (SEC-14)
  const salt = await bcrypt.genSalt(12);
  const passwordHash = await bcrypt.hash(password, salt);

  // 5. Update Password in Cloudflare D1
  await d1.query(
    'UPDATE users SET password_hash = ?, updated_at = datetime(\'now\') WHERE id = ?',
    [passwordHash, user.id]
  );

  // 6. Invalidate All Existing Active Sessions (SEC-05)
  await session.destroyAllSessions(user.id);

  return {
    success: true,
    userId: user.id,
    email: user.email,
    passwordHash,
    sessionsRevoked: true,
    message: `Password successfully updated for ${user.email}. All existing sessions have been terminated.`,
  };
}

// ==============================================================================
// CLI Runner
// ==============================================================================

async function main() {
  console.log('\n============================================================');
  console.log(' Freelance Flow - Admin Password Reset Tool (Feature 23)');
  console.log('============================================================\n');

  try {
    const args = process.argv.slice(2);
    let email = '';
    let password = '';

    // Check for inline --password parameter
    const pwdFlagIndex = args.indexOf('--password');
    if (pwdFlagIndex !== -1 && args[pwdFlagIndex + 1]) {
      password = args[pwdFlagIndex + 1];
      args.splice(pwdFlagIndex, 2);
    }

    if (args.length > 0) {
      email = args[0].trim();
    }

    // Prompt for email if not passed
    if (!email) {
      email = await promptStandard('Enter target user email: ');
    }

    if (!email) {
      console.error('Error: Email address is required.');
      process.exit(1);
    }

    // Prompt for password if not passed via flag
    if (!password) {
      const p1 = await promptSilent('Enter new password (silent, 10-72 chars): ');
      const p2 = await promptSilent('Confirm new password: ');

      if (p1 !== p2) {
        console.error('\nError: Passwords do not match.');
        process.exit(1);
      }
      password = p1;
    }

    console.log(`\nUpdating credentials for: ${email}...`);
    const result = await adminSetPassword({
      email,
      password,
    });

    console.log('\n============================================================');
    console.log(' PASSWORD RESET SUCCESSFUL');
    console.log('============================================================');
    console.log(`User ID:          ${result.userId}`);
    console.log(`Email:            ${result.email}`);
    console.log(`Bcrypt Rounds:    12 (SEC-14 verified)`);
    console.log(`Session Status:   All active sessions revoked immediately (SEC-05)`);
    console.log('============================================================\n');
    process.exit(0);
  } catch (err: any) {
    console.error('\n============================================================');
    console.error(' FAILED TO RESET PASSWORD');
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
    process.argv[1].endsWith('admin-set-password.ts') ||
    process.argv[1].endsWith('admin-set-password.js')
  )
);

if (isCliExecution) {
  main();
}
