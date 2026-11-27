import 'server-only';
import { z } from 'zod';

// ==============================================================================
// 1. Table Types and Master Whitelist Configuration
// ==============================================================================

export type BusinessTableName =
  | 'clients'
  | 'projects'
  | 'tasks'
  | 'quotes'
  | 'quote_items'
  | 'work_sessions'
  | 'collaborators'
  | 'collaborator_quotes'
  | 'categories'
  | 'quote_templates'
  | 'notes'
  | 'events'
  | 'fixed_costs'
  | 'expenses'
  | 'ai_analyses'
  | 'ai_productivity_analyses';

export type AuxiliaryTableName = 'user_settings' | 'shares';

export type TableName = BusinessTableName | AuxiliaryTableName;

export interface TableConfig {
  readonly allowedColumns: Set<string>;
  readonly encryptedColumns: Set<string>;
  readonly jsonColumns: Set<string>;
  readonly primaryKey: readonly string[];
}

export const BUSINESS_TABLES: readonly BusinessTableName[] = [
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

export const ENCRYPTED_TABLES: readonly BusinessTableName[] = [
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

export const ALL_TABLES: readonly TableName[] = [
  ...BUSINESS_TABLES,
  'user_settings',
  'shares',
] as const;

export const TABLE_CONFIG: Record<TableName, TableConfig> = {
  // 1. clients (6 encrypted columns)
  clients: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'email', 'phone', 'address', 'company',
      'notes', 'client_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['name', 'email', 'phone', 'address', 'company', 'notes']),
    jsonColumns: new Set(['client_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 2. projects (2 encrypted columns)
  projects: {
    allowedColumns: new Set([
      'id', 'user_id', 'client_id', 'name', 'description', 'status',
      'start_date', 'end_date', 'deadline', 'budget', 'task_ids',
      'project_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['name', 'description']),
    jsonColumns: new Set(['task_ids', 'project_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 3. tasks (2 encrypted columns)
  tasks: {
    allowedColumns: new Set([
      'id', 'user_id', 'project_id', 'client_id', 'category_id', 'quote_id',
      'name', 'description', 'status', 'priority', 'start_date', 'deadline',
      'estimated_hours', 'actual_hours', 'eisenhower_quadrant', 'tags',
      'vector', 'deleted_at', 'task_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['name', 'description']),
    jsonColumns: new Set(['tags', 'vector', 'task_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 4. quotes (2 encrypted columns)
  quotes: {
    allowedColumns: new Set([
      'id', 'user_id', 'client_id', 'project_id', 'title', 'description',
      'status', 'total_amount', 'currency', 'valid_until', 'terms', 'notes',
      'quote_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['title', 'description']),
    jsonColumns: new Set(['quote_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 5. quote_items
  quote_items: {
    allowedColumns: new Set([
      'id', 'user_id', 'quote_id', 'name', 'description', 'quantity',
      'unit_price', 'total_price', 'sort_order', 'created_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set([]),
    primaryKey: ['user_id', 'id'],
  },

  // 6. work_sessions
  work_sessions: {
    allowedColumns: new Set([
      'id', 'user_id', 'task_id', 'project_id', 'start_time', 'end_time',
      'duration_minutes', 'description', 'created_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set([]),
    primaryKey: ['user_id', 'id'],
  },

  // 7. collaborators (4 encrypted columns)
  collaborators: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'email', 'phone', 'role', 'rate', 'notes',
      'collaborator_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['name', 'email', 'phone', 'notes']),
    jsonColumns: new Set(['collaborator_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 8. collaborator_quotes
  collaborator_quotes: {
    allowedColumns: new Set([
      'id', 'user_id', 'collaborator_id', 'task_id', 'status',
      'total_amount', 'quote_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['quote_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 9. categories
  categories: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'color', 'icon', 'category_data', 'created_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['category_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 10. quote_templates
  quote_templates: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'description', 'template_data',
      'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['template_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 11. notes (2 encrypted columns)
  notes: {
    allowedColumns: new Set([
      'id', 'user_id', 'title', 'content', 'color', 'position',
      'note_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['title', 'content']),
    jsonColumns: new Set(['position', 'note_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 12. events (2 encrypted columns)
  events: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'start_time', 'end_time', 'task_ids',
      'color', 'icon', 'notes', 'event_data', 'created_at',
    ]),
    encryptedColumns: new Set(['name', 'notes']),
    jsonColumns: new Set(['task_ids', 'event_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 13. fixed_costs (1 encrypted column)
  fixed_costs: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'amount', 'frequency', 'category',
      'is_active', 'cost_data', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set(['name']),
    jsonColumns: new Set(['cost_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 14. expenses (2 encrypted columns)
  expenses: {
    allowedColumns: new Set([
      'id', 'user_id', 'name', 'amount', 'date', 'category', 'project_id',
      'task_id', 'notes', 'expense_data', 'created_at',
    ]),
    encryptedColumns: new Set(['name', 'notes']),
    jsonColumns: new Set(['expense_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 15. ai_analyses
  ai_analyses: {
    allowedColumns: new Set([
      'id', 'user_id', 'timestamp', 'analysis', 'type', 'result',
      'analysis_data', 'created_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['analysis', 'result', 'analysis_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 16. ai_productivity_analyses
  ai_productivity_analyses: {
    allowedColumns: new Set([
      'id', 'user_id', 'type', 'result', 'analysis_data', 'created_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['result', 'analysis_data']),
    primaryKey: ['user_id', 'id'],
  },

  // 17. user_settings (auxiliary, PK user_id)
  user_settings: {
    allowedColumns: new Set([
      'user_id', 'language', 'theme', 'timezone', 'currency',
      'google_api_key', 'google_model', 'settings_json', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['theme', 'settings_json']),
    primaryKey: ['user_id'],
  },

  // 18. shares (auxiliary, PK id)
  shares: {
    allowedColumns: new Set([
      'id', 'user_id', 'task_id', 'title', 'kind', 'data',
      'view_count', 'expires_at', 'created_at', 'updated_at',
    ]),
    encryptedColumns: new Set([]),
    jsonColumns: new Set(['data']),
    primaryKey: ['id'],
  },
};

/**
 * Checks whether a table is in the permitted whitelist for data sync / operations.
 */
export function isTableAllowed(table: string): boolean {
  if (!table || typeof table !== 'string') return false;
  return Object.prototype.hasOwnProperty.call(TABLE_CONFIG, table);
}

// ==============================================================================
// 2. Strict Zod Validation Schemas per Table
// ==============================================================================

const jsonValueSchema = z.union([
  z.string(),
  z.record(z.string(), z.unknown()),
  z.array(z.unknown()),
]);

export const ROW_SCHEMAS: Record<TableName, z.ZodObject<any>> = {
  clients: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    email: z.union([z.string(), z.array(z.string())]).nullable().optional(),
    phone: z.union([z.string(), z.array(z.string())]).nullable().optional(),
    address: z.string().nullable().optional(),
    company: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    client_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  projects: z.object({
    id: z.string().min(1).optional(),
    client_id: z.string().nullable().optional(),
    name: z.string(),
    description: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    start_date: z.string().nullable().optional(),
    end_date: z.string().nullable().optional(),
    deadline: z.string().nullable().optional(),
    budget: z.number().nullable().optional(),
    task_ids: z.union([z.string(), z.array(z.string())]).nullable().optional(),
    project_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  tasks: z.object({
    id: z.string().min(1).optional(),
    project_id: z.string().nullable().optional(),
    client_id: z.string().nullable().optional(),
    category_id: z.string().nullable().optional(),
    quote_id: z.string().nullable().optional(),
    name: z.string(),
    description: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    priority: z.string().nullable().optional(),
    start_date: z.string().nullable().optional(),
    deadline: z.string().nullable().optional(),
    estimated_hours: z.number().nullable().optional(),
    actual_hours: z.number().nullable().optional(),
    eisenhower_quadrant: z.string().nullable().optional(),
    tags: z.union([z.string(), z.array(z.string())]).nullable().optional(),
    vector: z.union([z.string(), z.array(z.number())]).nullable().optional(),
    deleted_at: z.string().nullable().optional(),
    task_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  quotes: z.object({
    id: z.string().min(1).optional(),
    client_id: z.string().nullable().optional(),
    project_id: z.string().nullable().optional(),
    title: z.string(),
    description: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    total_amount: z.number().nullable().optional(),
    currency: z.string().nullable().optional(),
    valid_until: z.string().nullable().optional(),
    terms: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    quote_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  quote_items: z.object({
    id: z.string().min(1).optional(),
    quote_id: z.string().min(1).optional(),
    name: z.string(),
    description: z.string().nullable().optional(),
    quantity: z.number().nullable().optional(),
    unit_price: z.number().nullable().optional(),
    total_price: z.number().nullable().optional(),
    sort_order: z.number().int().nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  work_sessions: z.object({
    id: z.string().min(1).optional(),
    task_id: z.string().nullable().optional(),
    project_id: z.string().nullable().optional(),
    start_time: z.string().min(1).optional(),
    end_time: z.string().nullable().optional(),
    duration_minutes: z.number().int().nullable().optional(),
    description: z.string().nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  collaborators: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    email: z.string().nullable().optional(),
    phone: z.string().nullable().optional(),
    role: z.string().nullable().optional(),
    rate: z.number().nullable().optional(),
    notes: z.string().nullable().optional(),
    collaborator_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  collaborator_quotes: z.object({
    id: z.string().min(1).optional(),
    collaborator_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    total_amount: z.number().nullable().optional(),
    quote_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  categories: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    color: z.string().nullable().optional(),
    icon: z.string().nullable().optional(),
    category_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  quote_templates: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    description: z.string().nullable().optional(),
    template_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  notes: z.object({
    id: z.string().min(1).optional(),
    title: z.string().nullable().optional(),
    content: z.string().nullable().optional(),
    color: z.string().nullable().optional(),
    position: jsonValueSchema.nullable().optional(),
    note_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  events: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    start_time: z.string().nullable().optional(),
    end_time: z.string().nullable().optional(),
    task_ids: z.union([z.string(), z.array(z.string())]).nullable().optional(),
    color: z.string().nullable().optional(),
    icon: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    event_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  fixed_costs: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    amount: z.number().nullable().optional(),
    frequency: z.string().nullable().optional(),
    category: z.string().nullable().optional(),
    is_active: z.union([z.boolean(), z.number()]).nullable().optional(),
    cost_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  expenses: z.object({
    id: z.string().min(1).optional(),
    name: z.string(),
    amount: z.number().nullable().optional(),
    date: z.string().nullable().optional(),
    category: z.string().nullable().optional(),
    project_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    expense_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  ai_analyses: z.object({
    id: z.string().min(1).optional(),
    timestamp: z.string().nullable().optional(),
    analysis: jsonValueSchema.nullable().optional(),
    type: z.string().nullable().optional(),
    result: jsonValueSchema.nullable().optional(),
    analysis_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  ai_productivity_analyses: z.object({
    id: z.string().min(1).optional(),
    type: z.string().nullable().optional(),
    result: jsonValueSchema.nullable().optional(),
    analysis_data: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
  }).strict(),

  user_settings: z.object({
    language: z.string().nullable().optional(),
    theme: jsonValueSchema.nullable().optional(),
    timezone: z.string().nullable().optional(),
    currency: z.string().nullable().optional(),
    google_api_key: z.string().nullable().optional(),
    google_model: z.string().nullable().optional(),
    settings_json: jsonValueSchema.nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),

  shares: z.object({
    id: z.string().min(1).optional(),
    task_id: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    kind: z.string().min(1),
    data: jsonValueSchema,
    view_count: z.number().int().nullable().optional(),
    expires_at: z.string().nullable().optional(),
    created_at: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  }).strict(),
};

// ==============================================================================
// 3. Batch Payload Schema
// ==============================================================================

export const batchPayloadSchema = z.object({
  collections: z.record(
    z.string(),
    z.array(z.record(z.string(), z.unknown()))
  ),
  mode: z.enum(['replace', 'restore']).optional(),
}).strict();

export interface ValidatedBatchPayload {
  collections: Record<string, Array<Record<string, unknown>>>;
  mode?: 'replace' | 'restore';
}

export function validateBatchPayload(payload: unknown): ValidatedBatchPayload {
  const parsed = batchPayloadSchema.parse(payload);
  for (const table of Object.keys(parsed.collections)) {
    if (!isTableAllowed(table)) {
      throw new Error(`Table '${table}' is not permitted`);
    }
  }
  return parsed;
}

// ==============================================================================
// 4. Forbidden Fields Stripping & Row Stamping Function
// ==============================================================================

export const FORBIDDEN_CLIENT_FIELDS = new Set([
  'user_id',
  'rowid',
  '_rowid_',
  'oid',
]);

/**
 * Strips forbidden fields from client input (e.g. user_id, sqlite system columns, prototype pollution)
 */
export function stripForbiddenFields(row: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(row)) {
    if (
      FORBIDDEN_CLIENT_FIELDS.has(key) ||
      key.startsWith('__') ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      continue;
    }
    clean[key] = val;
  }
  return clean;
}

/**
 * Validates a single row for a given table.
 * 
 * - If userId is provided: sanitizes the row by stripping unauthorized columns,
 *   auto-generates a UUID id if missing, stamps user_id = userId, and validates structure.
 * - If userId is omitted: performs strict schema validation, rejecting unknown columns.
 */
export function validateRow(table: string, row: any, userId?: string): Record<string, any> {
  if (!isTableAllowed(table)) {
    throw new Error(`Forbidden table or invalid table name: '${table}'`);
  }

  const config = TABLE_CONFIG[table as TableName];
  const schema = ROW_SCHEMAS[table as TableName];
  if (!config || !schema) {
    throw new Error(`No configuration or schema for table: '${table}'`);
  }

  if (userId) {
    // Sanitization mode (used during data ingestion/API proxy with session)
    const sanitized: Record<string, any> = {};
    for (const [key, val] of Object.entries(row || {})) {
      if (
        config.allowedColumns.has(key) &&
        !FORBIDDEN_CLIENT_FIELDS.has(key) &&
        !key.startsWith('__') &&
        key !== 'constructor' &&
        key !== 'prototype'
      ) {
        sanitized[key] = val;
      }
    }

    if (!sanitized.id && table !== 'user_settings') {
      sanitized.id = crypto.randomUUID();
    }

    sanitized.user_id = userId;
    return sanitized;
  }

  // Strict validation mode (when validating external payload without stamping)
  const clean = stripForbiddenFields(row || {});
  return schema.parse(clean);
}

/**
 * Stamping Function: Unconditionally validates row and stamps verified session userId.
 */
export function stampRow(
  table: string,
  rawRow: Record<string, any>,
  sessionUserId: string
): Record<string, any> {
  if (!sessionUserId || typeof sessionUserId !== 'string') {
    throw new Error('Valid session userId required for row stamping');
  }
  return validateRow(table, rawRow, sessionUserId);
}

/**
 * Sanitizes an entire batch array of rows for a table, stamping the authenticated userId.
 */
export function sanitizePayload(table: string, rows: any[], userId: string): any[] {
  if (!isTableAllowed(table)) {
    throw new Error(`Forbidden table: ${table}`);
  }
  return (rows || []).map((r) => validateRow(table, r, userId));
}

// ==============================================================================
// 5. JSON Columns Helper Serialization / Deserialization
// ==============================================================================

export function serializeJsonColumns(
  table: TableName,
  row: Record<string, any>
): Record<string, any> {
  const config = TABLE_CONFIG[table];
  if (!config) return row;

  const result = { ...row };
  for (const col of config.jsonColumns) {
    const val = result[col];
    if (val !== undefined && val !== null && typeof val !== 'string') {
      result[col] = JSON.stringify(val);
    }
  }
  return result;
}

export function deserializeJsonColumns(
  table: TableName,
  row: Record<string, any>
): Record<string, any> {
  const config = TABLE_CONFIG[table];
  if (!config) return row;

  const result = { ...row };
  for (const col of config.jsonColumns) {
    const val = result[col];
    if (typeof val === 'string') {
      try {
        result[col] = JSON.parse(val);
      } catch {
        // Keep as raw string if not valid JSON
      }
    }
  }
  return result;
}
