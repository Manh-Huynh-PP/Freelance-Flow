import 'server-only';

/**
 * Cloudflare D1 REST API Client for Freelance Flow
 *
 * Implements a zero-trust, server-side REST interface to Cloudflare D1 with:
 * 1. Strict parameter chunking (<= 90 params per statement) to avoid Error 10014
 * 2. Atomic multi-statement batching via D1 batch API endpoint
 * 3. Fail-closed credential validation
 * 4. Total secret masking: query parameters and API tokens are never logged
 */

export const D1_MAX_PARAMS_PER_STATEMENT = 90; // Cloudflare hard limit is 100; 90 provides safety headroom

export interface D1Config {
  accountId: string;
  databaseId: string;
  apiToken: string;
  apiBase?: string;
}

export interface D1Statement {
  sql: string;
  params?: any[];
}

export interface D1ResponseMeta {
  changes?: number;
  duration?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
  served_by?: string;
  changed_db?: boolean;
  size_after?: number;
}

export interface D1StatementResult<T = any> {
  success: boolean;
  meta?: D1ResponseMeta;
  results?: T[];
}

export interface CloudflareD1Envelope<T = any> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  messages: Array<{ code?: number; message?: string }>;
  result: Array<D1StatementResult<T>>;
}

/**
 * Retrieves and validates Cloudflare D1 environment variables.
 * Fails closed if any variable is missing.
 */
function getD1Config(): D1Config {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  const apiBase = (process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');

  if (!accountId || !databaseId || !apiToken) {
    throw new Error(
      'Cloudflare D1 configuration error: Missing required environment variables ' +
      '(CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, CLOUDFLARE_API_TOKEN)'
    );
  }

  return { accountId, databaseId, apiToken, apiBase };
}

/**
 * Sanitizes errors returned from Cloudflare API without exposing query parameters or secrets.
 */
function sanitizeD1Errors(errors: Array<{ code: number; message: string }>): string {
  if (!errors || errors.length === 0) return 'Unknown D1 execution error';
  return errors.map(e => `[Code ${e.code}] ${e.message}`).join('; ');
}

/**
 * Executes a single parameterized SQL query against Cloudflare D1.
 *
 * Returns array of row objects T[].
 * For write statements (INSERT/UPDATE/DELETE), returns an empty array.
 */
export async function query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const boundParams = params || [];

  // Parameter chunking check
  if (boundParams.length > D1_MAX_PARAMS_PER_STATEMENT) {
    // If it's a multi-row INSERT, split into batch chunks
    const chunkedInsert = tryChunkMultiRowInsert(sql, boundParams);
    if (chunkedInsert) {
      const batchResults = await batch<T>(chunkedInsert);
      return batchResults.flat();
    }

    throw new Error(
      `D1 parameter limit exceeded: Query has ${boundParams.length} parameters, ` +
      `exceeding safe limit of ${D1_MAX_PARAMS_PER_STATEMENT} (Cloudflare limit is 100). ` +
      `Please use batch() or chunking utilities.`
    );
  }

  const { accountId, databaseId, apiToken, apiBase } = getD1Config();
  const endpoint = `${apiBase}/accounts/${accountId}/d1/database/${databaseId}/query`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sql,
        params: boundParams,
      }),
      cache: 'no-store',
    });
  } catch (err: any) {
    // Secret hiding: do NOT log endpoint with credentials or query params
    throw new Error(`D1 network error during query execution: ${err?.message || 'Network failure'}`);
  }

  let envelope: CloudflareD1Envelope<T>;
  try {
    envelope = await response.json();
  } catch {
    throw new Error(`D1 response parsing failed (HTTP ${response.status})`);
  }

  if (!response.ok || !envelope.success || envelope.errors?.length > 0) {
    const errorDetails = sanitizeD1Errors(envelope.errors);
    throw new Error(`D1 query failed (HTTP ${response.status}): ${errorDetails}`);
  }

  const statementResult = envelope.result?.[0];
  if (!statementResult || statementResult.success === false) {
    throw new Error('D1 query returned unsuccessful statement result');
  }

  return (statementResult.results || []) as T[];
}

/**
 * Executes multiple SQL statements in an atomic batch transaction.
 *
 * Each statement in the batch must have <= 90 parameters. Statements exceeding
 * this limit are automatically partitioned if they are multi-row INSERTs.
 */
