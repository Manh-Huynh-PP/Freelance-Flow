'use client';

import { authFetch, auth } from '@/lib/supabase-auth';
import type {
  AppData,
  Client,
  Project,
  Task,
  Quote,
  AppSettings,
  ThemeSettings,
  AIAnalysis,
} from '@/lib/types';
import { initialAppData } from '@/lib/data';

// Helper to convert unknown errors to standard Error instances
export function toError(err: any): Error {
  if (err instanceof Error) return err;
  if (err?.message) return new Error(err.message);
  if (err?.error) return new Error(err.error);
  if (typeof err === 'string') return new Error(err);
  return new Error(JSON.stringify(err) || 'Unknown error');
}

// Helper to safely parse string array or return value as single-item array
const safeParseStringArray = (val: any): string[] => {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [val];
    } catch {
      return [val];
    }
  }
  return [];
};

const safeJsonParse = <T>(val: any, fallback: T): T => {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val !== 'string') return val as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
};

// Unique identifier per browser tab to prevent self-triggering BroadcastChannel listeners
const TAB_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;

// Cross-tab synchronization via BroadcastChannel('ff-data')
let dataChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  try {
    dataChannel = new BroadcastChannel('ff-data');
  } catch (err) {
    console.warn('[ff-data] Failed to initialize BroadcastChannel:', err);
  }
}

function notifyDataCommitted(tables: string[]) {
  if (dataChannel) {
    try {
      dataChannel.postMessage({
        channel: 'ff-data',
        type: 'MUTATION_COMMITTED',
        tabId: TAB_ID,
        payload: {
          tables,
          timestamp: Date.now(),
        },
      });
    } catch (err) {
      console.warn('[ff-data] Broadcast error:', err);
    }
  }
}

// Internal helper to submit collection batches to /api/data
async function postCollections(
  collections: Record<string, any[]>,
  mode: 'merge' | 'replace' | 'restore' = 'replace'
): Promise<void> {
  const res = await authFetch('/api/data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collections, mode }),
  });

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(errorBody.error || `HTTP ${res.status}: Failed to save data`);
  }
}

