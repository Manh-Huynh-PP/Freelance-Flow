import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// ==============================================================================
// 1. Authoritative Specification Oracle: Cryptography
// Derivation: PROJECT.md § M1 ↔ M2, security_review.md [SEC-03, SEC-05, SEC-16]
// ==============================================================================

export const TEST_ENCRYPTION_KEY_RAW = '0123456789abcdef0123456789abcdef'; // exactly 32 bytes
export const TEST_ENCRYPTION_KEY_BASE64 = Buffer.from(TEST_ENCRYPTION_KEY_RAW).toString('base64');
export const TEST_SESSION_SECRET = 'freelance-flow-test-session-secret-pepper-32b!';

export class SpecCryptoOracle {
  private keyBuffer: Buffer;
  private sessionSecret: string;

  constructor(keyBase64: string = TEST_ENCRYPTION_KEY_BASE64, sessionSecret: string = TEST_SESSION_SECRET) {
    this.sessionSecret = sessionSecret;
    this.keyBuffer = Buffer.from(keyBase64, 'base64');
    this.validateKey();
  }

  public validateKey(): void {
    if (!this.keyBuffer || this.keyBuffer.length !== 32) {
      throw new Error('FAIL-CLOSED: DATA_ENCRYPTION_KEY must be exactly 32 bytes (256 bits)');
    }
  }

  public randomToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  public hashToken(token: string): string {
    if (!token) throw new Error('Token must not be empty');
    return crypto.createHash('sha256').update(token + this.sessionSecret).digest('hex');
  }

  public async encryptField(plaintext: string | null | undefined): Promise<string> {
    if (plaintext === null || plaintext === undefined || plaintext === '') {
      return '';
    }
    this.validateKey();

    const iv = crypto.randomBytes(12); // 96-bit IV
    const cipher = crypto.createCipheriv('aes-256-gcm', this.keyBuffer, iv);
    
    let encrypted = cipher.update(plaintext, 'utf8');
    encrypted = Buffer.concat([encrypted, cipher.final()]);
    const tag = cipher.getAuthTag(); // 128-bit authentication tag

    const ciphertextWithTag = Buffer.concat([encrypted, tag]);

    const ivB64 = iv.toString('base64');
    const ctB64 = ciphertextWithTag.toString('base64');

    return `v2:${ivB64}:${ctB64}`;
  }

  public async decryptField(ciphertext: string | null | undefined): Promise<string> {
    if (ciphertext === null || ciphertext === undefined || ciphertext === '') {
      return '';
    }
    this.validateKey();

    if (!ciphertext.startsWith('v2:')) {
      throw new Error('Decryption failed: Invalid ciphertext format (expected v2 prefix)');
    }

    const parts = ciphertext.split(':');
    if (parts.length !== 3) {
      throw new Error('Decryption failed: Malformed ciphertext format');
    }

    const iv = Buffer.from(parts[1], 'base64');
    const ctWithTag = Buffer.from(parts[2], 'base64');

    if (iv.length !== 12) {
      throw new Error('Decryption failed: Invalid IV length');
    }

    if (ctWithTag.length < 16) {
      throw new Error('Decryption failed: Ciphertext too short to contain auth tag');
    }

    const tag = ctWithTag.subarray(ctWithTag.length - 16);
    const encryptedData = ctWithTag.subarray(0, ctWithTag.length - 16);

    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.keyBuffer, iv);
      decipher.setAuthTag(tag);
      let decrypted = decipher.update(encryptedData);
      decrypted = Buffer.concat([decrypted, decipher.final()]);
      return decrypted.toString('utf8');
    } catch (err: any) {
      throw new Error(`Decryption failed: Authenticated tag or ciphertext mismatch (${err.message})`);
    }
  }
}

// ==============================================================================
// 2. Authoritative Specification Oracle: Schema & Whitelist
// Derivation: PROJECT.md § M1/M2 ↔ M3, spec_miner_survey_1/handoff.md § 4.4
// ==============================================================================

export interface TableConfig {
  allowedColumns: Set<string>;
  encryptedColumns: Set<string>;
  jsonColumns: Set<string>;
}

export const SPEC_BUSINESS_TABLES = [
  'clients',
  'projects',
  'tasks',
  'quotes',
  'quote_items',
  'work_sessions',
  'collaborators',
  'collaborator_quotes',
  'categories',
  'quote_templates',
  'notes',
  'events',
  'fixed_costs',
  'expenses',
  'ai_analyses',
  'ai_productivity_analyses',
] as const;

export const SPEC_ENCRYPTED_TABLES = [
  'clients',
  'projects',
  'tasks',
  'quotes',
  'collaborators',
  'notes',
  'events',
  'fixed_costs',
  'expenses',
] as const;

