import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { requireSession, SessionError } from '../../../lib/server/session';
import { query, batch, buildChunkedInsert } from '../../../lib/server/d1';
import { encryptField, decryptField } from '../../../lib/server/crypto';
import {
  TABLE_CONFIG,
  BUSINESS_TABLES,
  isTableAllowed,
  validateRow,
  serializeJsonColumns,
  deserializeJsonColumns,
  TableName,
} from '../../../lib/server/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Helper to safely decrypt fields without failing the entire batch on plain data
async function safeDecrypt(val: any): Promise<any> {
  if (val === null || val === undefined || val === '') return val;
  if (typeof val !== 'string') return val;
  if (!val.startsWith('v2:')) {
    return val;
  }
  try {
    return await decryptField(val);
  } catch (err) {
    console.warn('[Data Proxy] Field decryption warning:', err);
    return val;
  }
}

// Leaf-to-root table deletion order to respect foreign key integrity
const LEAF_TO_ROOT_TABLES: readonly TableName[] = [
  'quote_items',
  'work_sessions',
  'collaborator_quotes',
  'ai_productivity_analyses',
  'ai_analyses',
  'expenses',
  'fixed_costs',
  'events',
  'notes',
  'tasks',
  'quotes',
  'quote_templates',
  'projects',
  'categories',
  'collaborators',
  'clients',
  'user_settings',
] as const;

/**
 * GET /api/data
 * 
 * Fetches user data from Cloudflare D1 with automatic decryption and JSON parsing.
 * - With query param ?table=tableName: returns rows for that single table.
 * - Without query param: fetches all 16 business tables + user_settings in a single D1 batch.
 */
export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireSession(req);
    const table = req.nextUrl.searchParams.get('table');

    if (table) {
      if (!isTableAllowed(table)) {
        return NextResponse.json(
          { error: `Table '${table}' is not permitted` },
          { status: 400 }
        );
      }

      const tbl = table as TableName;
      const config = TABLE_CONFIG[tbl];
      const rows = await query<Record<string, any>>(
        `SELECT * FROM "${tbl}" WHERE user_id = ?`,
        [sessionUser.userId]
      );

      const processedRows = await Promise.all(
        rows.map(async (row) => {
          const deserialized = deserializeJsonColumns(tbl, row);
          for (const col of config.encryptedColumns) {
            if (deserialized[col]) {
              deserialized[col] = await safeDecrypt(deserialized[col]);
            }
          }
          return deserialized;
        })
      );

      return NextResponse.json(
        {
          success: true,
          table: tbl,
          data: processedRows,
          [tbl]: processedRows,
        },
        { status: 200 }
      );
    }

    // Full AppData load: all 16 business tables + user_settings
    const tablesToLoad: TableName[] = [...BUSINESS_TABLES, 'user_settings'];
    const statements = tablesToLoad.map((tbl) => ({
      sql: `SELECT * FROM "${tbl}" WHERE user_id = ?;`,
      params: [sessionUser.userId],
    }));

    const resultsMatrix = await batch<Record<string, any>>(statements);
    const collections: Record<string, any[]> = {};

    for (let i = 0; i < tablesToLoad.length; i++) {
      const tbl = tablesToLoad[i];
      const config = TABLE_CONFIG[tbl];
      const rows = resultsMatrix[i] || [];

      collections[tbl] = await Promise.all(
        rows.map(async (row) => {
          const deserialized = deserializeJsonColumns(tbl, row);
          for (const col of config.encryptedColumns) {
            if (deserialized[col]) {
              deserialized[col] = await safeDecrypt(deserialized[col]);
            }
          }
          return deserialized;
        })
      );
    }

    return NextResponse.json(
      {
        success: true,
        data: collections,
        ...collections,
      },
      { status: 200 }
    );
  } catch (err: any) {
    const status = err instanceof SessionError ? err.statusCode : 500;
    return NextResponse.json(
      { error: err.message || 'Internal Server Error' },
      { status }
    );
  }
}

/**
 * POST /api/data
 * 
 * Ingests batch updates with Zod validation, user_id tenant stamping,
 * server-side AES-256-GCM encryption, and D1 parameter chunking (<= 90 params).
 * 
 * Body: { collections: { [table]: rows[] }, mode?: 'merge' | 'replace' | 'restore' }
 */
