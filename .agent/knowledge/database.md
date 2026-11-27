## [2026-10-31] Supabase to Cloudflare D1 Full Migration & Zero-Trust Server Proxy
**Mode**: B | **Files**: read 25+ / edited 20+ / created 15+
**Architecture decisions**:
- **Zero-Trust Server-Side Proxy**: Browser never holds Cloudflare or Supabase credentials. All reads/writes go through `/api/data` and `/api/share/*` authenticated via HttpOnly session cookies and CSRF `Origin` validation.
- **Server-Side AES-256-GCM Encryption (`v2:iv:ct`)**: Replaced client-side `crypto-js` (`NEXT_PUBLIC_APP_SECRET`) with Web Crypto AES-256-GCM (`DATA_ENCRYPTION_KEY` on server only) across 9 sensitive business tables.
- **Composite Primary Keys `(user_id, id)`**: Preserved exact user UUIDs and record IDs across all 16 business tables and `shares` in `cloudflare/d1-schema.sql`.
**Changes**:
- `cloudflare/d1-schema.sql`: Authoritative 22-table SQLite schema for Cloudflare D1.
- `src/lib/server/*`: `d1.ts` (REST batching & `<= 90` param chunking), `crypto.ts` (AES-256-GCM), `schema.ts` (strict table/column whitelists + Zod), `session.ts`, `rate-limit-d1.ts`.
- `src/app/api/data/route.ts`: Unified batch GET/POST/DELETE proxy for all 16 collections.
- `scripts/migrate-supabase-to-d1.ts`: Read-only ETL migration script with `--dry-run` side-by-side reconciliation and live execution (verified 722/722 records + 12 active shares migrated to live D1 `freelance-flow-db` `5e87766b-aed4-49f5-ba7d-9b3762956f40`).
- `cloudflare/d1-worker/`: Deployed Cloudflare Worker D1 Gateway (`https://freelance-flow-d1-gateway.manhhuynh3.workers.dev`) binding natively to `env.DB` with `env.DB.batch()` atomic execution and permanent `API_TOKEN` secret (`CLOUDFLARE_API_BASE` support in `src/lib/server/d1.ts`).
**Gotchas**:
- Never pass more than 90 bound parameters in a single D1 SQL statement; always use the chunking helpers in `src/lib/server/d1.ts`.
- When running `npx wrangler` commands against Cloudflare using OAuth while `.env.local` contains `CLOUDFLARE_API_TOKEN` (set to the Worker Gateway token), run `wrangler` from inside `cloudflare/d1-worker` so it uses the Wrangler OAuth login rather than `.env.local`.
- When deleting all user data or replacing collections, delete leaf tables before parent tables to respect foreign key cascades.
**Criteria passed**: Yes (426/426 Vitest server tests pass, `tsc --noEmit` 0 errors, `next build` exit code 0, live deployed on Vercel `https://app.manhhuynh.work`)


## [2026-11-05] Fix Quote Persistence, Stale UserId Closures, Same-Tab BroadcastChannel Race & Full D1 Entity Round-Trip
**Mode**: A (FIX) | **Files**: `src/lib/supabase-data-service.ts`, `src/hooks/useAppData-supabase.ts`, `src/contexts/dashboard-context.tsx`
**Architecture decisions**:
1. Added per-tab `TAB_ID` to `BroadcastChannel('ff-data')` messages so `subscribeToChanges` ignores same-tab mutations and does not trigger `invalidateQueries` mid-flight during multi-collection saves (`tasks` + `quotes` + `collaborator_quotes`).
2. Maintained `userIdRef` and `latestAppDataRef` in `useAppData-supabase.ts` and added `userId` to `useCallback`/`useEffect` dependencies so `setAppData`, `saveAppData`, and `restoreAppData` never read stale `session?.user?.id === undefined` closures or fall back to `safeInitialAppData` when real D1 data is loaded.
3. Scoped `quote_items.id` by `${quote.id}:${item.id}` to prevent primary key collisions across quotes created from templates or duplicated tasks.
4. Preserved backward compatibility with all existing D1 rows by falling back between top-level SQL columns and `*_data` JSON blobs during `loadAppData()`.
**Changes**:
- `src/lib/supabase-data-service.ts`: Added `TAB_ID` guard on `BroadcastChannel('ff-data')`; fixed `saveProjects` nullifying `client_id` when `validClientIds` is omitted; restored `eisenhowerQuadrant` and `deletedAt` mapping on `tasks` in `loadAppData()`; added `quote_items` fallback for `quotes`; synced `notes` (`id` stringification & `text`/`content` mapping); included `quote_items`, `collaborator_quotes`, `ai_analyses`, and `ai_productivity_analyses` in `saveAppData()`.
- `src/hooks/useAppData-supabase.ts`: Fixed stale `userId` closure in `setAppData`, `saveAppData`, `restoreAppData`, and `subscribeToChanges` effect using `userIdRef` + `latestAppDataRef`.
- `src/contexts/dashboard-context.tsx`: Fixed `handleEditTask` so editing a task without an existing `quoteId` (or with a missing quote in `appData.quotes` / `appData.collaboratorQuotes`) creates and links the new quote instead of dropping it.
**Gotchas**:
- Never omit `session?.user?.id` from React Query cache-reading callbacks (`queryClient.getQueryData(['appData', userId])`); on initial mount `session` is `null`, and a stale closure will read `['appData', undefined]` and fall back to `safeInitialAppData`.
- Two `BroadcastChannel` instances on the same channel name in the same browser tab receive each other's messages; always filter out same-tab messages via a per-tab UUID.
**Criteria passed**: Yes
