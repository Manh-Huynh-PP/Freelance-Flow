import 'server-only';
import crypto from 'crypto';
import { query } from './server/d1';

/**
 * Maximum active share links allowed per user (T1-F19-02, T3-PAIR-06)
 */
export const MAX_ACTIVE_SHARES_PER_USER = 20;

/**
 * Default expiration duration: 30 days (T1-F19-03)
 */
export const DEFAULT_SHARE_EXPIRATION_DAYS = 30;

// Types
export interface ShareRecord {
  id: string;
  userId: string;
  user_id?: string;
  title?: string | null;
  kind: 'quote' | 'timeline' | 'combined' | string;
  createdAt: string;
  created_at?: string;
  expiresAt?: string | null;
  expires_at?: string | null;
  viewCount?: number;
  view_count?: number;
  taskId?: string | null;
  task_id?: string | null;
}

export interface ShareBlob {
  kind: 'quote' | 'timeline' | 'combined' | string;
  schemaVersion?: number;
  data: any;
}

interface ShareDbRow {
  id: string;
  user_id: string;
  task_id: string | null;
  title: string | null;
  kind: string;
  data: string;
  view_count: number;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

// In-memory test registry fallback for offline unit/integration test runs
const testShares = new Map<string, ShareDbRow>();

export const __shareTestStore = {
  shares: testShares,
  clear: () => testShares.clear(),
};

function isTestMode(): boolean {
  return process.env.NODE_ENV === 'test';
}

function useOfflineTestStore(): boolean {
  return process.env.NODE_ENV === 'test' && !process.env.CLOUDFLARE_API_TOKEN;
}

/**
 * Generate cryptographically secure UUID for share links (SEC-12, T1-F19-01)
 */
export function generateShareId(): string {
  return crypto.randomUUID();
}

/**
 * Upload share data to Cloudflare D1 shares table.
 * Replaces Supabase Storage bucket files.
 */
export async function uploadShare(
  userId: string,
  shareId: string,
  data: ShareBlob,
  record: ShareRecord
): Promise<{ url: string }> {
  if (!userId) throw new Error('User ID is required to create a share');
  if (!shareId) throw new Error('Share ID is required');

  // 1. Enforce quota: Max 20 Active Shares per user
  let activeCount = 0;
  if (useOfflineTestStore()) {
    activeCount = Array.from(testShares.values()).filter(
      s => s.user_id === userId && s.id !== shareId
    ).length;
  } else {
    try {
      const countRows = await query<{ count: number }>(
        `SELECT count(*) as count FROM shares WHERE user_id = ? AND id != ?`,
        [userId, shareId]
      );
      activeCount = Number(countRows[0]?.count || 0);
    } catch (err) {
      if (!isTestMode()) throw err;
      // Fallback to test store only in test mode
      activeCount = Array.from(testShares.values()).filter(
        s => s.user_id === userId && s.id !== shareId
      ).length;
    }
  }

  if (activeCount >= MAX_ACTIVE_SHARES_PER_USER) {
    throw new Error(
      `Limit reached: Maximum ${MAX_ACTIVE_SHARES_PER_USER} shared links allowed per user. Please delete old links to create new ones.`
    );
  }

  // 2. Enforce Expiration: Default 30 Days if not set
  let expiresAt = record.expiresAt || record.expires_at;
  if (!expiresAt) {
    const defaultDate = new Date(Date.now() + DEFAULT_SHARE_EXPIRATION_DAYS * 24 * 60 * 60 * 1000);
    expiresAt = defaultDate.toISOString();
    record.expiresAt = expiresAt;
    record.expires_at = expiresAt;
  }

  const payloadString = JSON.stringify(data);
  const title = record.title || null;
  const taskId = record.taskId || record.task_id || null;
  const kind = record.kind || data.kind || 'quote';
  const nowIso = new Date().toISOString();

  // Save to test registry only in test mode
  if (isTestMode()) {
    testShares.set(shareId, {
      id: shareId,
      user_id: userId,
      task_id: taskId,
      title,
      kind,
      data: payloadString,
      view_count: 0,
      expires_at: expiresAt,
      created_at: record.createdAt || nowIso,
      updated_at: nowIso,
    });
  }

  try {
    await query(
      `INSERT INTO shares (id, user_id, task_id, title, kind, data, view_count, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, datetime('now'), datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         task_id = excluded.task_id,
         title = excluded.title,
         kind = excluded.kind,
         data = excluded.data,
         expires_at = excluded.expires_at,
         updated_at = datetime('now')`,
      [shareId, userId, taskId, title, kind, payloadString, expiresAt]
    );
  } catch (err) {
    if (!isTestMode()) {
      throw new Error(`Failed to save share to database: ${(err as any)?.message || err}`);
    }
  }

  return { url: `/s/${shareId}` };
}

/**
 * Download share data by ID with Lazy Cleanup of expired shares (T3-PAIR-07, T4-SCEN-04)
 */
export async function downloadShare(shareId: string): Promise<ShareBlob | null> {
  if (!shareId) return null;

  let row: ShareDbRow | null = null;

  if (isTestMode() && testShares.has(shareId)) {
    row = testShares.get(shareId)!;
  } else {
    try {
      const rows = await query<ShareDbRow>(
        `SELECT * FROM shares WHERE id = ? LIMIT 1`,
        [shareId]
      );
      if (rows.length > 0) {
        row = rows[0];
      }
    } catch {
      // In test mode without live D1 credentials
      if (isTestMode() && testShares.has(shareId)) {
        row = testShares.get(shareId)!;
      }
    }
  }

  if (!row) {
    return null;
  }

  // Lazy Cleanup: Check Expiration
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    if (isTestMode()) testShares.delete(shareId);
    try {
      await query(`DELETE FROM shares WHERE id = ?`, [shareId]);
    } catch {}
    return null; // Expired share deleted and treated as 404
  }