export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireSession(req);

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: 'Malformed JSON payload' },
        { status: 400 }
      );
    }

    if (!body || typeof body !== 'object' || !body.collections || typeof body.collections !== 'object') {
      return NextResponse.json(
        { error: 'Invalid payload: collections object required' },
        { status: 400 }
      );
    }

    const mode: 'merge' | 'replace' | 'restore' | undefined = body.mode;
    if (mode !== undefined && mode !== 'merge' && mode !== 'replace' && mode !== 'restore') {
      return NextResponse.json(
        { error: "Invalid mode: expected 'merge', 'replace', or 'restore'" },
        { status: 400 }
      );
    }

    // Whitelist check across all submitted collections
    for (const tbl of Object.keys(body.collections)) {
      if (!isTableAllowed(tbl)) {
        return NextResponse.json(
          { error: `Table '${tbl}' is not permitted` },
          { status: 400 }
        );
      }
      if (!Array.isArray(body.collections[tbl])) {
        return NextResponse.json(
          { error: `Collections for '${tbl}' must be an array` },
          { status: 400 }
        );
      }
    }

    const statements: Array<{ sql: string; params: any[] }> = [];
    let totalProcessedRows = 0;

    // Handle full database wipe in 'restore' mode
    if (mode === 'restore') {
      for (const tbl of LEAF_TO_ROOT_TABLES) {
        statements.push({
          sql: `DELETE FROM "${tbl}" WHERE user_id = ?;`,
          params: [sessionUser.userId],
        });
      }
    }

    // Process each collection
    for (const [table, rawRows] of Object.entries(body.collections as Record<string, any[]>)) {
      const tbl = table as TableName;
      const config = TABLE_CONFIG[tbl];

      // Handle table clearing in 'replace' mode
      if (mode === 'replace') {
        statements.push({
          sql: `DELETE FROM "${tbl}" WHERE user_id = ?;`,
          params: [sessionUser.userId],
        });
      }

      if (rawRows.length === 0) {
        continue;
      }

      // Sanitize rows, stamp user_id, encrypt sensitive fields, serialize JSON
      const processedRows: Array<Record<string, any>> = [];
      for (const rawRow of rawRows) {
        const sanitized = validateRow(tbl, rawRow, sessionUser.userId);

        for (const col of config.encryptedColumns) {
          if (sanitized[col] !== undefined && sanitized[col] !== null && sanitized[col] !== '') {
            const valStr = typeof sanitized[col] === 'string'
              ? sanitized[col]
              : JSON.stringify(sanitized[col]);

            if (!valStr.startsWith('v2:')) {
              sanitized[col] = await encryptField(valStr);
            }
          }
        }

        const serialized = serializeJsonColumns(tbl, sanitized);
        processedRows.push(serialized);
      }

      totalProcessedRows += processedRows.length;

      // Collect active columns present across processed rows
      const columnSet = new Set<string>();
      for (const r of processedRows) {
        for (const k of Object.keys(r)) {
          if (config.allowedColumns.has(k)) {
            columnSet.add(k);
          }
        }
      }
      const columns = Array.from(columnSet);
      if (columns.length === 0) continue;

      const rowTuples = processedRows.map((r) =>
        columns.map((c) => (r[c] === undefined ? null : r[c]))
      );

      // Build chunked INSERT OR REPLACE statements (<= 90 parameters each)
      const chunkedStmts = buildChunkedInsert(tbl, columns, rowTuples);
      statements.push(...chunkedStmts);
    }

    if (statements.length > 0) {
      await batch(statements);
    }

    return NextResponse.json(
      {
        success: true,
        count: totalProcessedRows,
      },
      { status: 200 }
    );
  } catch (err: any) {
    const status = err instanceof SessionError ? err.statusCode : 500;
    return NextResponse.json(
      { error: err.message || 'Internal Server Error' },
      { status }
    );
  }
}

/**
 * DELETE /api/data
 * 
 * Clears user data from Cloudflare D1.
 * - With query param ?table=tableName: deletes all rows for that table for the authenticated user.
 * - Without query param: wipes all 16 business tables + user_settings for the authenticated user.
 */
export async function DELETE(req: NextRequest) {
  try {
    const sessionUser = await requireSession(req);
    const table = req.nextUrl.searchParams.get('table');

    if (table) {
      if (!isTableAllowed(table)) {
        return NextResponse.json(
          { error: `Table '${table}' is not permitted` },
          { status: 400 }
        );
      }

      await query(`DELETE FROM "${table}" WHERE user_id = ?`, [sessionUser.userId]);
      return NextResponse.json({ success: true, table }, { status: 200 });
    }

    // Wipe all tables for this user in leaf-to-root order
    const deleteStatements = LEAF_TO_ROOT_TABLES.map((tbl) => ({
      sql: `DELETE FROM "${tbl}" WHERE user_id = ?;`,
      params: [sessionUser.userId],
    }));

    await batch(deleteStatements);

    return NextResponse.json(
      { success: true, message: 'All user data cleared' },
      { status: 200 }
    );
  } catch (err: any) {
    const status = err instanceof SessionError ? err.statusCode : 500;
    return NextResponse.json(
      { error: err.message || 'Internal Server Error' },
      { status }
    );
  }
}
