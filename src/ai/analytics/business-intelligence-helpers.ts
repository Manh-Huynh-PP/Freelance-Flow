// File mới: src/ai/analytics/business-intelligence-helpers.ts
import type { AppData, Task, Quote, CollaboratorQuote, Client, QuoteColumn } from '@/lib/types';
import { DateRange } from 'react-day-picker';
import { i18n } from '@/lib/i18n';
import { safeEval } from '@/lib/helpers/formula-parser';
import {
  calculateFixedCostsBreakdown,
  calculateMonthlyFixedCostsMap,
} from '@/lib/helpers/fixed-cost-calculator';

// Helper: derive the "paid date" for a main quote.
// Priority: explicit quote.paidDate -> earliest paid payment.date -> undefined
function getMainQuotePaidDate(q?: Quote): string | undefined {
  if (!q) return undefined;
  const anyQ = q as any;
  if (anyQ.paidDate) return anyQ.paidDate as string;
  const pays = anyQ.payments as any[] | undefined;
  if (Array.isArray(pays) && pays.length > 0) {
    const paid = pays
      .filter(p => p && p.status === 'paid' && p.date)
      .map(p => new Date(p.date as string).getTime())
      .sort((a, b) => a - b);
    if (paid.length > 0) return new Date(paid[0]).toISOString();
  }
  return undefined;
}

// --- SHARED HELPER: Calculate quote total with grandTotalFormula support ---
// This helper calculates the row value for a given item and column
function calcRowValShared(item: any, column: QuoteColumn, allCols: QuoteColumn[]): number {
  try {
    if (column.rowFormula) {
      const rowVals: Record<string, number> = {};
      allCols.forEach(c => {
        if (c.type === 'number' && c.id !== column.id) {
          const val = c.id === 'unitPrice' ? Number(item.unitPrice) || 0 : Number(item.customFields?.[c.id]) || 0;
          rowVals[c.id] = val;
        }
      });
      let expr = column.rowFormula;
      Object.entries(rowVals).forEach(([cid, val]) => { expr = expr.replaceAll(cid, String(val)); });
      const result = safeEval(expr);
      return !isNaN(result) ? Number(result) : 0;
    }
    if (column.id === 'unitPrice') return Number(item.unitPrice) || 0;
    return Number(item.customFields?.[column.id]) || 0;
  } catch { return 0; }
}

// Shared function to compute quote total with grandTotalFormula support
export function computeQuoteTotalWithFormula(q?: Quote): number {
  if (!q?.sections) return (q as any)?.total || 0;
  const cols = (q.columns || [{ id: 'description', name: 'Description', type: 'text' }, { id: 'unitPrice', name: 'Unit Price', type: 'number', calculation: { type: 'sum' } }] as QuoteColumn[]);

  // Find unitPrice column OR fallback to any number column with sum calculation
  const unitCol = cols.find(c => c.id === 'unitPrice');
  const sumCols = cols.filter(c => c.type === 'number' && c.calculation?.type === 'sum');
  const primarySumCol = unitCol || sumCols[0]; // Use unitPrice if exists, otherwise first sum column

  // Calculate base priceSum from primary sum column
  let priceSum = 0;
  if (primarySumCol) {
    priceSum = q.sections.reduce((acc, sec) => acc + (sec.items?.reduce((ia, it) => ia + calcRowValShared(it, primarySumCol, cols), 0) || 0), 0);
  }

  // If no grandTotalFormula, return priceSum or fallback to stored total
  const formulaSrc = (q as any).grandTotalFormula as string | undefined;
  if (!formulaSrc || formulaSrc.trim() === '') {
    return priceSum > 0 ? priceSum : ((q as any)?.total || 0);
  }

  // Process grandTotalFormula with variable substitution
  try {
    let formula = formulaSrc;

    // Auto-add + between adjacent variables
    formula = formula.replace(/(\})\s*(\{)/g, '}+{');

    // Calculate column calculation results for ALL number columns with calculations
    const calculationResults: { id: string; name: string; type: string; result: number }[] = [];
    cols.forEach(col => {
      if (col.type === 'number' && col.calculation) {
        let result = 0;
        const allValues = q.sections.flatMap(sec =>
          (sec.items || []).map(it => calcRowValShared(it, col, cols))
        );

        if (col.calculation.type === 'sum') {
          result = allValues.reduce((a, b) => a + b, 0);
        } else if (col.calculation.type === 'average') {
          result = allValues.length > 0 ? allValues.reduce((a, b) => a + b, 0) / allValues.length : 0;
        } else if (col.calculation.type === 'custom' && col.calculation.formula) {
          try {
            let colFormula = col.calculation.formula;
            const colSum = allValues.reduce((a, b) => a + b, 0);
            colFormula = colFormula.replace(/@sum/gi, colSum.toString());
            colFormula = colFormula.replace(/@count/gi, allValues.length.toString());
            result = safeEval(colFormula);
          } catch { result = 0; }
        }
        calculationResults.push({ id: col.id, name: col.name, type: col.calculation.type, result });
      }
    });

    // Support system variables (use priceSum from primary column or 0 if no column)
    formula = formula
      .replace(/\{Price\}/g, priceSum.toString())
      .replace(/\{P\}/g, priceSum.toString())
      .replace(/\{\s*priceSum\s*\}/g, priceSum.toString());

    // Support column calculation results using column names
    calculationResults.forEach((calc, index) => {
      const value = typeof calc.result === 'number' ? calc.result : 0;
      const varName = calc.name.replace(/\s+/g, '');
      formula = formula.replaceAll(`{${varName}}`, value.toString());
      formula = formula.replaceAll(`{${varName}Calc}`, value.toString());
      formula = formula.replaceAll(`{${String.fromCharCode(65 + index)}}`, value.toString());
      formula = formula.replaceAll(`{${calc.id}}`, value.toString());
    });

    const result = safeEval(formula);
    if (typeof result === 'number' && !isNaN(result)) return result;
    return priceSum > 0 ? priceSum : ((q as any)?.total || 0);
  } catch {
    return priceSum > 0 ? priceSum : ((q as any)?.total || 0);
  }
}

