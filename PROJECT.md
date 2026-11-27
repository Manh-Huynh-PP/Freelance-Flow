# Project: Freelance-flow Database & Auth Migration to Cloudflare D1

## Architecture
Zero-Trust Server-Side Proxy on Next.js (Vercel).
The browser client never communicates directly with Cloudflare D1 or holds any database credentials or encryption secrets.
All database operations, authentication, session state, rate limiting, and data encryption are executed exclusively server-side.

```
[ Browser Client ]
       │
       ▼ (HTTPS + HttpOnly __Host-ff_session Cookie + CSRF Origin Guard)
[ Next.js API Routes / Server Actions ]
  ├── /api/auth/*       (Session, Bcrypt, D1 Rate Limits, Auth Bridge)
  ├── /api/data         (Whitelist, Zod, AES-256-GCM v2:iv:ct Server Crypto)
  ├── /api/share/*      (D1 shares table, UUID entropy, Lazy Cleanup)
  └── /api/ai/proxy     (D1 ai_usage_logs, daily token quota)
       │
       ▼ (Server-to-Server HTTPS REST API with Bearer Token & Param Chunking)
[ Cloudflare D1 Database ]
  ├── System: users, sessions, rate_limits
  ├── 16 Business Tables: PRIMARY KEY (user_id, id)
  └── Auxiliary: user_settings, ai_usage_logs, shares
```