export class SupabaseDataService {
  /**
   * Loads all user data from /api/data into AppData format.
   * Completely eliminates client-side crypto; data arrives decrypted from the server.
   */
  static async loadAppData(): Promise<AppData> {
    const { data: user, error: userError } = await auth.getUser();
    if (userError) {
      console.error('[SupabaseDataService] Auth error:', userError);
      throw new Error('Authentication error: ' + userError.message);
    }
    if (!user) {
      throw new Error('User not authenticated');
    }

    try {
      const res = await authFetch('/api/data', { method: 'GET' });
      if (!res.ok) {
        const errorBody = await res.json().catch(() => ({}));
        throw new Error(errorBody.error || `HTTP ${res.status}: Failed to load app data`);
      }

      const envelope = await res.json();
      const data = envelope.data || envelope;

      const clients = data.clients || [];
      const projects = data.projects || [];
      const tasks = data.tasks || [];
      const quotes = data.quotes || [];
      const quoteItems = data.quote_items || [];
      const workSessions = data.work_sessions || [];
      const collaborators = data.collaborators || [];
      const categories = data.categories || [];
      const fixedCosts = data.fixed_costs || [];
      const expenses = data.expenses || [];
      const notes = data.notes || [];
      const events = data.events || [];
      const quoteTemplates = data.quote_templates || [];
      const collaboratorQuotes = data.collaborator_quotes || [];
      const aiAnalyses = data.ai_analyses || [];
      const aiProductivityAnalyses = data.ai_productivity_analyses || [];
      const userSettingsRows = data.user_settings || [];

      // Map settings
      let settings: AppSettings = initialAppData.appSettings;
      const settingsRow = Array.isArray(userSettingsRows) ? userSettingsRows[0] : userSettingsRows;
      if (settingsRow) {
        const defaultTheme: ThemeSettings = { primary: '#6366f1', accent: '#8b5cf6' };
        const rawTheme = safeJsonParse<any>(settingsRow.theme, defaultTheme);
        const parsedTheme: ThemeSettings =
          rawTheme && typeof rawTheme === 'object' && typeof rawTheme.primary === 'string'
            ? rawTheme
            : defaultTheme;

        const rawExtra = safeJsonParse<any>(settingsRow.settings_json, {});
        const extraSettings = rawExtra && typeof rawExtra === 'object' ? rawExtra : {};

        settings = {
          ...initialAppData.appSettings,
          language: settingsRow.language || 'en',
          theme: parsedTheme,
          currency: settingsRow.currency || 'VND',
          googleApiKey: settingsRow.google_api_key || '',
          googleModel: settingsRow.google_model || 'gemini-2.5-flash',
          ...extraSettings,
        };
      }

      return {
        ...initialAppData,
        clients: clients.map((c: any) => {
          const extraData = c.client_data || {};
          return {
            ...c,
            ...extraData,
            name: c.name || '',
            company: c.company || '',
            email: safeParseStringArray(c.email),
            phone: safeParseStringArray(c.phone),
            address: c.address || '',
            notes: c.notes || '',
          };
        }) as Client[],

        projects: projects.map((p: any) => {
          const extraData = p.project_data || {};
          const { client_id, start_date, end_date, task_ids, project_data, user_id, created_at, updated_at, ...restP } = p;
          return {
            ...restP,
            ...extraData,
            id: p.id,
            name: p.name || '',
            description: p.description || '',
            status: p.status || 'active',
            clientId: p.client_id || extraData.clientId || undefined,
            startDate: p.start_date ? new Date(p.start_date) : (extraData.startDate ? new Date(extraData.startDate) : undefined),
            endDate: p.end_date ? new Date(p.end_date) : (extraData.endDate ? new Date(extraData.endDate) : undefined),
            tasks: Array.isArray(p.task_ids)
              ? p.task_ids
              : (typeof p.task_ids === 'string' ? safeJsonParse(p.task_ids, []) : (Array.isArray(extraData.tasks) ? extraData.tasks : [])),
          };
        }) as Project[],

        tasks: tasks.map((task: any) => {
          const extraData = task.task_data || {};
          const {
            project_id, client_id, category_id, quote_id, start_date, task_data,
            user_id, created_at, updated_at, estimated_hours, actual_hours,
            eisenhower_quadrant, deleted_at,
            ...restTask
          } = task;

          return {
            ...restTask,
            ...extraData,
            id: task.id,
            name: task.name || '',
            description: task.description || '',
            status: task.status || 'todo',
            priority: task.priority || 'medium',
            projectId: task.project_id || extraData.projectId || undefined,
            clientId: task.client_id || extraData.clientId || '',
            categoryId: task.category_id || extraData.categoryId || 'default',
            quoteId: task.quote_id || extraData.quoteId || '',
            startDate: task.start_date ? new Date(task.start_date) : (extraData.startDate ? new Date(extraData.startDate) : new Date()),
            deadline: task.deadline ? new Date(task.deadline) : (extraData.deadline ? new Date(extraData.deadline) : new Date()),
            estimatedHours: task.estimated_hours ?? extraData.estimatedHours ?? 0,
            actualHours: task.actual_hours ?? extraData.actualHours ?? 0,
            eisenhowerQuadrant: task.eisenhower_quadrant || extraData.eisenhowerQuadrant || undefined,
            deletedAt: task.deleted_at || extraData.deletedAt || undefined,
            tags: Array.isArray(task.tags)
              ? task.tags
              : (typeof task.tags === 'string' ? safeJsonParse(task.tags, []) : []),
            vector: Array.isArray(task.vector)
              ? task.vector
              : (typeof task.vector === 'string' ? safeJsonParse(task.vector, undefined) : undefined),
            createdAt: task.created_at || extraData.createdAt || new Date().toISOString(),
          };
        }) as Task[],

        quotes: quotes.map((quote: any) => {
          const extraData = quote.quote_data || {};
          let sections = Array.isArray(extraData.sections) ? extraData.sections : [];
          if (sections.length === 0 && quoteItems.length > 0) {
            const matchingItems = quoteItems
              .filter((qi: any) => qi.quote_id === quote.id)
              .sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
            if (matchingItems.length > 0) {
              sections = [
                {
                  id: `section-${quote.id}-0`,
                  name: 'Items',
                  items: matchingItems.map((qi: any) => ({
                    id: qi.id,
                    description: qi.description || qi.name || '',
                    unitPrice: qi.unit_price ?? 0,
                    quantity: qi.quantity ?? 1,
                    customFields: {},
                  })),
                },
              ];
            }
          }
          return {
            ...extraData,
            id: quote.id,
            status: quote.status || extraData.status || 'draft',
            total: quote.total_amount ?? extraData.total ?? 0,
            sections,
            payments: extraData.payments || [],
            columns: extraData.columns,
            amountPaid: extraData.amountPaid || 0,
            paidDate: extraData.paidDate,
            paymentMethod: extraData.paymentMethod,
            paymentNotes: extraData.paymentNotes,
            grandTotalFormula: extraData.grandTotalFormula,
          };
        }) as Quote[],

        workSessions: workSessions.map((session: any) => ({
          ...session,
          taskId: session.task_id,
          projectId: session.project_id,
          startTime: new Date(session.start_time),
          endTime: session.end_time ? new Date(session.end_time) : undefined,
          durationMinutes: session.duration_minutes || 0,
        })),

        collaborators: collaborators.map((c: any) => {
          const extraData = c.collaborator_data || {};
          return {
            ...c,
            ...extraData,
            name: c.name || '',
            email: c.email || '',
            phone: c.phone || '',
            notes: c.notes || '',
          };
        }),

        categories: categories.map((c: any) => {
          const extraData = c.category_data || {};
          return { ...c, ...extraData };
        }),

        fixedCosts: fixedCosts.map((fc: any) => {
          const extraData = fc.cost_data || {};
          return {
            ...extraData,
            id: fc.id,
            name: fc.name || '',
            amount: fc.amount,
            frequency: fc.frequency,
            category: fc.category,
            isActive: fc.is_active !== undefined && fc.is_active !== null
              ? (fc.is_active === 1 || fc.is_active === true)
              : (extraData.isActive ?? true),
            startDate: extraData.startDate || fc.start_date,
            endDate: extraData.endDate || fc.end_date,
            createdAt: extraData.createdAt || fc.created_at,
            updatedAt: extraData.updatedAt || fc.updated_at,
          };
        }),

        expenses: expenses.map((e: any) => {
          const extraData = e.expense_data || {};
          return {
            ...e,
            ...extraData,
            name: e.name || '',
            notes: e.notes || '',
            projectId: e.project_id || extraData.projectId,
            taskId: e.task_id || extraData.taskId,
          };
        }),

        notes: notes.map((n: any) => {
          const extraData = n.note_data || {};
          const { note_data, user_id, created_at, updated_at, ...restNote } = n;
          const resolvedText = extraData.text ?? n.content ?? '';
          const resolvedContent = n.content || extraData.content || resolvedText;
          return {
            ...restNote,
            ...extraData,
            id: extraData.id ?? n.id,
            title: n.title || extraData.title || '',
            content: resolvedContent,
            text: resolvedText,
          };
        }),

        events: events.map((ev: any) => {
          const extraData = ev.event_data || {};
          return {
            ...ev,
            ...extraData,
            name: ev.name || '',
            notes: ev.notes || '',
            startTime: ev.start_time || extraData.startTime,
            endTime: ev.end_time || extraData.endTime,
            taskIds: ev.task_ids || extraData.taskIds || [],
          };
        }),

        quoteTemplates: quoteTemplates.map((t: any) => {
          const extraData = t.template_data || {};
          return { ...t, ...extraData };
        }),

        collaboratorQuotes: collaboratorQuotes.map((cq: any) => {
          const extraData = cq.quote_data || {};
          const { quote_data, collaborator_id, task_id, total_amount, user_id, created_at, updated_at, ...restCq } = cq;
          return {
            ...restCq,
            ...extraData,
            id: cq.id,
            collaboratorId: cq.collaborator_id ?? extraData.collaboratorId ?? '',
            taskId: cq.task_id ?? extraData.taskId ?? '',
            total: cq.total_amount ?? extraData.total ?? 0,
            paymentStatus: extraData.paymentStatus || (cq.status === 'paid' ? 'paid' : 'pending'),
          };
        }),

        aiAnalyses: aiAnalyses.map((a: any) => ({
          ...(a.analysis_data || {}),
          id: a.id,
          userId: a.user_id || 'user-1',
          timestamp: a.timestamp || a.created_at,
          analysis: safeJsonParse(a.analysis, a.analysis) || safeJsonParse(a.result, a.result),
        })),

        aiProductivityAnalyses: aiProductivityAnalyses.map((ap: any) => ({
          ...(ap.analysis_data || {}),
          id: ap.id,
          userId: ap.user_id || 'user-1',
          type: ap.type,
          result: ap.result,
          createdAt: ap.created_at,
        })),

        appSettings: settings,
      };
    } catch (error) {
      console.error('[SupabaseDataService] Error loading app data:', error);
      throw error;
    }
  }