// --- STAGE 1: LOCAL CALCULATION HELPERS ---

/**
 * Tính toán các chỉ số tài chính cốt lõi: Doanh thu, Chi phí, và Lợi nhuận
 * Dựa trên các giao dịch đã được thanh toán trong khoảng thời gian đã chọn.
 */
export function calculateFinancialSummary(appData: AppData, dateRange: { from?: Date; to?: Date }) {
  // Helper: safe date parsing
  const toDate = (d?: string | Date) => (d ? new Date(d) : undefined);
  const inRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const from = dateRange.from ? new Date(dateRange.from) : undefined;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;

    // Normalize dates to start/end of day for proper comparison
    if (from) {
      from.setHours(0, 0, 0, 0);
    }
    if (to) {
      to.setHours(23, 59, 59, 999);
    }

    // Normalize check date to ignore time
    const checkDate = new Date(dt);
    checkDate.setHours(12, 0, 0, 0); // Use noon to avoid timezone issues

    console.log(`📊 FinancialSummary inRange: ${d} -> ${checkDate.toISOString()} vs [${from?.toISOString()} to ${to?.toISOString()}]`);

    if (from && checkDate < from) {
      console.log(`   ❌ Before range start`);
      return false;
    }
    if (to && checkDate > to) {
      console.log(`   ❌ After range end`);
      return false;
    }
    console.log(`   ✅ In range`);
    return true;
  };

  // For this summary, prioritize payment dates; fallback to task deadline only when missing
  const tasksAll = (appData.tasks || []).filter(t => !t?.deletedAt && t?.status !== 'archived');

  // Index helpers for quick lookups
  const quoteById = new Map<string, Quote>((appData.quotes || []).map(q => [q.id, q]));
  const collabQuoteById = new Map<string, CollaboratorQuote>((appData.collaboratorQuotes || []).map(cq => [cq.id, cq]));

  // Compute quote totals exactly like TaskDetailsDialog (unitPrice with rowFormula support)
  const calcRowVal = (item: any, column: QuoteColumn, allCols: QuoteColumn[]): number => {
    try {
      if (column.rowFormula) {
        const rowVals: Record<string, number> = {};
        allCols.forEach(c => {
          if (c.type === 'number' && c.id !== column.id) {
            const val = c.id === 'unitPrice' ? Number(item.unitPrice) || 0 : Number(item.customFields?.[c.id]) || 0;
            rowVals[c.id] = val;
          }
        });
        let expr = column.rowFormula;
        Object.entries(rowVals).forEach(([cid, val]) => { expr = expr.replaceAll(cid, String(val)); });
        const result = safeEval(expr);
        return !isNaN(result) ? Number(result) : 0;
      }
      if (column.id === 'unitPrice') return Number(item.unitPrice) || 0;
      return Number(item.customFields?.[column.id]) || 0;
    } catch { return 0; }
  };

  // Use shared helper with grandTotalFormula support
  const computeQuoteTotal = (q?: Quote): number => computeQuoteTotalWithFormula(q);

  const computeCollabQuoteTotal = (cq?: CollaboratorQuote): number => {
    if (!cq) return 0;
    if (!cq.sections || cq.sections.length === 0) {
      return (cq as any)?.total || 0;
    }
    const cols = (cq.columns || [{ id: 'description', name: 'Description', type: 'text' }, { id: 'unitPrice', name: 'Unit Price', type: 'number', calculation: { type: 'sum' } }] as QuoteColumn[]);
    const unitCol = cols.find(c => c.id === 'unitPrice');
    if (!unitCol) return (cq as any)?.total || 0;
    const computed = cq.sections.reduce((acc, sec) => acc + (sec.items?.reduce((ia, it) => ia + calcRowVal(it, unitCol, cols), 0) || 0), 0);
    // Fallback to stored total if computed is 0 (e.g., custom columns without unitPrice)
    return computed > 0 ? computed : ((cq as any)?.total || 0);
  };

  // Sum only PAID payments that fall within the selected date range.
  // If a payment has no explicit date, fallback to quote.paidDate; if still missing, caller can control via task deadline check elsewhere.
  const sumPaidPayments = (q: Quote, totalHint?: number, fallbackDate?: string | Date): number => {
    const payments = (q as any).payments as any[] | undefined;
    const total = typeof totalHint === 'number' ? totalHint : computeQuoteTotal(q);

    // If has payment entries, only count those marked as 'paid' AND whose date is in range (prefer payment entry date, then quote.paidDate, then fallbackDate)
    if (Array.isArray(payments) && payments.length > 0) {
      return payments.reduce((s, p) => {
        if (!p || p.status !== 'paid') return s;
        const pd = p.date || (q as any).paidDate || fallbackDate;
        if (!inRange(pd)) return s;
        if (String(p.amountType || '') === 'percent') {
          const pct = Math.max(0, Math.min(100, Number(p.percent || 0)));
          return s + (total * pct / 100);
        }
        const amt = Number(p.amount || 0);
        return s + (amt > 0 ? amt : 0);
      }, 0);
    }

    // If has explicit amountPaid field, use it only when paidDate (or fallbackDate) is in range
    if (typeof (q as any).amountPaid === 'number') {
      const pd = (q as any).paidDate || fallbackDate;
      if (inRange(pd)) {
        return (q as any).amountPaid || 0;
      }
      return 0;
    }

    // If quote has explicit status 'paid', assume full amount only when paidDate (or fallback) in range
    if ((q as any).status === 'paid') {
      const pd = (q as any).paidDate || fallbackDate;
      if (inRange(pd)) return total;
    }

    // DEFAULT: If no payment data exists, assume "Chưa thanh toán" = 0 revenue
    // Revenue only counts when explicitly marked as paid
    return 0;
  };

  // Revenue per spec: Include tasks that have paid payments (even if not done yet - like deposits)
  // This allows counting revenue from deposits/advance payments
  const revenue = tasksAll.reduce((sum, t) => {
    // Don't include archived tasks, but include all other statuses if they have payments
    if (t.status === 'archived') return sum;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (!q) return sum;
    const total = computeQuoteTotal(q);
    // prioritize payment dates; fallback to task deadline
    const received = sumPaidPayments(q, total, t.deadline);

    // Debug log for payment date filtering
    if (received > 0) {
      const payments = (q as any).payments as any[] | undefined;
      const paymentDates = payments?.map(p => ({
        date: p.date || (q as any).paidDate || t.deadline,
        status: p.status,
        amount: p.amount
      })) || [];
      console.log(`💰 Task "${t.name}" (${t.status}) revenue: ${received}, payment dates:`, paymentDates);
    }

    return sum + (received || 0);
  }, 0);

  // Costs CTV: bỏ điều kiện trạng thái payment. Dùng paidDate của task (suy ra từ quote chính) hoặc deadline của task;
  // số tiền lấy amountPaid nếu có, ngược lại lấy full total của CTV quote.
  const collaboratorCosts = tasksAll.reduce((sum, t) => {
    const links = t.collaboratorQuotes || [];
    const taskCollabCost = links.reduce((s, link) => {
      const cq = collabQuoteById.get(link.quoteId);
      if (!cq) return s;
      const total = computeCollabQuoteTotal(cq);
      const amount = typeof (cq as any).amountPaid === 'number' ? (cq as any).amountPaid : total;
      if (amount <= 0) return s;
      const taskPaidDate = t.quoteId ? getMainQuotePaidDate(quoteById.get(t.quoteId)) : undefined;
      const pd = taskPaidDate || t.deadline || t.endDate || t.startDate;
      if (!inRange(pd)) return s;
      console.log(`💰 Collaborator cost for task "${t.name}": ${amount} (quote ${link.quoteId})`);
      return s + amount;
    }, 0);
    return sum + taskCollabCost;
  }, 0);

  // Fixed costs for the selected date range (unified calendar-exact calculator)
  const fixedCosts = calculateFixedCostsBreakdown(appData?.fixedCosts || [], dateRange).total;
  const costs = collaboratorCosts + fixedCosts;

  // Profit = Revenue - Total Costs (collaborator + fixed)
  const profit = revenue - costs;

  console.log('📊 Financial Summary Debug:', {
    tasksConsidered: tasksAll.length,
    completedTasks: tasksAll.filter(t => t.status === 'done').length,
    revenue,
    collaboratorCosts,
    fixedCosts,
    totalCosts: costs,
    // Sum only paid payments within range. Priority:
    // payment.date -> collaboratorQuote.paidDate -> mainQuote.paidDate/earliest paid payment -> task dates
    profit
  });

  return { revenue, costs, profit };
}
/**
 * Phân tích cơ cấu doanh thu theo khách hàng.
 */