## Code Layout
- `cloudflare/d1-schema.sql`: Authoritative D1 SQLite schema DDL
- `src/lib/server/d1.ts`: D1 REST API client with parameter chunking (<= 90 params/chunk)
- `src/lib/server/crypto.ts`: AES-256-GCM (`v2:iv:ct`) and token SHA-256 hashing
- `src/lib/server/schema.ts`: Table/column whitelists and Zod validation schemas
- `src/lib/server/rate-limit-d1.ts`: Persistent rate limiting via D1 `rate_limits` table
- `src/lib/server/session.ts`: Session lifecycle, HttpOnly cookie management, Origin guard
- `src/app/api/auth/*`: Route handlers for login, logout, me, change-password
- `src/app/api/data/route.ts`: Zero-trust server-side data proxy (GET, POST, DELETE)
- `src/app/api/share/*`: Share management routes backed by D1 `shares` table
- `src/app/api/ai/proxy/route.ts`: AI quota tracking backed by D1 `ai_usage_logs`
- `src/lib/supabase-auth.ts`: Client auth adapter communicating via `/api/auth/*`
- `src/lib/supabase-data-service.ts`: Client data adapter communicating via `/api/data`
- `src/lib/supabase-storage.ts`: Share storage adapter communicating via `/api/share/*`
- `src/contexts/realtime-context.tsx`: Cross-tab synchronization via `BroadcastChannel`
- `scripts/migrate-supabase-to-d1.ts`: Supabase to D1 read-only ETL migration CLI
- `scripts/admin-set-password.ts`: Administrative password reset and session revocation CLI
- `scripts/create_test_account.ts`: D1 test account creator with security gate
- `src/tests/server/*`: Automated Vitest test suite for server primitives and routes

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | D1 Schema DDL | Authoritative SQL schema with users, sessions, rate_limits, 16 tables with composite PK (user_id, id), user_settings, ai_usage_logs, shares | M1 | Survey / R1 |
| 2 | D1 REST Client | Server-only D1 client with batch support and parameter chunking (<= 90 params) | M1 | Survey / R1 |
| 3 | Server AES-256-GCM Crypto | Web Crypto AES-256-GCM encryption with format `v2:iv:ct`, 32-byte key fail-closed | M1 | Survey / R1 / SEC-03 |
| 4 | Token Hashing & Utilities | SHA-256 token hashing with SESSION_SECRET pepper, random token generation | M1 | Survey / R1 / SEC-05 |
| 5 | Table & Column Whitelist | Schema whitelist for 16 tables, 9 encrypted tables, Zod validators | M1 | Survey / R1 / SEC-07 |
| 6 | Persistent D1 Rate Limiter | Rate limiting backed by D1 rate_limits table (sliding window, lockout) | M1 | Survey / R1 / SEC-01 |
| 7 | Session Store & Cookie Guard | 256-bit opaque tokens, HttpOnly __Host-ff_session cookie, Origin validation | M1 | Survey / R1 / SEC-06, SEC-09 |
| 8 | Server Unit Tests Suite | Automated Vitest tests in src/tests/server (crypto, schema, session, rate-limit) | E2E-Track / M1 | Survey / R5 |
| 9 | Auth API Routes | /api/auth/login, /api/auth/logout, /api/auth/me, /api/auth/change-password | M2 | Survey / R2 |
| 10 | Timing Attack Mitigation | Dummy bcrypt comparison on nonexistent users / null passwords | M2 | Survey / R2 / SEC-14 |
| 11 | Seamless Auth Bridge | One-time verify against Supabase for password_hash IS NULL, save bcrypt to D1 | M2 | Survey / R2 / SEC-11 |
| 12 | Client Auth Adapter | Update src/lib/supabase-auth.ts to use cookie-based /api/auth/* | M2 | Survey / R2 |
| 13 | Server Auth Session Adapter | Update src/lib/supabase-server.ts to use D1 session store | M2 | Survey / R2 |
| 14 | Auth Hooks & Middleware | Update useAuth.ts and proxy.ts to check session cookie without exposing keys | M2 | Survey / R2 |
| 15 | Auth UI Pages | Update login, forgot-password, reset-password, change-password-form | M2 | Survey / R2 / SEC-02, SEC-04 |
| 16 | Data Proxy API Route | /api/data with GET/POST/DELETE, Zod validation, server encryption, userId stamping | M3 | Survey / R3 / SEC-07, SEC-08 |
| 17 | Client Data Service Update | Update src/lib/supabase-data-service.ts to call /api/data, remove client crypto | M3 | Survey / R3 |
| 18 | BroadcastChannel Realtime | Replace Supabase Realtime with BroadcastChannel('ff-data') + query invalidation | M3 | Survey / R3 |
| 19 | D1 Shares System & Routes | Replace Storage bucket with D1 shares table, update /api/share/* and /s/[id] | M3 | Survey / R3 / SEC-12, SEC-13 |
| 20 | AI Proxy D1 Quota Tracking | Update /api/ai/proxy to log to and check quota against D1 ai_usage_logs | M3 | Survey / R3 |
| 21 | UI Components & Widgets Cleanup | Update backup-manager, database-status-widget, developer-panel | M3 | Survey / R3 |
| 22 | Supabase-to-D1 Migration Script | scripts/migrate-supabase-to-d1.ts (Read-only Supabase, re-encrypt, reconcile, --dry-run) | M4 | Survey / R4 / SEC-18 |
| 23 | Admin Set Password CLI | scripts/admin-set-password.ts (silent prompt, bcrypt cost 12, session revocation) | M4 | Survey / R4 |
| 24 | Create Test Account Script | scripts/create_test_account.ts (D1 direct insert, ALLOW_TEST_ACCOUNT gate) | M4 | Survey / R4 / SEC-02 |
| 25 | E2E Test Suite (Tiers 1-4) | Comprehensive opaque-box E2E test suite published with TEST_READY.md | E2E-Track | Survey / Dual Track |
| 26 | Final E2E Pass (Tiers 1-4) | 100% pass of all E2E test cases across auth, data, shares, and AI | M5 | Survey / R5 |
| 27 | Adversarial Hardening (Tier 5) | White-box coverage analysis, edge cases, attack simulations | M5 | Survey / Dual Track |
| 28 | Configuration & Cleanup | package.json scripts, next.config.ts CSP, .env.example, remove obsolete deps | M5 | Survey / R5 / SEC-17, SEC-19 |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | D1 Schema & Server Infrastructure | Features 1–7: d1-schema.sql, d1.ts, crypto.ts, schema.ts, rate-limit-d1.ts, session.ts | none | DONE |
| M2 | Authentication Layer Migration | Features 9–15: /api/auth/*, auth bridge, supabase-auth.ts, supabase-server.ts, useAuth.ts, proxy.ts, auth UI | M1 | DONE |
| M3 | Data Layer & Service Migration | Features 16–21: /api/data, supabase-data-service.ts, BroadcastChannel, shares table, /api/share/*, /api/ai/proxy, UI widgets | M1, M2 | DONE |
| M4 | Migration & Admin Tooling | Features 22–24: migrate-supabase-to-d1.ts, admin-set-password.ts, create_test_account.ts | M1, M2, M3 | DONE |
| M5 | Final Milestone & Quality Gate | Features 26–28: 100% E2E test pass, Tier 5 adversarial hardening, project cleanup, typecheck & build | M1, M2, M3, M4, E2E-Track | DONE |
| E2E | E2E Testing Track | Features 8, 25: Test infra, unit/integration server tests (src/tests/server), Tiers 1-4 test cases, TEST_READY.md | none (parallel) | DONE |

## Interface Contracts

### M1 ↔ M2 (Server Infrastructure ↔ Authentication)
- `d1.ts`:
  - `query<T>(sql: string, params?: any[]): Promise<T[]>`
  - `batch<T>(statements: Array<{ sql: string; params: any[] }>): Promise<Array<T[]>>`
- `crypto.ts`:
  - `hashToken(token: string): string`
  - `randomToken(): string`
  - `DATA_ENCRYPTION_KEY`: 32-byte Web Crypto key
- `session.ts`:
  - `createSession(userId: string, userAgent?: string): Promise<{ token: string; cookieHeader: string }>`
  - `requireSession(req: NextRequest): Promise<{ userId: string; email: string; displayName?: string }>`
  - `destroySession(token: string): Promise<void>`
  - `destroyAllSessions(userId: string): Promise<void>`
  - `validateOrigin(req: NextRequest): boolean`
- `rate-limit-d1.ts`:
  - `consumeRateLimit(key: string, maxReq: number, windowSec: number, lockSec: number): Promise<{ allowed: boolean; remaining: number; retryAfter?: number }>`

### M1/M2 ↔ M3 (Infrastructure & Auth ↔ Data Proxy & Storage)
- `/api/data`:
  - Headers: `Cookie: __Host-ff_session=<token>`, `Content-Type: application/json`, `Origin: <origin>`
  - `GET /api/data`: returns `{ [tableName]: rows[] }` with decrypted sensitive fields and parsed JSON columns
  - `POST /api/data`: body `{ collections: { [table]: rows[] }, mode?: 'replace' | 'restore' }`, returns `{ success: true, count: number }`
  - `DELETE /api/data`: returns `{ success: true }`
- `crypto.ts`:
  - `encryptField(text: string | null | undefined): Promise<string>` -> returns `v2:iv:ct`
  - `decryptField(ciphertext: string | null | undefined): Promise<string>` -> decrypts `v2:iv:ct`
- `schema.ts`:
  - `TABLE_CONFIG`: Map of 16 tables -> `{ allowedColumns: Set<string>, encryptedColumns: Set<string>, jsonColumns: Set<string> }`
  - `validateRow(table: string, row: any): any`

### M1/M2/M3 ↔ M4 (Core System ↔ Migration Script)
- `migrate-supabase-to-d1.ts`:
  - Input: Supabase environment variables (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`), `LEGACY_APP_SECRET`, Cloudflare credentials (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN`), `DATA_ENCRYPTION_KEY`.
  - CLI Flags: `--dry-run` (reconciles and audits without mutating D1).
  - Output: Migration summary report table with row count comparison and exit code 0/1.