  // 1. Clients
  static async saveClients(clients: Client[]): Promise<void> {
    const uniqueClients = Array.from(new Map(clients.map((c) => [c.id, c])).values());
    const payload = uniqueClients.map((c) => {
      const { id, name, email, phone, address, company, notes, ...extraData } = c as any;
      return {
        id,
        name: name || '',
        email: email || [],
        phone: phone || [],
        address: address || '',
        company: company || '',
        notes: notes || '',
        client_data: extraData,
      };
    });

    await postCollections({ clients: payload }, 'replace');
    notifyDataCommitted(['clients']);
  }

  // 2. Projects
  static async saveProjects(projects: Project[], validClientIds?: Set<string>): Promise<void> {
    const uniqueProjects = Array.from(new Map(projects.map((p) => [p.id, p])).values());
    const payload = uniqueProjects.map((p) => {
      const {
        id, name, description, clientId, status, startDate, endDate, tasks,
        client_id, start_date, end_date, task_ids, project_data, user_id, created_at, updated_at,
        ...extraData
      } = p as any;
      const rawClientId = clientId || client_id || null;
      const validClientId = rawClientId
        ? (validClientIds ? (validClientIds.has(rawClientId) ? rawClientId : null) : rawClientId)
        : null;

      return {
        id,
        name: name || '',
        description: description || '',
        client_id: validClientId,
        status: status || 'active',
        start_date: startDate instanceof Date ? startDate.toISOString() : startDate,
        end_date: endDate instanceof Date ? endDate.toISOString() : endDate,
        task_ids: tasks || [],
        project_data: { ...extraData, ...(validClientId ? { clientId: validClientId } : {}) },
      };
    });

    await postCollections({ projects: payload }, 'replace');
    notifyDataCommitted(['projects']);
  }