export function calculateRevenueBreakdown(appData: AppData, dateRange: { from?: Date; to?: Date }): { name: string; value: number }[] {
  // Normalize date-in-range check to match Financial Summary
  const toDate = (d?: string | Date) => (d ? new Date(d) : undefined);
  const inRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const from = dateRange.from ? new Date(dateRange.from) : undefined;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;
    if (from) from.setHours(0, 0, 0, 0);
    if (to) to.setHours(23, 59, 59, 999);
    const check = new Date(dt);
    check.setHours(12, 0, 0, 0);
    if (from && check < from) return false;
    if (to && check > to) return false;
    return true;
  };
  const getTaskDate = (t: Task) => t.endDate || t.deadline || t.startDate;
  // collaboratorQuote.paidDate -> mainQuote.paidDate/earliest paid payment -> task dates
  const clientById = new Map<string, Client>((appData.clients || []).map(c => [c.id, c]));
  const quoteById = new Map<string, Quote>((appData.quotes || []).map(q => [q.id, q]));

  // Get translation helper
  const T = i18n[appData?.appSettings?.language || 'en'];

  // Group revenue by client for tasks in range (paid amounts only, any non-archived status)
  // Use shared helper with grandTotalFormula support
  const computeQuoteTotal = (q2?: Quote): number => computeQuoteTotalWithFormula(q2);
  const totalsByClient = new Map<string, number>();
  for (const t of appData.tasks || []) {
    if (t.deletedAt || t.status === 'archived') continue;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    let amount = 0;
    if (q) {
      const payments = (q as any).payments as any[] | undefined;
      if (Array.isArray(payments) && payments.length > 0) {
        amount = payments.reduce((s, p) => {
          if (!p || p.status !== 'paid') return s;
          const pd = p.date || (q as any).paidDate || t.deadline || t.endDate || t.startDate;
          if (!inRange(pd)) return s;
          const totalComputed = computeQuoteTotal(q);
          const inc = p.amountType === 'percent'
            ? (totalComputed * Math.max(0, Math.min(100, p.percent ?? 0)) / 100)
            : Math.max(0, Number(p.amount || 0));
          return s + (inc || 0);
        }, 0);
      } else if (typeof (q as any).amountPaid === 'number') {
        const pd = (q as any).paidDate || t.deadline || t.endDate || t.startDate;
        amount = inRange(pd) ? Math.max(0, Number((q as any).amountPaid || 0)) : 0;
      } else if ((q as any).status === 'paid') {
        const pd = (q as any).paidDate || t.deadline || t.endDate || t.startDate;
        const total = computeQuoteTotal(q);
        amount = inRange(pd) ? total : 0;
      }
    }
    // Only include if amount determined by a payment/completion falling in range
    if (amount > 0) {
      const key = t.clientId || 'unknown';
      totalsByClient.set(key, (totalsByClient.get(key) || 0) + amount);
    }
  }

  // Map to display shape with client names
  const result = Array.from(totalsByClient.entries()).map(([clientId, value]) => {
    const name = clientById.get(clientId)?.name || T.unknownClient;
    return { name, value };
  });

  // Sort desc by value for nicer charts
  result.sort((a, b) => b.value - a.value);
  return result;
}

