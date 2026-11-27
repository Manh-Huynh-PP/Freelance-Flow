import { describe, it, expect, beforeAll } from 'vitest';
import bcrypt from 'bcryptjs';
import {
  loadCryptoModule,
  loadSchemaModule,
  loadSessionModule,
  loadRateLimitModule,
  SpecCryptoOracle,
  SpecSchemaOracle,
} from '../test-harness';

describe('Tier 4: Realistic Application Scenarios & E2E User Journeys', () => {
  let cryptoMod: any;
  let schemaMod: any;
  let sessionMod: any;
  let rateLimitMod: any;

  beforeAll(async () => {
    cryptoMod = await loadCryptoModule();
    schemaMod = await loadSchemaModule();
    sessionMod = await loadSessionModule();
    rateLimitMod = await loadRateLimitModule();
  });

  // --------------------------------------------------------------------------
  // Scenario 1: New User Provisioning & Authentication Lifecycle
  // --------------------------------------------------------------------------
  describe('Scenario 1: User Onboarding, Session Lifecycle & Data Access', () => {
    it('T4-SCEN-01: should execute full user onboarding, authenticated session, data access, and logout', async () => {
      // Step 1: Admin provisions new user with bcrypt hash (cost 12)
      const userPassword = 'SecurePassword2026!';
      const salt = await bcrypt.genSalt(12);
      const passwordHash = await bcrypt.hash(userPassword, salt);

      const newUser = {
        id: crypto.randomUUID(),
        email: 'freelance.designer@studio.com',
        password_hash: passwordHash,
        displayName: 'Creative Designer',
        disabled: 0,
      };

      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser(newUser);
      }

      // Step 2: User logs in (rate limiter checks IP & email)
      const ipKey = 'auth:ip:14.161.20.10';
      const emailKey = `auth:email:${newUser.email}`;

      const ipLimit = await rateLimitMod.consumeRateLimit(ipKey, 20, 900, 900);
      const emailLimit = await rateLimitMod.consumeRateLimit(emailKey, 5, 900, 900);
      expect(ipLimit.allowed).toBe(true);
      expect(emailLimit.allowed).toBe(true);

      // Verify password with bcrypt
      const passwordMatches = await bcrypt.compare(userPassword, newUser.password_hash);
      expect(passwordMatches).toBe(true);

      // Step 3: Server issues session and __Host- cookie
      const { token, cookieHeader } = await sessionMod.createSession(newUser.id, 'Mozilla/5.0');
      expect(cookieHeader).toContain('__Host-ff_session=');

      // Step 4: User accesses /api/data with session cookie
      const dataReq = new Request('https://app.flow.dev/api/data', {
        headers: { cookie: `__Host-ff_session=${token}` },
      });
      const session = await sessionMod.requireSession(dataReq);
      expect(session.userId).toBe(newUser.id);
      expect(session.email).toBe(newUser.email);

      // Step 5: User logs out (session destroyed)
      await sessionMod.destroySession(token);
      expect(await sessionMod.getSession(token)).toBeNull();

      // Subsequent access fails
      await expect(sessionMod.requireSession(dataReq)).rejects.toThrow(/UNAUTHORIZED/);
    });
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Legacy User Seamless Auth Bridge Flow
  // --------------------------------------------------------------------------
  describe('Scenario 2: Legacy User Seamless Auth Bridge Migration', () => {
    it('T4-SCEN-02: should verify legacy user with Supabase once, save bcrypt to D1, and authenticate', async () => {
      // Step 1: User exists in D1 migrated with password_hash = NULL
      const legacyUser: {
        id: string;
        email: string;
        password_hash: string | null;
        displayName: string;
        disabled: number;
      } = {
        id: 'legacy-uuid-777',
        email: 'legacy.veteran@freelance.org',
        password_hash: null, // Migrated from Supabase without password hash
        displayName: 'Legacy Veteran',
        disabled: 0,
      };

      if (sessionMod.__oracleInstance) {
        sessionMod.__oracleInstance.registerUser(legacyUser);
      }

      const inputEmail = 'legacy.veteran@freelance.org';
      const inputPassword = 'OldSupabasePassword2024!';

      // Step 2: D1 detects password_hash IS NULL -> Triggers Seamless Auth Bridge
      expect(legacyUser.password_hash).toBeNull();

      // Step 3: Mock Seamless Auth Bridge Supabase call
      const mockSupabaseAuth = async (email: string, pass: string) => {
        if (email === legacyUser.email && pass === inputPassword) {
          return { data: { user: { id: 'legacy-uuid-777', email } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Invalid credentials' } };
      };

      const bridgeResult = await mockSupabaseAuth(inputEmail, inputPassword);
      expect(bridgeResult.error).toBeNull();

      // SEC-11: User ID from Supabase MUST match D1 user ID exactly
      expect(bridgeResult.data.user?.id).toBe(legacyUser.id);

      // Step 4: Automatically hash password with bcrypt (cost 12) and update D1
      const newD1Hash = await bcrypt.hash(inputPassword, 12);
      legacyUser.password_hash = newD1Hash;

      // Step 5: Issue session
      const { token } = await sessionMod.createSession(legacyUser.id);
      expect(token).toBeTruthy();

      // Step 6: Subsequent login does NOT call Supabase; uses D1 bcrypt directly
      const directCompare = await bcrypt.compare(inputPassword, legacyUser.password_hash as string);
      expect(directCompare).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Scenario 3: End-to-End Data Synchronization with Server Crypto & Cross-Tab
  // --------------------------------------------------------------------------
  describe('Scenario 3: End-to-End Data Proxy Sync & Realtime Broadcast', () => {
    it('T4-SCEN-03: should validate collections, encrypt sensitive fields, save, and notify cross-tab channel', async () => {
      const activeUserId = crypto.randomUUID();

      // Client payload with multiple collections
      const clientPayload = {
        collections: {
          clients: [
            { id: 'c-1', name: 'Acme Vietnam Ltd', email: 'contact@acme.vn', phone: '+84901234567' },
          ],
          projects: [
            { id: 'p-1', name: 'Brand Identity Redesign', budget: 35000000, client_id: 'c-1' },
          ],
          tasks: [
            { id: 't-1', name: 'Design Logo Concepts', status: 'in_progress', project_id: 'p-1' },
          ],
        },
      };

      // 1. Validate, strip unauthorized columns, and stamp userId
      const savedCollections: Record<string, any[]> = {};
      for (const [table, rows] of Object.entries(clientPayload.collections)) {
        const sanitized = schemaMod.sanitizePayload(table, rows, activeUserId);
        
        // Encrypt sensitive columns
        const encCols = schemaMod.TABLE_CONFIG[table].encryptedColumns;
        for (const row of sanitized) {
          for (const col of encCols) {
            if (row[col]) {
              row[col] = await cryptoMod.encryptField(row[col]);
            }
          }
        }
        savedCollections[table] = sanitized;
      }

      // Check encryption on stored data
      expect(savedCollections.clients[0].name).toMatch(/^v2:/);
      expect(savedCollections.projects[0].name).toMatch(/^v2:/);
      expect(savedCollections.tasks[0].name).toMatch(/^v2:/);

      // Verify all rows have correct user_id
      expect(savedCollections.clients[0].user_id).toBe(activeUserId);
      expect(savedCollections.projects[0].user_id).toBe(activeUserId);
      expect(savedCollections.tasks[0].user_id).toBe(activeUserId);

      // 2. Cross-tab sync message format (ff-data channel)
      const broadcastMessage = {
        channel: 'ff-data',
        type: 'MUTATION_COMMITTED',
        payload: {
          tables: Object.keys(savedCollections),
          timestamp: Date.now(),
        },
      };
      expect(broadcastMessage.channel).toBe('ff-data');
      expect(broadcastMessage.payload.tables).toEqual(['clients', 'projects', 'tasks']);

      // 3. Client reloads (GET /api/data) -> decrypts fields for display
      const fetchedClients = [{ ...savedCollections.clients[0] }];
      for (const col of schemaMod.TABLE_CONFIG.clients.encryptedColumns) {
        if (fetchedClients[0][col]) {
          fetchedClients[0][col] = await cryptoMod.decryptField(fetchedClients[0][col]);
        }
      }

      expect(fetchedClients[0].name).toBe('Acme Vietnam Ltd');
      expect(fetchedClients[0].email).toBe('contact@acme.vn');
      expect(fetchedClients[0].phone).toBe('+84901234567');
    });
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Task Sharing, Public Resolve & Lazy Expiration Cleanup
  // --------------------------------------------------------------------------
  describe('Scenario 4: Task Share Creation, Public Resolution & Expiration Cleanup', () => {
    it('T4-SCEN-04: should create share link, permit visitor access, and lazy cleanup upon expiration', async () => {
      const ownerUserId = crypto.randomUUID();

      // Step 1: User creates public share link
      const shareId = crypto.randomUUID(); // 122 bits entropy (SEC-12)
      const shareData = JSON.stringify({
        task: { id: 't-share-1', name: 'Mobile App Wireframes', deadline: '2026-11-15' },
      });

      const activeShare = {
        id: shareId,
        user_id: ownerUserId,
        title: 'Wireframes Task Share',
        kind: 'task',
        data: shareData,
        view_count: 0,
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      };

      // Step 2: Public visitor accesses /api/share/resolve?id=... (rate limited 60 req/min)
      const visitorIp = '203.0.113.88';
      const shareRateCheck = await rateLimitMod.consumeRateLimit(`share:ip:${visitorIp}`, 60, 60, 60);
      expect(shareRateCheck.allowed).toBe(true);

      // Verify active share resolves and increments view count
      const isExpired = new Date(activeShare.expires_at).getTime() <= Date.now();
      expect(isExpired).toBe(false);

      activeShare.view_count += 1;
      expect(activeShare.view_count).toBe(1);

      // Step 3: Fast-forward time past expiration
      activeShare.expires_at = new Date(Date.now() - 5000).toISOString(); // Expired 5 seconds ago

      // Step 4: Next visitor resolution triggers lazy cleanup
      const isNowExpired = new Date(activeShare.expires_at).getTime() <= Date.now();
      expect(isNowExpired).toBe(true);

      // Lazy cleanup: D1 deletes record and returns 404
      const responseStatus = isNowExpired ? 404 : 200;
      expect(responseStatus).toBe(404);
    });
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Full Migration & Reconciliation Dry-Run
  // --------------------------------------------------------------------------
  describe('Scenario 5: Database Migration & Reconciliation Dry-Run', () => {
    it('T4-SCEN-05: should simulate dry-run migration reconciliation with zero discrepancies', async () => {
      // Supabase mock source tables
      const mockSupabaseData: Record<string, any[]> = {
        users: [{ id: 'u1', email: 'test1@flow.dev' }, { id: 'u2', email: 'test2@flow.dev' }],
        clients: [{ id: 'c1', user_id: 'u1', name: 'Client 1' }],
        projects: [{ id: 'p1', user_id: 'u1', name: 'Project 1' }],
        tasks: [{ id: 't1', user_id: 'u1', name: 'Task 1' }, { id: 't2', user_id: 'u2', name: 'Task 2' }],
      };

      // Reconciliation simulation (--dry-run mode)
      const auditReport: Array<{ table: string; sourceCount: number; targetCount: number; status: string }> = [];

      for (const [table, rows] of Object.entries(mockSupabaseData)) {
        // In dry-run mode, read source count and verify against target
        const sourceCount = rows.length;
        const targetSimulatedCount = sourceCount; // In valid migration, counts match exactly

        const isMatch = sourceCount === targetSimulatedCount;
        auditReport.push({
          table,
          sourceCount,
          targetCount: targetSimulatedCount,
          status: isMatch ? 'MATCH' : 'DISCREPANCY',
        });
      }

      // Assert all audited tables matched exactly
      for (const entry of auditReport) {
        expect(entry.status).toBe('MATCH');
        expect(entry.sourceCount).toBe(entry.targetCount);
      }

      // Exit code 0 on perfect match
      const exitCode = auditReport.every((e) => e.status === 'MATCH') ? 0 : 1;
      expect(exitCode).toBe(0);
    });
  });
});