  // 3. Tasks
  static async saveTasks(tasks: Task[]): Promise<void> {
    const uniqueTasks = Array.from(new Map(tasks.map((t) => [t.id, t])).values());
    const payload = uniqueTasks.map((t) => {
      const {
        id, name, description, status, priority, projectId, clientId,
        categoryId, quoteId, startDate, deadline, estimatedHours,
        actualHours, eisenhowerQuadrant, tags, vector, deletedAt,
        project_id, client_id, category_id, quote_id, start_date, task_data,
        user_id, created_at, updated_at, estimated_hours, actual_hours,
        eisenhower_quadrant, deleted_at,
        ...extraData
      } = t as any;

      return {
        id,
        name: name || '',
        description: description || '',
        status: status || 'todo',
        priority: priority || 'medium',
        project_id: projectId || null,
        client_id: clientId || null,
        category_id: categoryId || 'default',
        quote_id: quoteId || null,
        start_date: startDate instanceof Date ? startDate.toISOString() : startDate,
        deadline: deadline instanceof Date ? deadline.toISOString() : deadline,
        estimated_hours: estimatedHours || 0,
        actual_hours: actualHours || 0,
        eisenhower_quadrant: eisenhowerQuadrant || null,
        tags: tags || [],
        vector: vector || null,
        deleted_at: deletedAt instanceof Date ? deletedAt.toISOString() : (deletedAt || null),
        task_data: extraData,
      };
    });

    await postCollections({ tasks: payload }, 'replace');
    notifyDataCommitted(['tasks']);
  }

