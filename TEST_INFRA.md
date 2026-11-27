# Test Infrastructure & Specification Matrix: Freelance-flow Cloudflare D1 Migration

**Version**: 1.0.0  
**Status**: APPROVED  
**Architecture**: Zero-Trust Server-Side Proxy (Next.js on Vercel + Cloudflare D1)  
**Author**: E2E Testing Track (`teamwork_test_writer`)  

---

## 1. Test Philosophy

The testing framework for the Freelance-flow database and authentication migration follows a strict **opaque-box, requirement-driven, and zero-trust verification philosophy**:

1. **Opaque-Box Testing**:
   - Tests interact exclusively through public APIs, exported module contracts, and observable outputs (HTTP response codes, response payloads, database mutations, and cryptographic artifacts).
   - Tests do not assume or assert internal implementation details beyond the specified interfaces in `PROJECT.md` and `ORIGINAL_REQUEST.md`.

2. **Explicit Authoritative Expected Outputs**:
   - Every assertion is grounded in the authoritative requirements documented in `ORIGINAL_REQUEST.md`, `PROJECT.md`, `security_review.md`, and `spec_miner_survey_1/handoff.md`.
   - Security boundaries (SEC-01 through SEC-19) serve as non-negotiable invariants (e.g. constant-time response on auth failure, fail-closed crypto validation, strict Origin CSRF enforcement, `__Host-` prefixed HttpOnly cookies).

3. **Deterministic & Isolated Execution**:
   - Tests create and manage their own ephemeral state without leaking database rows or mocking side effects across tests.
   - Non-deterministic outputs (timestamps, random IVs, opaque session tokens) are validated using strict invariant patterns (regex format, entropy bounds, uniqueness) rather than brittle static snapshots.

4. **Progressive Testability & Dual-Track Verification**:
   - Server primitives (`crypto.ts`, `schema.ts`, `session.ts`, `rate-limit-d1.ts`) are tested with standalone unit suites.
   - Comprehensive Tier 1–4 suites provide systematic verification from sanity checks to end-to-end multi-step flows.

---

## 2. Test Tiers & Coverage Thresholds

| Tier | Category | Purpose | Minimum Coverage Threshold |
| :--- | :--- | :--- | :--- |
| **Tier 1** | **Sanity & Contract** | Validates basic functional contracts, type signatures, required parameter handling, error throwing on invalid input, and fail-closed secret requirements. | **≥ 5 test cases per feature** |
| **Tier 2** | **Boundary & Edge Conditions** | Exercises edge cases, malformed payloads, injection vectors, parameter limit thresholds, tampered ciphertexts, empty/unicode data, and lockout boundary conditions. | **≥ 5 test cases per feature** |
| **Tier 3** | **Pairwise & Integration** | Evaluates multi-component interactions across module boundaries (e.g., Session + Data Proxy, Crypto + Schema Whitelist, Rate Limiter + Auth, Share Lifecycle). | **Pairwise coverage across all dependent subsystems** |
| **Tier 4** | **Realistic Scenarios (E2E)** | Validates end-to-end business workflows and user journeys (e.g., User onboarding & session lifecycle, Legacy user bridge, Data sync & encryption roundtrip, Share link lifecycle, Dry-run migration). | **Full lifecycle execution for all 5 core journeys** |

---

## 3. Feature Inventory & Tier Mapping