/**
 * Calculate detailed task breakdown for revenue and costs
 */
export function calculateTaskDetails(appData: AppData, dateRange: { from?: Date; to?: Date }) {
  const toDate = (d?: string | Date) => (d ? new Date(d) : undefined);
  const inRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const from = dateRange.from ? new Date(dateRange.from) : undefined;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;

    // Normalize dates to start/end of day for proper comparison
    if (from) {
      from.setHours(0, 0, 0, 0);
    }
    if (to) {
      to.setHours(23, 59, 59, 999);
    }

    // Normalize check date to ignore time
    const checkDate = new Date(dt);
    checkDate.setHours(12, 0, 0, 0); // Use noon to avoid timezone issues

    console.log(`📅 inRange check: ${d} -> ${checkDate.toISOString()} vs [${from?.toISOString()} to ${to?.toISOString()}]`);

    if (from && checkDate < from) {
      console.log(`   ❌ Before range start`);
      return false;
    }
    if (to && checkDate > to) {
      console.log(`   ❌ After range end`);
      return false;
    }
    console.log(`   ✅ In range`);
    return true;
  };
  const getTaskDate = (t: Task) => t.endDate || t.deadline || t.startDate;

  const clientById = new Map<string, Client>((appData.clients || []).map(c => [c.id, c]));
  const collaboratorById = new Map<string, any>((appData.collaborators || []).map(c => [c.id, c]));
  const quoteById = new Map<string, Quote>((appData.quotes || []).map(q => [q.id, q]));
  const collabQuoteById = new Map<string, any>((appData.collaboratorQuotes || []).map(cq => [cq.id, cq]));

  // Get translation helper
  const T = i18n[appData?.appSettings?.language || 'en'];

  const revenueItems: any[] = [];
  const costItems: any[] = [];

  console.log('🔍 calculateTaskDetails Debug:', {
    totalTasks: appData.tasks?.length || 0,
    nonArchivedTasks: (appData.tasks || []).filter(t => !t.deletedAt && t.status !== 'archived').length,
    collaboratorQuotes: appData.collaboratorQuotes?.length || 0,
    dateRange,
    selectedPeriod: dateRange.from ? `${dateRange.from.toISOString().split('T')[0]} to ${dateRange.to?.toISOString().split('T')[0]}` : 'all-time'
  });

  // Add detailed period check
  const testDate = new Date('2024-08-27'); // Animation task paidDate
  console.log('🗓️ Test date 2024-08-27 inRange:', inRange(testDate));

  // Revenue items from tasks - include any non-archived task that has PAID payments in range
  for (const t of appData.tasks || []) {
    if (t.deletedAt || t.status === 'archived') continue;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (q) {
      // Compute quote total for percent payments and fallback paths (status=paid without explicit payments)
      // Use shared helper with grandTotalFormula support
      const computeQuoteTotal = (q2?: Quote): number => computeQuoteTotalWithFormula(q2);

      let amount = 0;
      const payments = (q as any).payments as any[] | undefined;
      if (Array.isArray(payments) && payments.length > 0) {
        amount = payments.reduce((s, p) => {
          if (!p || p.status !== 'paid') return s;
          const pd = p.date || (q as any).paidDate || t.deadline || t.endDate || t.startDate;
          if (!inRange(pd)) return s;
          const totalComputed = computeQuoteTotal(q);
          const inc = p.amountType === 'percent'
            ? (totalComputed * Math.max(0, Math.min(100, p.percent ?? 0)) / 100)
            : (p.amount || 0);
          return s + (inc || 0);
        }, 0);
      } else if (typeof (q as any).amountPaid === 'number') {
        const pd = (q as any).paidDate || t.deadline || t.endDate || t.startDate;
        amount = inRange(pd) ? ((q as any).amountPaid || 0) : 0;
      } else if ((q as any).status === 'paid') {
        // Fallback: if quote is marked as fully paid, include total when paid date (or task deadline) is in range
        const pd = (q as any).paidDate || t.deadline || t.endDate || t.startDate;
        const total = computeQuoteTotal(q);
        amount = inRange(pd) ? total : 0;
      }

      if (amount > 0) {
        revenueItems.push({
          id: t.id,
          name: t.name,
          clientName: clientById.get(t.clientId)?.name || T.unknownClient,
          amount,
          type: 'revenue'
        });
      }
    }
  }

  // Cost items from collaborator quotes - NEW SPEC: ignore payment structures/status entirely.
  // For each collaborator quote linked to a task: amount = amountPaid || computedTotal (fallback to stored total);
  // date = mainQuote.paidDate (or earliest paid payment) || task.deadline || task.endDate || task.startDate.
  for (const t of (appData.tasks || [])) {
    if (t.deletedAt || t.status === 'archived') continue;
    const links = t.collaboratorQuotes || [];
    if (!links.length) continue;
    const taskPaidDate = t.quoteId ? getMainQuotePaidDate(quoteById.get(t.quoteId)) : undefined;
    const costDate = taskPaidDate || t.deadline || t.endDate || t.startDate;
    for (const link of links) {
      const cq = collabQuoteById.get(link.quoteId);
      if (!cq) continue;
      // robust total
      let total = 0;
      if (cq.sections && cq.sections.length > 0) {
        const cols = (cq.columns || [{ id: 'description', name: 'Description', type: 'text' }, { id: 'unitPrice', name: 'Unit Price', type: 'number', calculation: { type: 'sum' } }] as QuoteColumn[]);
        const unitCol = cols.find((c: QuoteColumn) => c.id === 'unitPrice');
        if (unitCol) {
          total = cq.sections.reduce((acc: number, sec: any) => acc + (sec.items?.reduce((ia: number, it: any) => {
            try {
              if ((unitCol as any).rowFormula) {
                const rowVals: Record<string, number> = {};
                cols.forEach((c: QuoteColumn) => {
                  if (c.type === 'number' && c.id !== unitCol.id) {
                    const val = c.id === 'unitPrice' ? Number((it as any).unitPrice) || 0 : Number((it as any).customFields?.[c.id]) || 0;
                    rowVals[c.id] = val;
                  }
                });
                let expr = (unitCol as any).rowFormula as string;
                Object.entries(rowVals).forEach(([cid, val]) => { expr = expr.replaceAll(cid, String(val)); });
                const r = safeEval(expr);
                return ia + (!isNaN(r) ? Number(r) : 0);
              }
              return ia + (Number((it as any).unitPrice) || 0);
            } catch { return ia; }
          }, 0) || 0), 0);
        }
      }
      if (total <= 0) total = (cq as any)?.total || 0;
      const amount = typeof (cq as any).amountPaid === 'number' ? (cq as any).amountPaid : total;
      if (amount > 0 && inRange(costDate)) {
        const collaborator = collaboratorById.get(link.collaboratorId);
        costItems.push({
          id: `${t.id}-${link.quoteId}`,
          name: `${t.name} (${collaborator?.name || 'Unknown'})`,
          clientName: clientById.get(t.clientId)?.name || T.unknownClient,
          amount,
          type: 'cost'
        });
      }
    }
  }

  console.log('🎯 Final results:', {
    revenueItems: revenueItems.length,
    costItems: costItems.length
  });

  // Only collaborator cost items are included; general expenses are excluded by new spec

  return {
    revenueItems: revenueItems.sort((a, b) => b.amount - a.amount),
    costItems: costItems.sort((a, b) => b.amount - a.amount)
  };
}
// --- STAGE 2: AI-POWERED ANALYSIS ---