  // 4. Quotes & Quote Items
  static async saveQuotes(quotes: Quote[]): Promise<void> {
    const uniqueQuotes = Array.from(new Map(quotes.map((q) => [q.id, q])).values());
    const quotesPayload = uniqueQuotes.map((q) => {
      const { id, status, total, quote_data, user_id, created_at, updated_at, total_amount, ...extraData } = q as any;
      return {
        id,
        title: id || 'Quote',
        description: '',
        status: status || 'draft',
        total_amount: total ?? total_amount ?? 0,
        quote_data: extraData,
      };
    });

    const allItems: any[] = [];
    let globalItemIndex = 0;
    const insertedQuoteIds = new Set(uniqueQuotes.map((q) => q.id).filter(Boolean));

    uniqueQuotes.forEach((quote) => {
      if (!quote || !quote.id || !insertedQuoteIds.has(quote.id)) return;
      if (quote.sections) {
        quote.sections.forEach((section: any, sectionIndex: number) => {
          if (section.items) {
            section.items.forEach((item: any, itemIndex: number) => {
              const rawItemId = item.id ? String(item.id) : `s${sectionIndex}-i${itemIndex}-${globalItemIndex}`;
              const itemId = rawItemId.startsWith(`${quote.id}:`) || rawItemId.startsWith(`${quote.id}-`)
                ? rawItemId
                : `${quote.id}:${rawItemId}`;
              const qty = item.quantity !== undefined ? (Number(item.quantity) || 0) : 1;
              const price = Number(item.unitPrice) || 0;
              allItems.push({
                id: itemId,
                quote_id: quote.id,
                name: item.description || '',
                description: item.description || '',
                quantity: qty,
                unit_price: price,
                total_price: price * qty,
                sort_order: globalItemIndex++,
              });
            });
          }
        });
      }
    });

    await postCollections({ quotes: quotesPayload, quote_items: allItems }, 'replace');
    notifyDataCommitted(['quotes', 'quote_items']);
  }

  // 5. User Settings
  static async saveSettings(settings: AppSettings): Promise<void> {
    const settingsData = {
      language: settings.language || 'en',
      theme: JSON.stringify(settings.theme || { primary: '#6366f1', accent: '#8b5cf6' }),
      currency: settings.currency || 'VND',
      google_api_key: settings.googleApiKey || '',
      google_model: settings.googleModel || 'gemini-2.5-flash',
      settings_json: settings,
    };

    await postCollections({ user_settings: [settingsData] }, 'replace');
    notifyDataCommitted(['user_settings']);
  }

  // 6. Work Sessions
  static async saveWorkSessions(sessions: any[]): Promise<void> {
    const payload = sessions.map((s) => ({
      id: s.id,
      task_id: s.taskId || null,
      project_id: s.projectId || null,
      start_time: s.startTime instanceof Date ? s.startTime.toISOString() : (s.startTime || null),
      end_time: s.endTime instanceof Date ? s.endTime.toISOString() : (s.endTime || null),
      duration_minutes: s.durationMinutes || 0,
      description: s.description || null,
    }));

    await postCollections({ work_sessions: payload }, 'replace');
    notifyDataCommitted(['work_sessions']);
  }

  // 7. Collaborators
  static async saveCollaborators(collaborators: any[]): Promise<void> {
    const uniqueCollaborators = Array.from(new Map(collaborators.map((c) => [c.id, c])).values());
    const payload = uniqueCollaborators.map((c) => {
      const { id, name, email, phone, role, rate, notes, ...extraData } = c;
      return {
        id,
        name: name || '',
        email: email || '',
        phone: phone || '',
        role: role || null,
        rate: rate || null,
        notes: notes || '',
        collaborator_data: extraData,
      };
    });

    await postCollections({ collaborators: payload }, 'replace');
    notifyDataCommitted(['collaborators']);
  }

  // 8. Collaborator Quotes
  static async saveCollaboratorQuotes(quotes: any[]): Promise<void> {
    const uniqueQuotes = Array.from(new Map(quotes.map((q) => [q.id, q])).values());
    const payload = uniqueQuotes.map((q) => {
      const {
        id, collaboratorId, taskId, status, total,
        collaborator_id, task_id, total_amount, quote_data, user_id, created_at, updated_at,
        ...extraData
      } = q;
      return {
        id,
        collaborator_id: collaboratorId || collaborator_id || null,
        task_id: taskId || task_id || null,
        status: status || extraData.paymentStatus || null,
        total_amount: total ?? total_amount ?? 0,
        quote_data: extraData,
      };
    });

    await postCollections({ collaborator_quotes: payload }, 'replace');
    notifyDataCommitted(['collaborator_quotes']);
  }

  // 9. Categories
  static async saveCategories(categories: any[]): Promise<void> {
    const payload = categories.map((c) => {
      const { id, name, color, icon, ...extraData } = c;
      return {
        id,
        name: name || '',
        color: color || null,
        icon: icon || null,
        category_data: extraData,
      };
    });

    await postCollections({ categories: payload }, 'replace');
    notifyDataCommitted(['categories']);
  }