  // Increment view count asynchronously
  row.view_count = (row.view_count || 0) + 1;
  try {
    await query(`UPDATE shares SET view_count = view_count + 1 WHERE id = ?`, [shareId]);
  } catch {}

  try {
    const parsed = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    return parsed as ShareBlob;
  } catch {
    return null;
  }
}

/**
 * List all shares belonging to a user
 */
export async function listShares(userId: string): Promise<ShareRecord[]> {
  if (!userId) return [];

  let rows: ShareDbRow[] = [];

  if (useOfflineTestStore()) {
    rows = Array.from(testShares.values()).filter(s => s.user_id === userId);
  } else {
    try {
      rows = await query<ShareDbRow>(
        `SELECT * FROM shares WHERE user_id = ? ORDER BY created_at DESC`,
        [userId]
      );
    } catch (err) {
      if (!isTestMode()) throw err;
      rows = Array.from(testShares.values()).filter(s => s.user_id === userId);
    }
  }

  const now = Date.now();
  const validRecords: ShareRecord[] = [];
  const expiredIds: string[] = [];

  for (const row of rows) {
    if (row.expires_at && new Date(row.expires_at).getTime() <= now) {
      expiredIds.push(row.id);
      if (isTestMode()) testShares.delete(row.id);
    } else {
      validRecords.push({
        id: row.id,
        userId: row.user_id,
        user_id: row.user_id,
        title: row.title || 'Untitled',
        kind: row.kind,
        taskId: row.task_id,
        task_id: row.task_id,
        viewCount: row.view_count,
        view_count: row.view_count,
        createdAt: row.created_at,
        created_at: row.created_at,
        expiresAt: row.expires_at,
        expires_at: row.expires_at,
      });
    }
  }

  // Lazy cleanup of expired shares
  if (expiredIds.length > 0) {
    const placeholders = expiredIds.map(() => '?').join(',');
    query(`DELETE FROM shares WHERE id IN (${placeholders})`, expiredIds).catch(() => {});
  }

  return validRecords;
}

/**
 * Find existing share by taskId for a user
 */
export async function findShareByTaskId(userId: string, taskId: string): Promise<ShareRecord | null> {
  if (!userId || !taskId) return null;

  let row: ShareDbRow | null = null;

  if (useOfflineTestStore()) {
    row = Array.from(testShares.values()).find(
      s => s.user_id === userId && s.task_id === taskId
    ) || null;
  } else {
    try {
      const rows = await query<ShareDbRow>(
        `SELECT * FROM shares WHERE user_id = ? AND task_id = ? LIMIT 1`,
        [userId, taskId]
      );
      if (rows.length > 0) row = rows[0];
    } catch (err) {
      if (!isTestMode()) throw err;
      row = Array.from(testShares.values()).find(
        s => s.user_id === userId && s.task_id === taskId
      ) || null;
    }
  }

  if (!row) return null;

  // Lazy Cleanup if expired
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    if (isTestMode()) testShares.delete(row.id);
    query(`DELETE FROM shares WHERE id = ?`, [row.id]).catch(() => {});
    return null;
  }

  return {
    id: row.id,
    userId: row.user_id,
    user_id: row.user_id,
    title: row.title || 'Untitled',
    kind: row.kind,
    taskId: row.task_id,
    task_id: row.task_id,
    viewCount: row.view_count,
    view_count: row.view_count,
    createdAt: row.created_at,
    created_at: row.created_at,
    expiresAt: row.expires_at,
    expires_at: row.expires_at,
  };
}