// Additional metrics per spec
export function calculateAdditionalFinancials(appData: AppData, dateRange: { from?: Date; to?: Date }) {
  const toDate = (d?: string | Date) => (d ? new Date(d) : undefined);
  const inRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const from = dateRange.from ? new Date(dateRange.from) : undefined;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;
    if (from && dt < from) return false;
    if (to && dt > to) return false;
    return true;
  };
  const getTaskDate = (t: Task) => t.endDate || t.deadline || t.startDate;

  const quoteById = new Map<string, Quote>((appData.quotes || []).map(q => [q.id, q]));
  // Use shared helper with grandTotalFormula support
  const computeQuoteTotal = (q?: Quote): number => computeQuoteTotalWithFormula(q);

  const sumRemainingPayments = (q: Quote, totalHint?: number): number => {
    const payments = (q as any).payments as any[] | undefined;
    const total = typeof totalHint === 'number' ? totalHint : computeQuoteTotal(q);

    console.log(`🔮 Future revenue calc for quote ${q.id}: total=${total}`);

    // If no payment data exists, entire amount is future revenue
    if (!Array.isArray(payments) || payments.length === 0) {
      console.log(`   → No payments, future revenue: ${total}`);
      return total;
    }

    // Calculate total paid amount
    const totalPaid = payments.reduce((s, p) => {
      if (!p || p.status !== 'paid') return s;
      if (String(p.amountType || '') === 'percent') {
        const pct = Math.max(0, Math.min(100, Number(p.percent || 0)));
        return s + (total * pct / 100);
      }
      const amt = Number(p.amount || 0);
      return s + (amt > 0 ? amt : 0);
    }, 0);

    // Future revenue = remaining unpaid amount
    const remaining = Math.max(0, total - totalPaid);
    console.log(`   → Total paid: ${totalPaid}, remaining future: ${remaining}`);
    return remaining;
  };

  // For Future Revenue: include tasks where taskDate <= rangeEnd
  // This ensures unpaid tasks are tracked as long as viewing a range that includes their date
  const taskDateInOrBeforeRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;
    // Task is included if its date is <= the end of selected range (or always if no range)
    if (to && dt > to) return false;
    return true;
  };

  const tasksForFutureRevenue = (appData.tasks || []).filter(t => !t.deletedAt && t.status !== 'archived' && taskDateInOrBeforeRange(getTaskDate(t)));
  const tasksInRange = (appData.tasks || []).filter(t => !t.deletedAt && t.status !== 'archived' && inRange(getTaskDate(t)));

  // Future revenue: tasks with any status except archived - calculate remaining unpaid amounts
  // UPDATED: Uses tasksForFutureRevenue (taskDate <= rangeEnd) so unpaid tasks are always tracked
  const futureRevenue = tasksForFutureRevenue.reduce((sum, t) => {
    if (t.status === 'archived') return sum;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (!q) return sum;
    const total = computeQuoteTotal(q);

    // Check if task has any payment data
    const hasPaymentData = (() => {
      const payments = (q as any).payments as any[] | undefined;
      if (Array.isArray(payments) && payments.length > 0) return true;
      if (typeof (q as any).amountPaid === 'number' && (q as any).amountPaid > 0) return true;
      if ((q as any).status === 'paid') return true;
      return false;
    })();

    // For onhold tasks: only include if they have payment data (partial payment scenario)
    if (t.status === 'onhold') {
      if (hasPaymentData) {
        // Include unpaid portion as future revenue
        const remaining = sumRemainingPayments(q, total);
        console.log(`🔮 Task "${t.name}" (onhold with payments) future revenue: ${remaining}`);
        return sum + remaining;
      }
      // No payment data = skip (will go to lost revenue)
      return sum;
    }

    const remaining = sumRemainingPayments(q, total);
    console.log(`🔮 Task "${t.name}" (${t.status}) future revenue: ${remaining}`);
    return sum + remaining;
  }, 0);

  // Lost revenue: only onhold tasks WITHOUT any payment data
  // If an onhold task has received ANY payment, it goes to Revenue (paid) + Future Revenue (unpaid)
  const lostRevenue = tasksInRange.reduce((sum, t) => {
    if (t.status !== 'onhold') return sum;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (!q) return sum;

    // Check if task has any payment data
    const hasPaymentData = (() => {
      const payments = (q as any).payments as any[] | undefined;
      if (Array.isArray(payments) && payments.length > 0) return true;
      if (typeof (q as any).amountPaid === 'number' && (q as any).amountPaid > 0) return true;
      if ((q as any).status === 'paid') return true;
      return false;
    })();

    // Only count as lost revenue if NO payment data exists
    if (hasPaymentData) {
      return sum; // Skip - paid portion is in Revenue, unpaid is in Future Revenue
    }

    const total = computeQuoteTotal(q);
    return sum + total;
  }, 0);

  return { futureRevenue, lostRevenue };
}