  // 10. Quote Templates
  static async saveQuoteTemplates(templates: any[]): Promise<void> {
    const payload = templates.map((t) => {
      const { id, name, description, ...extraData } = t;
      return {
        id,
        name: name || '',
        description: description || '',
        template_data: extraData,
      };
    });

    await postCollections({ quote_templates: payload }, 'replace');
    notifyDataCommitted(['quote_templates']);
  }

  // 11. Notes
  static async saveNotes(notes: any[]): Promise<void> {
    const payload = notes.map((n) => {
      const { id, title, content, color, position, note_data, user_id, created_at, updated_at, ...extraData } = n;
      const resolvedContent = content || extraData.text || '';
      return {
        id: id !== undefined && id !== null ? String(id) : undefined,
        title: title || '',
        content: resolvedContent,
        color: color || null,
        position: position || null,
        note_data: { ...extraData, id, text: extraData.text ?? resolvedContent },
      };
    });

    await postCollections({ notes: payload }, 'replace');
    notifyDataCommitted(['notes']);
  }

  // 12. Events
  static async saveEvents(events: any[]): Promise<void> {
    const payload = events.map((e) => {
      const { id, name, startTime, endTime, taskIds, color, icon, notes, ...extraData } = e;
      return {
        id,
        name: name || '',
        start_time: startTime instanceof Date ? startTime.toISOString() : (startTime || null),
        end_time: endTime instanceof Date ? endTime.toISOString() : (endTime || null),
        task_ids: taskIds || [],
        color: color || null,
        icon: icon || null,
        notes: notes || '',
        event_data: extraData,
      };
    });

    await postCollections({ events: payload }, 'replace');
    notifyDataCommitted(['events']);
  }

  // 13. Fixed Costs
  static async saveFixedCosts(costs: any[]): Promise<void> {
    const payload = costs.map((c) => {
      const { id, name, amount, frequency, category, isActive, startDate, endDate, createdAt, updatedAt, ...extraData } = c;
      return {
        id,
        name: name || '',
        amount: amount || 0,
        frequency: frequency || 'monthly',
        category: category || null,
        is_active: isActive === false ? 0 : 1,
        cost_data: {
          ...extraData,
          startDate,
          endDate,
          createdAt,
          updatedAt,
        },
      };
    });

    await postCollections({ fixed_costs: payload }, 'replace');
    notifyDataCommitted(['fixed_costs']);
  }

  // 14. Expenses
  static async saveExpenses(expenses: any[]): Promise<void> {
    const payload = expenses.map((e) => {
      const { id, name, amount, date, category, projectId, taskId, notes, ...extraData } = e;
      return {
        id,
        name: name || '',
        amount: amount || 0,
        date: date instanceof Date ? date.toISOString() : (date || null),
        category: category || null,
        project_id: projectId || null,
        task_id: taskId || null,
        notes: notes || '',
        expense_data: extraData,
      };
    });

    await postCollections({ expenses: payload }, 'replace');
    notifyDataCommitted(['expenses']);
  }

  // 15. Single AI Analysis
  static async saveAIAnalysis(analysis: AIAnalysis): Promise<void> {
    const data = {
      id: analysis.id,
      timestamp: analysis.timestamp,
      analysis: analysis.analysis,
    };
    await postCollections({ ai_analyses: [data] }, 'merge');
    notifyDataCommitted(['ai_analyses']);
  }

