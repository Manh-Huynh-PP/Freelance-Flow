# Knowledge Base: Database & Architecture Migration

## 2026-10-31 Freelance-flow Supabase to Cloudflare D1 Zero-Trust Migration
**Mode**: B (Feature / Architecture Overhaul) | **Files**: Multiple created/edited across `cloudflare/`, `src/lib/server/`, `src/app/api/`, `scripts/`, `src/tests/server/`
**Architecture decisions**:
- **Zero-Trust Server-Side Proxy**: Eliminated direct browser connections to Cloudflare D1 and Supabase. All client requests proxy through `/api/auth/*`, `/api/data`, `/api/share/*`, and `/api/ai/proxy`.
- **Server Cryptography (Web Crypto AES-256-GCM)**: Replaced client-side CryptoJS with server-side authenticated encryption using wire format `v2:iv:ct` (96-bit random IV, 128-bit authentication tag) and server secret `DATA_ENCRYPTION_KEY`.
- **Parameter Chunking Ceiling (`<= 90`)**: Cloudflare D1 rejects queries exceeding 100 parameters (Error 10014). Built `buildChunkedInsert` chunking multi-row statements to a strict maximum of 90 parameters per statement.
- **Constant-Time Auth Timing Mitigation**: Implemented `DUMMY_BCRYPT_HASH` comparison when an email is not found to prevent user enumeration timing attacks (SEC-14).
- **Seamless Auth Bridge**: For migrated Supabase accounts with `password_hash IS NULL`, authenticate against Supabase once, then transparently upgrade to bcrypt (cost 12) in D1 (SEC-11).
- **Leaf-to-Root Cascading Deletion**: SQLite foreign key constraints require deletions in child-first order (`quote_items` -> `quotes`, `tasks` -> `projects`, `quotes` -> `clients`, `projects` -> `clients`, `clients` -> `user_settings`) to prevent constraint violations.

**Changes**:
- Authored 40-table SQLite schema in `cloudflare/d1-schema.sql`.
- Built server core in `src/lib/server/` (`d1.ts`, `crypto.ts`, `session.ts`, `schema.ts`, `rate-limit-d1.ts`).
- Created API endpoints for auth, data, share, and AI proxy.
- Created standalone CLI tools in `scripts/` (`migrate-supabase-to-d1.ts`, `admin-set-password.ts`, `create_test_account.ts`).
- Pruned obsolete code (`admin-local-mode`, `@supabase/ssr`, `crypto-js` demoted to devDependencies, dead sync files removed).
- Hardened CSP in `next.config.ts` and sanitized `.env.example`.
- Created comprehensive 426-test server test suite in `src/tests/server/`.

**Gotchas**:
- Node CLI standalone scripts require a cache shim for `server-only` (`require.cache['server-only'] = ...`) before importing server modules dynamically.
- SQLite `INSERT OR REPLACE INTO users` triggers `ON DELETE CASCADE` on all child tables, destroying user data! Must use `INSERT INTO users ... ON CONFLICT(id) DO UPDATE` or separate SELECT + UPDATE.
- Supabase does not expose a `public.shares` table if shares were stored in storage buckets. ETL script must catch PostgREST `PGRST205` errors and handle storage shares gracefully.
- Windows PowerShell requires wrapping npm commands with arguments in `cmd /c` (e.g. `cmd /c "npm run db:migrate -- --dry-run"`).

**Criteria passed**: Yes (All 5 milestones passed quality gates; 426/426 server tests passing; 722/722 rows matched in dry run; production build passing; VICTORY CONFIRMED by independent auditor).


## 2026-11-27 Audit & Fix 6 D1 Migration Edge-Case Bugs
**Mode**: A (Fix) | **Files**: `src/app/api/auth/login/route.ts`, `src/app/api/auth/change-password/route.ts`, `src/lib/server/session.ts`, `src/lib/supabase-storage.ts`, `src/lib/server/schema.ts`, `src/tests/server/test-harness.ts`, `src/lib/supabase-data-service.ts`, `src/lib/supabase-auth.ts`
**Changes**:
- Fixed SQLite double-quote `datetime("now")` -> `datetime('now')` in `login/route.ts` and `change-password/route.ts`.
- Fixed ISO `'T'` vs SQLite `' '` session expiration comparison in `session.ts` by comparing `s.expires_at > ?` against `new Date().toISOString()` + JS expiry guard.
- Guarded `testSessions` (`session.ts`) and `testShares` (`supabase-storage.ts`) so in-memory test registries never leak memory or serve stale data in production, and D1 write errors are no longer swallowed outside tests.
- Added `'analysis'` to `TABLE_CONFIG.ai_analyses.jsonColumns` in `schema.ts` and `test-harness.ts`.
- Added `safeJsonParse` in `supabase-data-service.ts` to prevent crashes on default `'light'` theme strings or malformed JSON fields.
- Eliminated redundant `GET /api/auth/me` call inside `authFetch` (`supabase-auth.ts`).
**Criteria passed**: Yes (`typecheck`, `test:server`, `fixed-cost-calculator.test.ts`, and `next build` verified).