| # | Feature Name | Tier 1 (Contract) | Tier 2 (Boundary) | Tier 3 (Pairwise) | Tier 4 (Scenario) | Test Suite File |
|---|---|---|---|---|---|---|
| **F1** | **D1 Schema DDL** | Schema syntax, 16 business tables, composite PK `(user_id, id)` | Max column lengths, nullable fields, cascading deletes | Composite PK uniqueness across users | Multi-tenant schema isolation | `src/tests/server/schema.test.ts` |
| **F2** | **D1 REST Client** | `query()` & `batch()` signatures, bearer token dispatch | Param chunking threshold (<= 90 params), 100+ param partition | D1 client error recovery in batch | Chunked bulk write persistence | `src/tests/server/tiers/tier1-contracts.test.ts` |
| **F3** | **Server AES-256-GCM Crypto** | Roundtrip encryption, wire format `v2:iv:ct`, 32-byte key check | Tampered ciphertext, bad IV, corrupt auth tag, empty/null values | Re-keying legacy CryptoJS data to AES-256-GCM | Encrypted field persistence roundtrip | `src/tests/server/crypto.test.ts` |
| **F4** | **Token Hashing & Utilities** | SHA-256 hex digest, SESSION_SECRET pepper, random token generation | Empty tokens, high-entropy 256-bit uniqueness, collision resistance | Token hash lookup in sessions table | Session token exchange & validation | `src/tests/server/crypto.test.ts` |
| **F5** | **Table & Column Whitelist** | 16 business tables, 9 encrypted tables, allowed column sets | Disallowed table rejection, forbidden column stripping, SQL injection in column names | Schema validator + data proxy payload sanitization | User data import / export sanitization | `src/tests/server/schema.test.ts` |
| **F6** | **Persistent D1 Rate Limiter** | Rate limit key creation, counter increments, lockout flag | Threshold boundary (N vs N+1), window reset, retryAfter calculation | Rate limiter + Auth login endpoint lock | Brute-force lockout and cooldown | `src/tests/server/rate-limit.test.ts` |
| **F7** | **Session Store & Cookie Guard** | Token creation, lookup, `__Host-` cookie flags, Origin check | Non-matching Origin, cross-site POST, expired session, revoked session | Session lookup + User disablement flag check | User login -> auth cookie -> authenticated API access | `src/tests/server/session.test.ts` |
| **F8** | **Server Unit Test Suite** | Automated Vitest test runner setup, TypeScript compilation | JSDOM/Node environment compatibility, assertion timeouts | Parallel test execution independence | Full suite zero-failure quality gate | `src/tests/server/*` |
| **F9** | **Auth API Routes** | `/api/auth/login`, `/logout`, `/me`, `/change-password` routes | Invalid email format, password <10 or >72 chars, missing credentials | Auth route + D1 session storage & cookie setting | Complete auth lifecycle flow | `src/tests/server/tiers/tier3-pairwise.test.ts` |
| **F10** | **Timing Attack Mitigation** | Constant response time for non-existent vs valid users | Bcrypt dummy hashing execution on null password / unknown email | Login error latency benchmarking | Generic 401 response consistency | `src/tests/server/tiers/tier2-boundary.test.ts` |
| **F11** | **Seamless Auth Bridge** | Fallback check for `password_hash IS NULL` via Supabase | User ID mismatch detection, Supabase auth failure, sunset timeout | Supabase verification -> D1 bcrypt hash migration | Legacy user first-time login & automatic migration | `src/tests/server/tiers/tier4-scenarios.test.ts` |
| **F12** | **Client Auth Adapter** | `supabase-auth.ts` cookie-based login, logout, me calls | Network failure handling, session loss UX triggers | Client auth state sync with Server session | UI login state synchronization | `src/tests/server/tiers/tier1-contracts.test.ts` |
| **F13** | **Server Auth Session Adapter** | `supabase-server.ts` reading session from cookie without local-mode bypass | Missing cookie, tampered cookie, admin-local-mode rejection | Server session extraction in Next.js route handlers | Server component session hydration | `src/tests/server/session.test.ts` |
| **F14** | **Auth Hooks & Middleware** | `useAuth` hook and `proxy.ts` middleware route guards | Protected route redirection, public route pass-through | Middleware cookie check + Server route verification | Dashboard navigation auth redirect | `src/tests/server/tiers/tier3-pairwise.test.ts` |
| **F15** | **Auth UI Pages** | Login, forgot-password (disabled), change-password forms | Empty inputs, short passwords, dev-only test account button gate | Form submission -> API route -> cookie storage | User interactive authentication | `src/tests/server/tiers/tier2-boundary.test.ts` |
| **F16** | **Data Proxy API Route** | `/api/data` GET, POST, DELETE endpoints, Zod schema validation | Payload > 2MB rejection, client `user_id` tampering override | Data proxy + AES-256-GCM encryption + Whitelist | Complete multi-collection data sync | `src/tests/server/tiers/tier3-pairwise.test.ts` |
| **F17** | **Client Data Service Update** | `supabase-data-service.ts` communicating via `/api/data` | Offline fallback, error toast notifications | Client data cache + server proxy sync | Client app state synchronization | `src/tests/server/tiers/tier1-contracts.test.ts` |
| **F18** | **BroadcastChannel Realtime** | Multi-tab synchronization via `ff-data` BroadcastChannel | Closed channel handling, malformed message drops | Channel event -> React Query cache invalidation | Cross-tab multi-window update reflection | `src/tests/server/tiers/tier2-boundary.test.ts` |
| **F19** | **D1 Shares System & Routes** | `/api/share/*` create, resolve, delete, UUID generation | Quota limit (max 20 active shares), expired share lazy cleanup | Share creation -> public visitor resolve | Public task sharing & automated expiration | `src/tests/server/tiers/tier4-scenarios.test.ts` |
| **F20** | **AI Proxy D1 Quota Tracking** | `/api/ai/proxy` request logging, daily token count in D1 | Daily quota exceedance (12 req/day), unknown model handling | AI Proxy + `ai_usage_logs` table updates | AI analysis execution with rate limit guard | `src/tests/server/tiers/tier3-pairwise.test.ts` |
| **F21** | **UI Components & Widgets Cleanup** | Backup manager, database status widget, developer panel | Missing D1 status reporting, backup restore format validation | Backup manager export -> D1 REST restore | Complete backup export and restore | `src/tests/server/tiers/tier2-boundary.test.ts` |
| **F22** | **Supabase-to-D1 Migration** | `scripts/migrate-supabase-to-d1.ts` read-only ETL, re-encrypt | Row count discrepancy halt, missing table handling | Supabase Read-only -> D1 batch insert | Full migration run with zero data loss | `src/tests/server/tiers/tier4-scenarios.test.ts` |
| **F23** | **Admin Set Password CLI** | `scripts/admin-set-password.ts` silent input, bcrypt hash, revoke sessions | Non-existent user email, password < 10 chars, disable/enable flag | Admin reset -> all active sessions revoked in D1 | Admin password recovery workflow | `src/tests/server/tiers/tier1-contracts.test.ts` |
| **F24** | **Create Test Account Script** | `scripts/create_test_account.ts` direct D1 insert, security gate | Blocked when `ALLOW_TEST_ACCOUNT != 'true'`, random credentials | Test account creation -> immediate login verification | Automated test environment provisioning | `src/tests/server/tiers/tier2-boundary.test.ts` |