/**
 * Calculate task details for future revenue and lost revenue
 */
export function calculateAdditionalTaskDetails(appData: AppData, dateRange: { from?: Date; to?: Date }) {
  const toDate = (d?: string | Date) => (d ? new Date(d) : undefined);
  const inRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const from = dateRange.from ? new Date(dateRange.from) : undefined;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;
    if (from && dt < from) return false;
    if (to && dt > to) return false;
    return true;
  };
  const getTaskDate = (t: Task) => t.endDate || t.deadline || t.startDate;

  const clientById = new Map<string, Client>((appData.clients || []).map(c => [c.id, c]));
  const quoteById = new Map<string, Quote>((appData.quotes || []).map(q => [q.id, q]));

  // Get translation helper
  const T = i18n[appData?.appSettings?.language || 'en'];

  // Use shared helper with grandTotalFormula support
  const computeQuoteTotal = (q: Quote): number => computeQuoteTotalWithFormula(q);

  const sumRemainingPayments = (q: Quote, totalHint?: number): number => {
    const payments = (q as any).payments as any[] | undefined;
    const total = typeof totalHint === 'number' ? totalHint : computeQuoteTotal(q);

    if (!Array.isArray(payments) || payments.length === 0) {
      return total; // Future revenue for quotes without payment data
    }

    // Calculate total paid amount
    const totalPaid = payments.reduce((s, p) => {
      if (!p || p.status !== 'paid') return s;
      if (String(p.amountType || '') === 'percent') {
        const pct = Math.max(0, Math.min(100, Number(p.percent || 0)));
        return s + (total * pct / 100);
      }
      const amt = Number(p.amount || 0);
      return s + (amt > 0 ? amt : 0);
    }, 0);

    // Return remaining unpaid amount
    return Math.max(0, total - totalPaid);
  };

  // For Future Revenue: include tasks where taskDate <= rangeEnd
  // This ensures unpaid tasks are tracked as long as viewing a range that includes their date
  const taskDateInOrBeforeRange = (d?: string | Date) => {
    const dt = toDate(d);
    if (!dt) return false;
    const to = dateRange.to ? new Date(dateRange.to) : undefined;
    if (to && dt > to) return false;
    return true;
  };

  const tasksForFutureRevenue = (appData.tasks || []).filter(t => !t.deletedAt && t.status !== 'archived' && taskDateInOrBeforeRange(getTaskDate(t)));
  const tasksInRange = (appData.tasks || []).filter(t => !t.deletedAt && t.status !== 'archived' && inRange(getTaskDate(t)));

  const futureRevenueItems: any[] = [];
  const lostRevenueItems: any[] = [];

  // Helper to check if quote has any payment data
  const hasPaymentData = (q: Quote): boolean => {
    const payments = (q as any).payments as any[] | undefined;
    if (Array.isArray(payments) && payments.length > 0) return true;
    if (typeof (q as any).amountPaid === 'number' && (q as any).amountPaid > 0) return true;
    if ((q as any).status === 'paid') return true;
    return false;
  };

  // Future revenue items: all tasks (taskDate <= rangeEnd) except archived with remaining unpaid amounts
  // UPDATED: Uses tasksForFutureRevenue so unpaid tasks are always tracked
  for (const t of tasksForFutureRevenue) {
    if (t.status === 'archived') continue;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (!q) continue;

    const total = computeQuoteTotal(q);

    // For onhold tasks: only include if they have payment data
    if (t.status === 'onhold') {
      if (!hasPaymentData(q)) continue; // Skip - will go to lost revenue
    }

    const remainingAmount = sumRemainingPayments(q, total);

    if (remainingAmount > 0) {
      futureRevenueItems.push({
        id: t.id,
        name: t.name,
        clientName: clientById.get(t.clientId)?.name || T.unknownClient,
        amount: remainingAmount,
        type: 'future-revenue',
        status: t.status
      });
    }
  }

  // Lost revenue items: only onhold tasks WITHOUT any payment data
  for (const t of tasksInRange) {
    if (t.status !== 'onhold') continue;
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (!q) continue;

    // Only count as lost revenue if NO payment data exists
    if (hasPaymentData(q)) continue; // Skip - paid→Revenue, unpaid→Future Revenue

    const total = computeQuoteTotal(q);
    if (total > 0) {
      lostRevenueItems.push({
        id: t.id,
        name: t.name,
        clientName: clientById.get(t.clientId)?.name || T.unknownClient,
        amount: total, // Full total since no payments made
        type: 'lost-revenue',
        status: t.status
      });
    }
  }

  return {
    futureRevenueItems: futureRevenueItems.sort((a, b) => b.amount - a.amount),
    lostRevenueItems: lostRevenueItems.sort((a, b) => b.amount - a.amount)
  };
}