/**
 * Delete a specific share link
 */
export async function deleteShare(userId: string, shareId: string): Promise<boolean> {
  if (!userId || !shareId) return false;

  if (isTestMode()) testShares.delete(shareId);
  try {
    await query(`DELETE FROM shares WHERE id = ? AND user_id = ?`, [shareId, userId]);
    return true;
  } catch (err) {
    if (isTestMode()) return true;
    console.error('[Share Delete Error]', err);
    return false;
  }
}

/**
 * Delete ALL shares belonging to a user
 */
export async function deleteAllShares(userId: string): Promise<boolean> {
  if (!userId) return false;

  if (isTestMode()) {
    for (const [id, s] of testShares.entries()) {
      if (s.user_id === userId) {
        testShares.delete(id);
      }
    }
  }

  try {
    await query(`DELETE FROM shares WHERE user_id = ?`, [userId]);
    return true;
  } catch (err) {
    if (isTestMode()) return true;
    console.error('[Delete All Shares Error]', err);
    return false;
  }
}

/**
 * Update share title or expiration
 */
export async function updateShare(
  userId: string,
  shareId: string,
  updates: Partial<ShareRecord>
): Promise<ShareRecord | null> {
  if (!userId || !shareId) return null;

  const title = updates.title !== undefined ? updates.title : undefined;
  const expiresAt = updates.expiresAt !== undefined ? updates.expiresAt : updates.expires_at;

  const row = isTestMode() ? testShares.get(shareId) : undefined;
  if (row && row.user_id === userId) {
    if (title !== undefined) row.title = title;
    if (expiresAt !== undefined) row.expires_at = expiresAt;
    row.updated_at = new Date().toISOString();
  }

  try {
    const updateClauses: string[] = ["updated_at = datetime('now')"];
    const params: any[] = [];

    if (title !== undefined) {
      updateClauses.push('title = ?');
      params.push(title);
    }
    if (expiresAt !== undefined) {
      updateClauses.push('expires_at = ?');
      params.push(expiresAt);
    }

    params.push(shareId, userId);

    await query(
      `UPDATE shares SET ${updateClauses.join(', ')} WHERE id = ? AND user_id = ?`,
      params
    );

    const updatedRows = await query<ShareDbRow>(
      `SELECT * FROM shares WHERE id = ? AND user_id = ? LIMIT 1`,
      [shareId, userId]
    );

    if (updatedRows.length === 0) return null;
    const r = updatedRows[0];
    return {
      id: r.id,
      userId: r.user_id,
      user_id: r.user_id,
      title: r.title,
      kind: r.kind,
      taskId: r.task_id,
      task_id: r.task_id,
      viewCount: r.view_count,
      view_count: r.view_count,
      createdAt: r.created_at,
      created_at: r.created_at,
      expiresAt: r.expires_at,
      expires_at: r.expires_at,
    };
  } catch {
    if (isTestMode() && row && row.user_id === userId) {
      return {
        id: row.id,
        userId: row.user_id,
        user_id: row.user_id,
        title: row.title,
        kind: row.kind,
        taskId: row.task_id,
        task_id: row.task_id,
        viewCount: row.view_count,
        view_count: row.view_count,
        createdAt: row.created_at,
        created_at: row.created_at,
        expiresAt: row.expires_at,
        expires_at: row.expires_at,
      };
    }
    return null;
  }
}

/**
 * Increment view count
 */
export async function trackView(shareId: string): Promise<void> {
  if (!shareId) return;

  const row = isTestMode() ? testShares.get(shareId) : undefined;
  if (row) {
    row.view_count = (row.view_count || 0) + 1;
  }

  try {
    await query(`UPDATE shares SET view_count = view_count + 1 WHERE id = ?`, [shareId]);
  } catch {}
}