export async function batch<T = any>(
  statements: Array<{ sql: string; params?: any[] }>
): Promise<Array<T[]>> {
  if (!statements || statements.length === 0) {
    return [];
  }

  // Pre-process statements: expand any multi-row INSERTs that exceed parameter limit
  const normalizedStatements: Array<{ sql: string; params: any[] }> = [];

  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];
    const params = stmt.params || [];

    if (params.length > D1_MAX_PARAMS_PER_STATEMENT) {
      const chunked = tryChunkMultiRowInsert(stmt.sql, params);
      if (chunked) {
        normalizedStatements.push(...chunked);
        continue;
      }
      throw new Error(
        `D1 parameter limit exceeded at statement index ${i}: ` +
        `Statement has ${params.length} parameters, exceeding safe limit of ${D1_MAX_PARAMS_PER_STATEMENT}.`
      );
    }

    normalizedStatements.push({ sql: stmt.sql, params });
  }

  const { accountId, databaseId, apiToken, apiBase } = getD1Config();
  const endpoint = `${apiBase}/accounts/${accountId}/d1/database/${databaseId}/query`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        batch: normalizedStatements,
      }),
      cache: 'no-store',
    });
  } catch (err: any) {
    throw new Error(`D1 network error during batch execution: ${err?.message || 'Network failure'}`);
  }

  let envelope: CloudflareD1Envelope<T>;
  try {
    envelope = await response.json();
  } catch {
    throw new Error(`D1 batch response parsing failed (HTTP ${response.status})`);
  }

  if (!response.ok || !envelope.success || envelope.errors?.length > 0) {
    const errorDetails = sanitizeD1Errors(envelope.errors);
    throw new Error(`D1 batch failed (HTTP ${response.status}): ${errorDetails}`);
  }

  // Map results back in the order of execution
  return (envelope.result || []).map(r => (r.results || []) as T[]);
}

/**
 * Attempts to parse and split a multi-row INSERT statement with > 90 parameters
 * into multiple smaller INSERT statements of <= 90 parameters each.
 *
 * Supports patterns:
 * INSERT INTO table (c1, c2) VALUES (?, ?), (?, ?)...
 * INSERT OR REPLACE INTO table (c1, c2) VALUES (?, ?), (?, ?)...
 * INSERT ... ON CONFLICT DO UPDATE ...
 */
export function tryChunkMultiRowInsert(
  sql: string,
  params: any[]
): Array<{ sql: string; params: any[] }> | null {
  const match = sql.match(
    /^(\s*(?:INSERT|REPLACE|INSERT\s+OR\s+REPLACE|INSERT\s+OR\s+IGNORE)\s+INTO\s+[^\s(]+(?:\s*\([^)]+\))?\s+VALUES\s*)((?:\([^)]+\)\s*,\s*)*\([^)]+\))(.*)$/i
  );

  if (!match) return null;

  const prefix = match[1];
  const valuesClause = match[2];
  const suffix = match[3];

  const firstTupleMatch = valuesClause.match(/\(([^)]+)\)/);
  if (!firstTupleMatch) return null;

  const placeholdersInTuple = (firstTupleMatch[1].match(/\?/g) || []).length;
  if (placeholdersInTuple === 0) return null;

  const totalRows = Math.floor(params.length / placeholdersInTuple);
  if (totalRows <= 1) return null;

  const maxRowsPerChunk = Math.max(1, Math.floor(D1_MAX_PARAMS_PER_STATEMENT / placeholdersInTuple));
  const tupleTemplate = `(${Array(placeholdersInTuple).fill('?').join(', ')})`;

  const chunkedStatements: Array<{ sql: string; params: any[] }> = [];

  for (let r = 0; r < totalRows; r += maxRowsPerChunk) {
    const rowsInChunk = Math.min(maxRowsPerChunk, totalRows - r);
    const chunkTuples = Array(rowsInChunk).fill(tupleTemplate).join(', ');
    const chunkSql = `${prefix}${chunkTuples}${suffix}`;

    const startParamIdx = r * placeholdersInTuple;
    const endParamIdx = startParamIdx + rowsInChunk * placeholdersInTuple;
    const chunkParams = params.slice(startParamIdx, endParamIdx);

    chunkedStatements.push({
      sql: chunkSql,
      params: chunkParams,
    });
  }

  return chunkedStatements;
}

/**
 * Utility helper: Builds chunked INSERT statements from tabular data.
 * Used by /api/data and migration scripts.
 */
export function buildChunkedInsert(
  table: string,
  columns: string[],
  rows: any[][],
  onConflictClause: string = ''
): Array<{ sql: string; params: any[] }> {
  if (rows.length === 0) return [];

  const columnsCount = columns.length;
  if (columnsCount === 0) throw new Error('Cannot build INSERT with zero columns');

  const maxRowsPerChunk = Math.max(1, Math.floor(D1_MAX_PARAMS_PER_STATEMENT / columnsCount));
  const columnList = columns.map(c => `"${c}"`).join(', ');
  const singleRowPlaceholders = `(${Array(columnsCount).fill('?').join(', ')})`;
  const conflict = onConflictClause ? ` ${onConflictClause}` : '';

  const statements: Array<{ sql: string; params: any[] }> = [];

  for (let i = 0; i < rows.length; i += maxRowsPerChunk) {
    const chunkRows = rows.slice(i, i + maxRowsPerChunk);
    const placeholders = chunkRows.map(() => singleRowPlaceholders).join(', ');
    const sql = `INSERT OR REPLACE INTO "${table}" (${columnList}) VALUES ${placeholders}${conflict};`;
    const params = chunkRows.flat();

    statements.push({ sql, params });
  }

  return statements;
}