/**
 * Calculate fixed cost details for the dialog
 */
export function calculateFixedCostDetails(appData: AppData, dateRange: { from?: Date; to?: Date }) {
  const { items, total } = calculateFixedCostsBreakdown(appData?.fixedCosts || [], dateRange);

  return {
    fixedCostItems: items.map((item) => ({
      id: item.id,
      name: item.name,
      amount: item.amount,
      frequency: item.frequency,
      type: 'fixed-cost' as const,
      startDate: item.startDate,
      endDate: item.endDate,
    })),
    totalFixedCosts: total,
  };
}

/**
 * NEW: Calculate monthly financial breakdown for charts
 */
export function calculateMonthlyFinancials(appData: AppData, dateRange: { from?: Date; to?: Date }): { monthYear: string; revenue: number; costs: number; profit: number }[] {
  // If no range provided, compute across ALL available dates
  const useAllTime = !dateRange.from || !dateRange.to;

  const toDate = (d?: string | Date) => (d ? new Date(d) : undefined);
  // Normalize date range like Financial Summary (start-of-day/end-of-day)
  const normFrom = dateRange.from ? new Date(dateRange.from) : undefined;
  const normTo = dateRange.to ? new Date(dateRange.to) : undefined;
  if (normFrom) normFrom.setHours(0, 0, 0, 0);
  if (normTo) normTo.setHours(23, 59, 59, 999);

  const tasksAll = (appData.tasks || []).filter(t => !t?.deletedAt && t?.status !== 'archived');
  const quoteById = new Map<string, Quote>((appData.quotes || []).map(q => [q.id, q]));
  const collabQuoteById = new Map<string, CollaboratorQuote>((appData.collaboratorQuotes || []).map(cq => [cq.id, cq]));

  const monthlyMap = new Map<string, { revenue: number; costs: number }>();

  // Helper to ensure month key exists
  const ensureMonth = (key: string) => {
    if (!monthlyMap.has(key)) {
      monthlyMap.set(key, { revenue: 0, costs: 0 });
    }
  };

  // Helper to compute quote total (rowFormula-aware), mirroring summary
  const calcRowVal = (item: any, column: QuoteColumn, allCols: QuoteColumn[]): number => {
    try {
      if ((column as any).rowFormula) {
        const rowVals: Record<string, number> = {};
        allCols.forEach(c => {
          if (c.type === 'number' && c.id !== column.id) {
            const val = c.id === 'unitPrice' ? Number(item.unitPrice) || 0 : Number(item.customFields?.[c.id]) || 0;
            rowVals[c.id] = val;
          }
        });
        let expr = (column as any).rowFormula as string;
        Object.entries(rowVals).forEach(([cid, val]) => { expr = expr.replaceAll(cid, String(val)); });
        // eslint-disable-next-line no-eval
        const r = safeEval(expr);
        return !isNaN(r) ? Number(r) : 0;
      }
      if (column.id === 'unitPrice') return Number(item.unitPrice) || 0;
      return Number(item.customFields?.[column.id]) || 0;
    } catch { return 0; }
  };
  // Use shared helper with grandTotalFormula support
  const computeQuoteTotal = (q?: Quote): number => computeQuoteTotalWithFormula(q);

  // 1. Process Revenue (align with Financial Summary: include PAID payments from any non-archived task)
  tasksAll.forEach(t => {
    const q = t.quoteId ? quoteById.get(t.quoteId) : undefined;
    if (!q) return;

    const payments = (q as any).payments as any[] | undefined;
    if (Array.isArray(payments) && payments.length > 0) {
      payments.forEach(p => {
        if (p && p.status === 'paid') {
          // Fallback chain: payment date -> quote paid date -> task deadline -> task end date -> task start date
          const rawPaymentDate = p.date;
          const quotePaidDate = (q as any).paidDate;
          const selectedDate = rawPaymentDate || quotePaidDate || t.deadline || t.endDate || t.startDate;
          const paymentDate = toDate(selectedDate);

          // DEBUG: Log which date is being used
          console.log(`📅 [Monthly] Task "${t.name}" payment:`, {
            rawPaymentDate,
            quotePaidDate,
            taskDeadline: t.deadline,
            selectedDate,
            parsedDate: paymentDate?.toISOString(),
            paymentAmount: p.amount,
            paymentPercent: p.percent,
          });

          if (paymentDate && (useAllTime || (normFrom && normTo && paymentDate >= normFrom && paymentDate <= normTo))) {
            const monthKey = `${paymentDate.getFullYear()}-${String(paymentDate.getMonth() + 1).padStart(2, '0')}`;
            ensureMonth(monthKey);
            const total = computeQuoteTotal(q);
            const amount = p.amountType === 'percent'
              ? (total * Math.max(0, Math.min(100, p.percent ?? 0)) / 100)
              : (p.amount || 0);
            monthlyMap.get(monthKey)!.revenue += amount;
            console.log(`   → Added to month ${monthKey}: ${amount}`);
          }
        }
      });
    } else if (typeof (q as any).amountPaid === 'number') {
      // Handle quotes with direct amountPaid (fallback even if no paidDate)
      const paymentDate = toDate((q as any).paidDate || t.deadline || t.endDate || t.startDate);
      if (paymentDate && (useAllTime || (normFrom && normTo && paymentDate >= normFrom && paymentDate <= normTo))) {
        const monthKey = `${paymentDate.getFullYear()}-${String(paymentDate.getMonth() + 1).padStart(2, '0')}`;
        ensureMonth(monthKey);
        monthlyMap.get(monthKey)!.revenue += (q as any).amountPaid;
      }
    }
  });

  // 2. Process Costs (Collaborator, Fixed) — General expenses removed per new spec
  // 2a. Collaborator Costs (align with Financial Summary: only PAID collaborator payments; include all non-archived tasks)
  tasksAll.forEach(t => {
    const links = t.collaboratorQuotes || [];
    links.forEach(link => {
      const cq = collabQuoteById.get(link.quoteId);
      if (!cq) return;

      const mainQuotePaidDate = t.quoteId ? getMainQuotePaidDate(quoteById.get(t.quoteId)) : undefined;
      const paymentDate = toDate(mainQuotePaidDate || t.deadline || t.endDate || t.startDate);
      if (!paymentDate) return;
      if (useAllTime || (normFrom && normTo && paymentDate >= normFrom && paymentDate <= normTo)) {
        const monthKey = `${paymentDate.getFullYear()}-${String(paymentDate.getMonth() + 1).padStart(2, '0')}`;
        ensureMonth(monthKey);
        const amount = typeof (cq as any).amountPaid === 'number' ? (cq as any).amountPaid : ((cq as any).total ?? 0);
        monthlyMap.get(monthKey)!.costs += amount;
      }
    });
  });

  // 2b. (removed) General Expenses

  // 2c. Fixed Costs (unified calendar-exact calculator)
  const monthlyFixedMap = calculateMonthlyFixedCostsMap(appData.fixedCosts || [], dateRange);
  monthlyFixedMap.forEach((amount, monthKey) => {
    if (amount > 0) {
      ensureMonth(monthKey);
      monthlyMap.get(monthKey)!.costs += amount;
    }
  });


  // 3. Finalize and Sort
  const result = Array.from(monthlyMap.entries()).map(([monthYear, data]) => ({
    monthYear,
    ...data,
    profit: data.revenue - data.costs,
  }));

  result.sort((a, b) => a.monthYear.localeCompare(b.monthYear));

  return result;
}