---

## 4. Test Directory Layout

```
src/tests/server/
├── crypto.test.ts            # Unit & property tests for AES-256-GCM & SHA-256 hashing
├── schema.test.ts            # Whitelist, Zod validation, column stripping, userId stamping
├── session.test.ts           # Token hashing, session creation/lookup, Origin CSRF, revocation
├── rate-limit.test.ts        # Sliding window, threshold locking, retry-after calculations
└── tiers/
    ├── tier1-contracts.test.ts   # Tier 1: Sanity & Contract tests (>=5 per feature)
    ├── tier2-boundary.test.ts    # Tier 2: Boundary, adversarial & edge condition tests
    ├── tier3-pairwise.test.ts    # Tier 3: Pairwise integration across subsystems
    └── tier4-scenarios.test.ts   # Tier 4: Realistic E2E user & migration scenarios
```

---

## 5. Test Runner & Execution Commands

- **Run all server tests**:
  ```powershell
  npx vitest run src/tests/server
  ```
- **Run individual unit suites**:
  ```powershell
  npx vitest run src/tests/server/crypto.test.ts
  npx vitest run src/tests/server/schema.test.ts
  npx vitest run src/tests/server/session.test.ts
  npx vitest run src/tests/server/rate-limit.test.ts
  ```
- **Run Tier-specific suites**:
  ```powershell
  npx vitest run src/tests/server/tiers/tier1-contracts.test.ts
  npx vitest run src/tests/server/tiers/tier2-boundary.test.ts
  npx vitest run src/tests/server/tiers/tier3-pairwise.test.ts
  npx vitest run src/tests/server/tiers/tier4-scenarios.test.ts
  ```
- **Run full test suite with coverage**:
  ```powershell
  npx vitest run --coverage
  ```