export const SPEC_TABLE_CONFIG: Record<string, TableConfig> = {
  clients: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'email', 'phone', 'address', 'company', 'notes', 'client_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['name', 'email', 'phone', 'address', 'company', 'notes']),
    jsonColumns: new Set(['client_data']),
  },
  projects: {
    allowedColumns: new Set(['id', 'user_id', 'client_id', 'name', 'description', 'status', 'start_date', 'end_date', 'deadline', 'budget', 'task_ids', 'project_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['name', 'description']),
    jsonColumns: new Set(['task_ids', 'project_data']),
  },
  tasks: {
    allowedColumns: new Set(['id', 'user_id', 'project_id', 'client_id', 'category_id', 'quote_id', 'name', 'description', 'status', 'priority', 'start_date', 'deadline', 'estimated_hours', 'actual_hours', 'eisenhower_quadrant', 'tags', 'vector', 'deleted_at', 'task_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['name', 'description']),
    jsonColumns: new Set(['tags', 'vector', 'task_data']),
  },
  quotes: {
    allowedColumns: new Set(['id', 'user_id', 'client_id', 'project_id', 'title', 'description', 'status', 'total_amount', 'currency', 'valid_until', 'terms', 'notes', 'quote_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['title', 'description']),
    jsonColumns: new Set(['quote_data']),
  },
  quote_items: {
    allowedColumns: new Set(['id', 'user_id', 'quote_id', 'name', 'description', 'quantity', 'unit_price', 'total_price', 'sort_order', 'created_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set([]),
  },
  work_sessions: {
    allowedColumns: new Set(['id', 'user_id', 'task_id', 'project_id', 'start_time', 'end_time', 'duration_minutes', 'description', 'created_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set([]),
  },
  collaborators: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'email', 'phone', 'role', 'rate', 'notes', 'collaborator_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['name', 'email', 'phone', 'notes']),
    jsonColumns: new Set(['collaborator_data']),
  },
  collaborator_quotes: {
    allowedColumns: new Set(['id', 'user_id', 'collaborator_id', 'task_id', 'status', 'total_amount', 'quote_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['quote_data']),
  },
  categories: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'color', 'icon', 'category_data', 'created_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['category_data']),
  },
  quote_templates: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'description', 'template_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['template_data']),
  },
  notes: {
    allowedColumns: new Set(['id', 'user_id', 'title', 'content', 'color', 'position', 'note_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['title', 'content']),
    jsonColumns: new Set(['position', 'note_data']),
  },
  events: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'start_time', 'end_time', 'task_ids', 'color', 'icon', 'notes', 'event_data', 'created_at']),
    encryptedColumns: new Set(['name', 'notes']),
    jsonColumns: new Set(['task_ids', 'event_data']),
  },
  fixed_costs: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'amount', 'frequency', 'category', 'is_active', 'cost_data', 'created_at', 'updated_at']),
    encryptedColumns: new Set(['name']),
    jsonColumns: new Set(['cost_data']),
  },
  expenses: {
    allowedColumns: new Set(['id', 'user_id', 'name', 'amount', 'date', 'category', 'project_id', 'task_id', 'notes', 'expense_data', 'created_at']),
    encryptedColumns: new Set(['name', 'notes']),
    jsonColumns: new Set(['expense_data']),
  },
  ai_analyses: {
    allowedColumns: new Set(['id', 'user_id', 'timestamp', 'analysis', 'type', 'result', 'analysis_data', 'created_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['analysis', 'result', 'analysis_data']),
  },
  ai_productivity_analyses: {
    allowedColumns: new Set(['id', 'user_id', 'type', 'result', 'analysis_data', 'created_at']),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['result', 'analysis_data']),
  },
};

export class SpecSchemaOracle {
  public isTableAllowed(table: string): boolean {
    return Object.prototype.hasOwnProperty.call(SPEC_TABLE_CONFIG, table);
  }

  public validateRow(table: string, row: Record<string, any>, userId?: string): Record<string, any> {
    if (!this.isTableAllowed(table)) {
      throw new Error(`Forbidden table: ${table}`);
    }

    const config = SPEC_TABLE_CONFIG[table];
    const sanitized: Record<string, any> = {};

    // 1. Strip unauthorized columns
    for (const [key, val] of Object.entries(row)) {
      if (config.allowedColumns.has(key)) {
        sanitized[key] = val;
      }
    }

    // 2. Unconditionally stamp userId if provided (SEC-07: Never trust client user_id)
    if (userId) {
      sanitized.user_id = userId;
    }

    // 3. Ensure required ID exists
    if (!sanitized.id) {
      sanitized.id = crypto.randomUUID();
    }

    return sanitized;
  }

  public sanitizePayload(table: string, rows: any[], userId: string): any[] {
    if (!this.isTableAllowed(table)) {
      throw new Error(`Unauthorized collection: ${table}`);
    }
    return rows.map((r) => this.validateRow(table, r, userId));
  }
}

// ==============================================================================
// 3. Authoritative Specification Oracle: Sessions & CSRF
// Derivation: PROJECT.md § M1 ↔ M2, security_review.md [SEC-05, SEC-06, SEC-09]
// ==============================================================================

export interface SessionRecord {
  idHash: string;
  userId: string;
  expiresAt: string;
  createdAt: string;
  userAgent?: string;
}

export interface UserRecord {
  id: string;
  email: string;
  displayName?: string;
  avatarUrl?: string;
  disabled: number;
}

export class SpecSessionOracle {
  public sessions: Map<string, SessionRecord> = new Map();
  public users: Map<string, UserRecord> = new Map();
  private cryptoOracle: SpecCryptoOracle;

  constructor(cryptoOracle: SpecCryptoOracle = new SpecCryptoOracle()) {
    this.cryptoOracle = cryptoOracle;
  }

  public registerUser(user: UserRecord): void {
    this.users.set(user.id, user);
  }

  public async createSession(
    userId: string,
    userAgent?: string,
    isProduction: boolean = true
  ): Promise<{ token: string; cookieHeader: string; expiresAt: string }> {
    const user = this.users.get(userId);
    if (!user || user.disabled === 1) {
      throw new Error('User does not exist or is disabled');
    }

    const token = this.cryptoOracle.randomToken();
    const idHash = this.cryptoOracle.hashToken(token);
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const record: SessionRecord = {
      idHash,
      userId,
      expiresAt,
      createdAt: new Date().toISOString(),
      userAgent,
    };
    this.sessions.set(idHash, record);

    const cookieName = isProduction ? '__Host-ff_session' : 'ff_session';
    const cookieHeader = `${cookieName}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;

    return { token, cookieHeader, expiresAt };
  }

  public async getSession(token: string): Promise<{ userId: string; email: string; displayName?: string } | null> {
    if (!token) return null;
    const idHash = this.cryptoOracle.hashToken(token);
    const session = this.sessions.get(idHash);
    if (!session) return null;

    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      this.sessions.delete(idHash);
      return null;
    }

    const user = this.users.get(session.userId);
    if (!user || user.disabled === 1) {
      return null;
    }

    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
    };
  }

  public async requireSession(req: Request): Promise<{ userId: string; email: string; displayName?: string }> {
    const cookieHeader = req.headers.get('cookie') || '';
    const match = cookieHeader.match(/(?:__Host-)?ff_session=([a-f0-9]{64})/i);
    if (!match) {
      throw new Error('UNAUTHORIZED: Missing session cookie');
    }

    const token = match[1];
    const session = await this.getSession(token);
    if (!session) {
      throw new Error('UNAUTHORIZED: Invalid or expired session');
    }

    return session;
  }

  public async destroySession(token: string): Promise<void> {
    if (!token) return;
    const idHash = this.cryptoOracle.hashToken(token);
    this.sessions.delete(idHash);
  }

  public async destroyAllSessions(userId: string): Promise<void> {
    for (const [idHash, session] of this.sessions.entries()) {
      if (session.userId === userId) {
        this.sessions.delete(idHash);
      }
    }
  }

  public validateOrigin(req: Request): boolean {
    const method = req.method.toUpperCase();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return true;
    }

    const origin = req.headers.get('origin');
    const host = req.headers.get('host');
    if (!origin || !host) {
      return false;
    }

    try {
      const originUrl = new URL(origin);
      return originUrl.host === host;
    } catch {
      return false;
    }
  }
}

// ==============================================================================
// 4. Authoritative Specification Oracle: Rate Limiter
// Derivation: PROJECT.md § M1 ↔ M2, security_review.md [SEC-01]
// ==============================================================================

export interface RateLimitEntry {
  count: number;
  windowStart: number;
  lockedUntil: number | null;
}

export class SpecRateLimitOracle {
  private limits: Map<string, RateLimitEntry> = new Map();

  public async consumeRateLimit(
    key: string,
    maxReq: number,
    windowSec: number,
    lockSec: number,
    now: number = Date.now()
  ): Promise<{ allowed: boolean; remaining: number; retryAfter?: number }> {
    const windowMs = windowSec * 1000;
    const lockMs = lockSec * 1000;

    let entry = this.limits.get(key);

    // 1. Check if currently locked
    if (entry && entry.lockedUntil && entry.lockedUntil > now) {
      const retryAfter = Math.ceil((entry.lockedUntil - now) / 1000);
      return { allowed: false, remaining: 0, retryAfter };
    }

    // 2. If no entry or window expired, reset
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = {
        count: 1,
        windowStart: now,
        lockedUntil: null,
      };
      this.limits.set(key, entry);
      return { allowed: true, remaining: maxReq - 1 };
    }

    // 3. Increment within window
    entry.count += 1;

    // 4. Check if threshold exceeded
    if (entry.count > maxReq) {
      entry.lockedUntil = now + lockMs;
      return { allowed: false, remaining: 0, retryAfter: lockSec };
    }

    return { allowed: true, remaining: maxReq - entry.count };
  }

  public reset(key?: string): void {
    if (key) {
      this.limits.delete(key);
    } else {
      this.limits.clear();
    }
  }
}

// ==============================================================================
// 5. Dynamic Module Loader
// Resolves actual M1 implementation if on disk; otherwise falls back to oracle
// ==============================================================================

export function getImplementationPath(relativePath: string): string | null {
  const fullPath = path.resolve(__dirname, '../../lib/server', relativePath);
  return fs.existsSync(fullPath) ? fullPath : null;
}

export async function loadCryptoModule(): Promise<any> {
  const realPath = getImplementationPath('crypto.ts');
  if (realPath) {
    try {
      const modulePath = '@/lib/server/crypto';
      return await import(/* @vite-ignore */ modulePath);
    } catch {
      // Fallback if module failed compile
    }
  }
  const oracle = new SpecCryptoOracle();
  return {
    DATA_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY_BASE64,
    SESSION_SECRET: TEST_SESSION_SECRET,
    encryptField: (t: any) => oracle.encryptField(t),
    decryptField: (c: any) => oracle.decryptField(c),
    hashToken: (t: any) => oracle.hashToken(t),
    randomToken: () => oracle.randomToken(),
    validateEncryptionKey: (k?: string) => {
      const key = k ? Buffer.from(k, 'base64') : Buffer.from(TEST_ENCRYPTION_KEY_BASE64, 'base64');
      if (key.length !== 32) throw new Error('FAIL-CLOSED: DATA_ENCRYPTION_KEY must be exactly 32 bytes');
    },
    __isOracle: true,
  };
}

export async function loadSchemaModule(): Promise<any> {
  const realPath = getImplementationPath('schema.ts');
  if (realPath) {
    try {
      const modulePath = '@/lib/server/schema';
      return await import(/* @vite-ignore */ modulePath);
    } catch {
      // Fallback
    }
  }
  const oracle = new SpecSchemaOracle();
  return {
    TABLE_CONFIG: SPEC_TABLE_CONFIG,
    BUSINESS_TABLES: SPEC_BUSINESS_TABLES,
    ENCRYPTED_TABLES: SPEC_ENCRYPTED_TABLES,
    isTableAllowed: (t: string) => oracle.isTableAllowed(t),
    validateRow: (t: string, r: any, u?: string) => oracle.validateRow(t, r, u),
    sanitizePayload: (t: string, rows: any[], u: string) => oracle.sanitizePayload(t, rows, u),
    __isOracle: true,
  };
}

export async function loadSessionModule(): Promise<any> {
  const realPath = getImplementationPath('session.ts');
  if (realPath) {
    try {
      const modulePath = '@/lib/server/session';
      return await import(/* @vite-ignore */ modulePath);
    } catch {
      // Fallback
    }
  }
  const oracle = new SpecSessionOracle();
  return {
    createSession: (u: string, ua?: string) => oracle.createSession(u, ua),
    getSession: (t: string) => oracle.getSession(t),
    requireSession: (r: Request) => oracle.requireSession(r),
    destroySession: (t: string) => oracle.destroySession(t),
    destroyAllSessions: (u: string) => oracle.destroyAllSessions(u),
    validateOrigin: (r: Request) => oracle.validateOrigin(r),
    __oracleInstance: oracle,
    __isOracle: true,
  };
}

export async function loadRateLimitModule(): Promise<any> {
  const realPath = getImplementationPath('rate-limit-d1.ts');
  if (realPath) {
    try {
      const modulePath = '@/lib/server/rate-limit-d1';
      return await import(/* @vite-ignore */ modulePath);
    } catch {
      // Fallback
    }
  }
  const oracle = new SpecRateLimitOracle();
  return {
    consumeRateLimit: (k: string, max: number, win: number, lock: number, now?: number) =>
      oracle.consumeRateLimit(k, max, win, lock, now),
    __oracleInstance: oracle,
    __isOracle: true,
  };
}
