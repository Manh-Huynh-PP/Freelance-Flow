import { describe, it, expect, beforeAll } from 'vitest';
import {
  loadSchemaModule,
  SPEC_BUSINESS_TABLES,
  SPEC_ENCRYPTED_TABLES,
  SPEC_TABLE_CONFIG,
} from './test-harness';

describe('Server Schema & Whitelist Suite (src/tests/server/schema.test.ts)', () => {
  let schemaMod: any;

  beforeAll(async () => {
    schemaMod = await loadSchemaModule();
  });

  describe('Table Whitelist Verification', () => {
    it('TC-SCHEMA-01: should allow all 16 business tables defined in specification', () => {
      for (const table of SPEC_BUSINESS_TABLES) {
        expect(schemaMod.isTableAllowed(table)).toBe(true);
      }
    });

    it('TC-SCHEMA-02: should reject unknown, system, or injection table names', () => {
      const maliciousTableNames = [
        'sqlite_master',
        'sqlite_sequence',
        'users', // Direct client sync to users table is forbidden
        'sessions', // Direct client sync to sessions table is forbidden
        'rate_limits',
        'admin_credentials',
        'random_table_123',
        'clients; DROP TABLE clients; --',
        'tasks WHERE 1=1',
        '../etc/passwd',
      ];

      for (const table of maliciousTableNames) {
        expect(schemaMod.isTableAllowed(table)).toBe(false);
      }
    });
  });

  describe('Column Whitelisting & Permitted Column Sets', () => {
    it('TC-SCHEMA-03: should define exact allowed column sets for core entities', () => {
      // 1. Clients
      const clientsCols = schemaMod.TABLE_CONFIG.clients.allowedColumns;
      expect(clientsCols.has('id')).toBe(true);
      expect(clientsCols.has('user_id')).toBe(true);
      expect(clientsCols.has('name')).toBe(true);
      expect(clientsCols.has('email')).toBe(true);
      expect(clientsCols.has('phone')).toBe(true);
      expect(clientsCols.has('address')).toBe(true);
      expect(clientsCols.has('company')).toBe(true);
      expect(clientsCols.has('notes')).toBe(true);
      expect(clientsCols.has('client_data')).toBe(true);

      // 2. Tasks
      const tasksCols = schemaMod.TABLE_CONFIG.tasks.allowedColumns;
      expect(tasksCols.has('id')).toBe(true);
      expect(tasksCols.has('project_id')).toBe(true);
      expect(tasksCols.has('category_id')).toBe(true);
      expect(tasksCols.has('status')).toBe(true);
      expect(tasksCols.has('priority')).toBe(true);
      expect(tasksCols.has('eisenhower_quadrant')).toBe(true);
      expect(tasksCols.has('tags')).toBe(true);
      expect(tasksCols.has('vector')).toBe(true);
    });

    it('TC-SCHEMA-04: should accurately identify the 9 sensitive encrypted tables', () => {
      for (const table of SPEC_ENCRYPTED_TABLES) {
        const encCols = schemaMod.TABLE_CONFIG[table].encryptedColumns;
        expect(encCols.size).toBeGreaterThan(0);
      }

      // Verify tables that should NOT have encrypted fields
      const nonEncryptedTables = [
        'quote_items',
        'work_sessions',
        'collaborator_quotes',
        'categories',
        'quote_templates',
        'ai_analyses',
        'ai_productivity_analyses',
      ];

      for (const table of nonEncryptedTables) {
        const encCols = schemaMod.TABLE_CONFIG[table].encryptedColumns;
        expect(encCols.size).toBe(0);
      }
    });
  });

  describe('Payload Sanitization, Column Stripping & Injection Protection', () => {
    it('TC-SCHEMA-05: should strip unauthorized and injected columns from incoming rows', () => {
      const dirtyClientRow = {
        id: 'client-clean-1',
        name: 'Acme Corp',
        email: 'acme@example.com',
        // Injected fields that must be stripped:
        is_admin: true,
        permissions: ['superuser'],
        __proto__: { backdoor: true },
        sql_injection: "'; DROP TABLE clients; --",
        credit_card: '4111222233334444',
      };

      const sanitized = schemaMod.validateRow('clients', dirtyClientRow, 'user-uuid-123');

      expect(sanitized.id).toBe('client-clean-1');
      expect(sanitized.name).toBe('Acme Corp');
      expect(sanitized.email).toBe('acme@example.com');

      // Injected keys MUST NOT be present
      expect(sanitized.is_admin).toBeUndefined();
      expect(sanitized.permissions).toBeUndefined();
      expect(sanitized.credit_card).toBeUndefined();
      expect(sanitized.sql_injection).toBeUndefined();
    });

    it('TC-SCHEMA-06: should throw when validating a row for a forbidden table', () => {
      expect(() => {
        schemaMod.validateRow('non_existent_table', { id: '123' }, 'user-uuid-1');
      }).toThrow(/Forbidden table/);
    });
  });

  describe('Multi-Tenant User Isolation & UserID Stamping (SEC-07)', () => {
    it('TC-SCHEMA-07: should unconditionally overwrite user_id with the authenticated session userId', () => {
      const maliciousRow = {
        id: 'task-999',
        name: 'Malicious Task Injection',
        user_id: 'victim-uuid-666', // Attacker attempts to forge victim user_id
      };

      const authenticatedUserId = 'attacker-session-uuid-111';
      const stamped = schemaMod.validateRow('tasks', maliciousRow, authenticatedUserId);

      // Must be stamped with the authenticated session user ID, never the payload's user_id
      expect(stamped.user_id).toBe(authenticatedUserId);
      expect(stamped.user_id).not.toBe('victim-uuid-666');
    });

    it('TC-SCHEMA-08: should generate a UUID id if the incoming row does not provide one', () => {
      const rowWithoutId = {
        name: 'New Project Without ID',
        description: 'Auto-generated ID expected',
      };

      const result = schemaMod.validateRow('projects', rowWithoutId, 'user-uuid-1');
      expect(result.id).toBeTruthy();
      expect(result.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    });

    it('TC-SCHEMA-09: should sanitize an entire batch collection payload', () => {
      const batchPayload = [
        { id: 't1', name: 'Task 1', user_id: 'spoofed_1', unknown_col: 'drop me' },
        { id: 't2', name: 'Task 2', user_id: 'spoofed_2', hack: true },
      ];

      const cleanBatch = schemaMod.sanitizePayload('tasks', batchPayload, 'session-user-999');
      expect(cleanBatch).toHaveLength(2);

      for (const task of cleanBatch) {
        expect(task.user_id).toBe('session-user-999');
        expect(task.unknown_col).toBeUndefined();
        expect(task.hack).toBeUndefined();
      }
    });
  });
});