  // 16. Entire App Data Save / Restore
  static async saveAppData(appData: AppData, forceWrite = false, isRestore = false): Promise<void> {
    const { data: user } = await auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const uniqueQuotes = Array.from(new Map((appData.quotes || []).map((q) => [q.id, q])).values());
    const allQuoteItems: any[] = [];
    let globalItemIndex = 0;
    uniqueQuotes.forEach((quote: any) => {
      if (!quote || !quote.id || !quote.sections) return;
      quote.sections.forEach((section: any, sectionIndex: number) => {
        if (!section.items) return;
        section.items.forEach((item: any, itemIndex: number) => {
          const rawItemId = item.id ? String(item.id) : `s${sectionIndex}-i${itemIndex}-${globalItemIndex}`;
          const itemId = rawItemId.startsWith(`${quote.id}:`) || rawItemId.startsWith(`${quote.id}-`)
            ? rawItemId
            : `${quote.id}:${rawItemId}`;
          const qty = item.quantity !== undefined ? (Number(item.quantity) || 0) : 1;
          const price = Number(item.unitPrice) || 0;
          allQuoteItems.push({
            id: itemId,
            quote_id: quote.id,
            name: item.description || '',
            description: item.description || '',
            quantity: qty,
            unit_price: price,
            total_price: price * qty,
            sort_order: globalItemIndex++,
          });
        });
      });
    });

    const collections: Record<string, any[]> = {
      clients: (appData.clients || []).map((c: any) => {
        const { id, name, email, phone, address, company, notes, ...extraData } = c;
        return {
          id,
          name: name || '',
          email: email || [],
          phone: phone || [],
          address: address || '',
          company: company || '',
          notes: notes || '',
          client_data: extraData,
        };
      }),
      projects: (appData.projects || []).map((p: any) => {
        const { id, name, description, clientId, status, startDate, endDate, tasks, ...extraData } = p;
        return {
          id,
          name: name || '',
          description: description || '',
          client_id: clientId || null,
          status: status || 'active',
          start_date: startDate instanceof Date ? startDate.toISOString() : startDate,
          end_date: endDate instanceof Date ? endDate.toISOString() : endDate,
          task_ids: tasks || [],
          project_data: { ...extraData, ...(clientId ? { clientId } : {}) },
        };
      }),
      tasks: (appData.tasks || []).map((t: any) => {
        const {
          id, name, description, status, priority, projectId, clientId,
          categoryId, quoteId, startDate, deadline, estimatedHours,
          actualHours, eisenhowerQuadrant, tags, vector, deletedAt,
          ...extraData
        } = t;
        return {
          id,
          name: name || '',
          description: description || '',
          status: t.status || 'todo',
          priority: t.priority || 'medium',
          project_id: projectId || null,
          client_id: clientId || null,
          category_id: categoryId || 'default',
          quote_id: quoteId || null,
          start_date: startDate instanceof Date ? startDate.toISOString() : startDate,
          deadline: deadline instanceof Date ? deadline.toISOString() : deadline,
          estimated_hours: estimatedHours || 0,
          actual_hours: actualHours || 0,
          eisenhower_quadrant: eisenhowerQuadrant || null,
          tags: tags || [],
          vector: vector || null,
          deleted_at: deletedAt instanceof Date ? deletedAt.toISOString() : (deletedAt || null),
          task_data: extraData,
        };
      }),
      quotes: uniqueQuotes.map((q: any) => {
        const { id, status, total, ...extraData } = q;
        return {
          id,
          title: id || 'Quote',
          description: '',
          status: status || 'draft',
          total_amount: total || 0,
          quote_data: extraData,
        };
      }),
      quote_items: allQuoteItems,
      collaborator_quotes: ((appData as any).collaboratorQuotes || []).map((cq: any) => {
        const { id, collaboratorId, taskId, status, total, ...extraData } = cq;
        return {
          id,
          collaborator_id: collaboratorId || null,
          task_id: taskId || null,
          status: status || extraData.paymentStatus || null,
          total_amount: total || 0,
          quote_data: extraData,
        };
      }),
      user_settings: [
        {
          language: appData.appSettings?.language || 'en',
          theme: JSON.stringify(appData.appSettings?.theme || { primary: '#6366f1', accent: '#8b5cf6' }),
          currency: appData.appSettings?.currency || 'VND',
          google_api_key: appData.appSettings?.googleApiKey || '',
          google_model: appData.appSettings?.googleModel || 'gemini-2.5-flash',
          settings_json: appData.appSettings || {},
        },
      ],
      work_sessions: (appData.workSessions || []).map((s: any) => ({
        id: s.id,
        task_id: s.taskId || null,
        project_id: s.projectId || null,
        start_time: s.startTime instanceof Date ? s.startTime.toISOString() : s.startTime,
        end_time: s.endTime instanceof Date ? s.endTime.toISOString() : s.endTime,
        duration_minutes: s.durationMinutes || 0,
        description: s.description || null,
      })),
      collaborators: ((appData as any).collaborators || []).map((c: any) => {
        const { id, name, email, phone, role, rate, notes, ...extraData } = c;
        return {
          id,
          name: name || '',
          email: email || '',
          phone: phone || '',
          role: role || null,
          rate: rate || null,
          notes: notes || '',
          collaborator_data: extraData,
        };
      }),
      categories: ((appData as any).categories || []).map((c: any) => {
        const { id, name, color, icon, ...extraData } = c;
        return {
          id,
          name: name || '',
          color: color || null,
          icon: icon || null,
          category_data: extraData,
        };
      }),
      quote_templates: ((appData as any).quoteTemplates || []).map((t: any) => {
        const { id, name, description, ...extraData } = t;
        return {
          id,
          name: name || '',
          description: description || '',
          template_data: extraData,
        };
      }),
      notes: ((appData as any).notes || []).map((n: any) => {
        const { id, title, content, color, position, ...extraData } = n;
        const resolvedContent = content || extraData.text || '';
        return {
          id: id !== undefined && id !== null ? String(id) : undefined,
          title: title || '',
          content: resolvedContent,
          color: color || null,
          position: position || null,
          note_data: { ...extraData, id, text: extraData.text ?? resolvedContent },
        };
      }),
      events: ((appData as any).events || []).map((e: any) => {
        const { id, name, startTime, endTime, taskIds, color, icon, notes, ...extraData } = e;
        return {
          id,
          name: name || '',
          start_time: startTime instanceof Date ? startTime.toISOString() : (startTime || null),
          end_time: endTime instanceof Date ? endTime.toISOString() : (endTime || null),
          task_ids: taskIds || [],
          color: color || null,
          icon: icon || null,
          notes: notes || '',
          event_data: extraData,
        };
      }),
      fixed_costs: ((appData as any).fixedCosts || []).map((fc: any) => {
        const { id, name, amount, frequency, category, isActive, ...extraData } = fc;
        return {
          id,
          name: name || '',
          amount: amount || 0,
          frequency: frequency || 'monthly',
          category: category || null,
          is_active: isActive === false ? 0 : 1,
          cost_data: extraData,
        };
      }),
      expenses: ((appData as any).expenses || []).map((e: any) => {
        const { id, name, amount, date, category, projectId, taskId, notes, ...extraData } = e;
        return {
          id,
          name: name || '',
          amount: amount || 0,
          date: date instanceof Date ? date.toISOString() : (date || null),
          category: category || null,
          project_id: projectId || null,
          task_id: taskId || null,
          notes: notes || '',
          expense_data: extraData,
        };
      }),
      ai_analyses: ((appData as any).aiAnalyses || []).map((a: any) => ({
        id: a.id,
        timestamp: a.timestamp,
        analysis: a.analysis,
      })),
      ai_productivity_analyses: ((appData as any).aiProductivityAnalyses || []).map((ap: any) => ({
        id: ap.id,
        type: ap.type || 'productivity',
        result: ap.result || ap,
        analysis_data: ap,
      })),
    };

    await postCollections(collections, isRestore ? 'restore' : 'replace');
    notifyDataCommitted(Object.keys(collections));
  }

  // 17. Full User Data Wipe
  static async clearAllUserData(): Promise<void> {
    const res = await authFetch('/api/data', {
      method: 'DELETE',
    });

    if (!res.ok) {
      const errorBody = await res.json().catch(() => ({}));
      throw new Error(errorBody.error || `HTTP ${res.status}: Failed to clear user data`);
    }

    notifyDataCommitted([
      'clients', 'projects', 'tasks', 'quotes', 'quote_items',
      'work_sessions', 'collaborators', 'collaborator_quotes', 'categories',
      'quote_templates', 'notes', 'events', 'fixed_costs', 'expenses',
      'ai_analyses', 'user_settings',
    ]);
  }

  // 18. Cross-Tab Subscription via BroadcastChannel
  static subscribeToChanges(callback: () => void): () => void {
    if (typeof window === 'undefined' || !('BroadcastChannel' in window)) {
      return () => {};
    }

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('ff-data');
      channel.onmessage = (event) => {
        // Ignore messages originating from the current browser tab to prevent self-invalidation races
        if (
          event.data?.channel === 'ff-data' &&
          event.data?.type === 'MUTATION_COMMITTED' &&
          event.data?.tabId !== TAB_ID
        ) {
          callback();
        }
      };
    } catch (err) {
      console.warn('[ff-data] Failed to subscribe:', err);
      return () => {};
    }

    return () => {
      if (channel) {
        channel.close();
      }
    };
  }
}
