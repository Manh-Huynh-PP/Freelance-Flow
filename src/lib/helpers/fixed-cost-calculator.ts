import type { FixedCost } from '@/lib/types';

export interface CalendarDate {
  year: number;
  month: number; // 1-12
  day: number;   // 1-31
}

export type FixedCostLifecycleStatus = 'active' | 'scheduled' | 'ended' | 'disabled';

export interface FixedCostDateRange {
  from?: Date;
  to?: Date;
}

export interface FixedCostBreakdownItem {
  id: string;
  name: string;
  amount: number;
  baseAmount: number;
  frequency: FixedCost['frequency'];
  type: 'fixed-cost';
  startDate: string;
  endDate?: string;
  status: FixedCostLifecycleStatus;
}

export interface FixedCostBreakdownResult {
  total: number;
  items: FixedCostBreakdownItem[];
  amountById: Record<string, number>;
}

export interface FixedCostRunRate {
  daily: number;
  monthly: number;
  yearly: number;
  activeCount: number;
}

export interface FixedCostPreview {
  mode: 'one-off' | 'amortized' | 'recurring';
  monthlyEquivalent: number;
  dailyEquivalent: number;
  totalDays?: number;
}

const MS_PER_DAY = 86400000;
const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const UTC_MIDNIGHT_ISO_REGEX = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.000)?Z$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarParts(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

/**
 * Returns the number of calendar days in a given month (month is 1-12).
 */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Parses a date string or Date object into a timezone-safe local CalendarDate.
 * Handles `YYYY-MM-DD` and legacy `YYYY-MM-DDT00:00:00.000Z` without shifting across timezones.
 */
export function parseCalendarDate(input?: string | Date | null): CalendarDate | null {
  if (!input) return null;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;

    const dateOnlyMatch = DATE_ONLY_REGEX.exec(trimmed);
    if (dateOnlyMatch) {
      const year = Number(dateOnlyMatch[1]);
      const month = Number(dateOnlyMatch[2]);
      const day = Number(dateOnlyMatch[3]);
      return isValidCalendarParts(year, month, day) ? { year, month, day } : null;
    }

    const utcMidnightMatch = UTC_MIDNIGHT_ISO_REGEX.exec(trimmed);
    if (utcMidnightMatch) {
      const year = Number(utcMidnightMatch[1]);
      const month = Number(utcMidnightMatch[2]);
      const day = Number(utcMidnightMatch[3]);
      return isValidCalendarParts(year, month, day) ? { year, month, day } : null;
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return {
      year: parsed.getFullYear(),
      month: parsed.getMonth() + 1,
      day: parsed.getDate(),
    };
  }

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return {
      year: input.getFullYear(),
      month: input.getMonth() + 1,
      day: input.getDate(),
    };
  }

  return null;
}

/**
 * Converts a CalendarDate to an integer day index (UTC epoch days).
 */
export function toDayIndex(d: CalendarDate): number {
  return Math.floor(Date.UTC(d.year, d.month - 1, d.day) / MS_PER_DAY);
}

/**
 * Converts a day index back into a CalendarDate.
 */
function fromDayIndex(idx: number): CalendarDate {
  const dt = new Date(idx * MS_PER_DAY);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

/**
 * Formats a CalendarDate as `YYYY-MM-DD`.
 */
export function formatCalendarDate(d: CalendarDate): string {
  return `${d.year}-${pad2(d.month)}-${pad2(d.day)}`;
}

/**
 * Returns today's CalendarDate in local time.
 */
export function getTodayCalendarDate(now: Date = new Date()): CalendarDate {
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  };
}

/**
 * Computes the lifecycle status of a fixed cost relative to `now`.
 */
export function getFixedCostStatus(
  cost: FixedCost,
  now: Date = new Date()
): FixedCostLifecycleStatus {
  if (!cost.isActive) return 'disabled';
  const start = parseCalendarDate(cost.startDate);
  if (!start) return 'disabled';

  const startIdx = toDayIndex(start);
  const todayIdx = toDayIndex(getTodayCalendarDate(now));
  if (todayIdx < startIdx) return 'scheduled';

  if (cost.endDate) {
    const rawEnd = parseCalendarDate(cost.endDate);
    if (rawEnd) {
      const endIdx = Math.max(startIdx, toDayIndex(rawEnd));
      if (todayIdx > endIdx) return 'ended';
    }
  }

  return 'active';
}

function addToMonthMap(map: Map<string, number>, key: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) return;
  map.set(key, (map.get(key) || 0) + value);
}

/**
 * Distributes a single FixedCost across calendar months (`YYYY-MM`) within `dateRange`.
 * Acts as the single mathematical foundation so period totals and monthly charts never diverge.
 */
export function distributeCostByMonth(
  cost: FixedCost,
  dateRange: FixedCostDateRange = {},
  now: Date = new Date()
): Map<string, number> {
  const result = new Map<string, number>();

  if (!cost?.isActive) return result;
  if (typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || cost.amount <= 0) {
    return result;
  }

  const costStart = parseCalendarDate(cost.startDate);
  if (!costStart) return result;
  const costStartIdx = toDayIndex(costStart);

  const rawEnd = cost.endDate ? parseCalendarDate(cost.endDate) : null;
  const costEnd: CalendarDate | null = rawEnd
    ? (toDayIndex(rawEnd) < costStartIdx ? costStart : rawEnd)
    : null;
  const costEndIdx = costEnd ? toDayIndex(costEnd) : null;

  const hasRange = Boolean(dateRange?.from && dateRange?.to);
  const rangeFrom = hasRange ? parseCalendarDate(dateRange.from) : null;
  const rangeTo = hasRange ? parseCalendarDate(dateRange.to) : null;

  if (hasRange) {
    if (!rangeFrom || !rangeTo) return result;
    if (toDayIndex(rangeTo) < toDayIndex(rangeFrom)) return result;
  }

  const rangeFromIdx = rangeFrom ? toDayIndex(rangeFrom) : -Infinity;
  const rangeToIdx = rangeTo ? toDayIndex(rangeTo) : Infinity;

  if (cost.frequency === 'once') {
    if (!costEnd || costEndIdx === null) {
      if (!hasRange || (costStartIdx >= rangeFromIdx && costStartIdx <= rangeToIdx)) {
        const key = `${costStart.year}-${pad2(costStart.month)}`;
        addToMonthMap(result, key, cost.amount);
      }
      return result;
    }

    const totalDays = costEndIdx - costStartIdx + 1;
    const dailyRate = cost.amount / totalDays;

    const effStartIdx = hasRange ? Math.max(costStartIdx, rangeFromIdx) : costStartIdx;
    const effEndIdx = hasRange ? Math.min(costEndIdx, rangeToIdx) : costEndIdx;
    if (effStartIdx > effEndIdx) return result;

    const effStart = fromDayIndex(effStartIdx);
    const effEnd = fromDayIndex(effEndIdx);

    let y = effStart.year;
    let m = effStart.month;
    while (y < effEnd.year || (y === effEnd.year && m <= effEnd.month)) {
      const dim = daysInMonth(y, m);
      const mStartIdx = toDayIndex({ year: y, month: m, day: 1 });
      const mEndIdx = toDayIndex({ year: y, month: m, day: dim });
      const overlap = Math.min(effEndIdx, mEndIdx) - Math.max(effStartIdx, mStartIdx) + 1;
      if (overlap > 0) {
        addToMonthMap(result, `${y}-${pad2(m)}`, dailyRate * overlap);
      }
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }

    return result;
  }

  // Recurring frequencies: weekly, monthly, yearly
  const today = getTodayCalendarDate(now);
  const limitEnd = costEnd ?? (hasRange && rangeTo ? rangeTo : today);
  const limitEndIdx = toDayIndex(limitEnd);

  const effStartIdx = hasRange ? Math.max(costStartIdx, rangeFromIdx) : costStartIdx;
  const effEndIdx = hasRange ? Math.min(limitEndIdx, rangeToIdx) : limitEndIdx;
  if (effStartIdx > effEndIdx) return result;

  const effStart = fromDayIndex(effStartIdx);
  const effEnd = fromDayIndex(effEndIdx);

  let y = effStart.year;
  let m = effStart.month;
  while (y < effEnd.year || (y === effEnd.year && m <= effEnd.month)) {
    const dim = daysInMonth(y, m);
    const mStartIdx = toDayIndex({ year: y, month: m, day: 1 });
    const mEndIdx = toDayIndex({ year: y, month: m, day: dim });
    const overlap = Math.min(effEndIdx, mEndIdx) - Math.max(effStartIdx, mStartIdx) + 1;

    if (overlap > 0) {
      let monthAmount = 0;
      switch (cost.frequency) {
        case 'weekly':
          monthAmount = (cost.amount / 7) * overlap;
          break;
        case 'monthly':
          monthAmount = cost.amount * (overlap / dim);
          break;
        case 'yearly':
          monthAmount = (cost.amount / 12) * (overlap / dim);
          break;
      }
      addToMonthMap(result, `${y}-${pad2(m)}`, monthAmount);
    }

    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }

  return result;
}

/**
 * Calculates the total cost of a single FixedCost within `dateRange`.
 */
export function calculateSingleFixedCostForRange(
  cost: FixedCost,
  dateRange: FixedCostDateRange = {},
  now: Date = new Date()
): number {
  const map = distributeCostByMonth(cost, dateRange, now);
  let sum = 0;
  map.forEach((val) => {
    sum += val;
  });
  return sum;
}

/**
 * Calculates the total and per-item breakdown for all fixed costs in `dateRange`.
 */
export function calculateFixedCostsBreakdown(
  costs: FixedCost[] = [],
  dateRange: FixedCostDateRange = {},
  now: Date = new Date()
): FixedCostBreakdownResult {
  const items: FixedCostBreakdownItem[] = [];
  const amountById: Record<string, number> = {};
  let total = 0;

  for (const cost of costs) {
    const amount = calculateSingleFixedCostForRange(cost, dateRange, now);
    amountById[cost.id] = amount;

    if (amount > 0) {
      total += amount;
      items.push({
        id: cost.id,
        name: cost.name,
        amount,
        baseAmount: cost.amount,
        frequency: cost.frequency,
        type: 'fixed-cost',
        startDate: cost.startDate,
        endDate: cost.endDate,
        status: getFixedCostStatus(cost, now),
      });
    }
  }

  items.sort((a, b) => b.amount - a.amount);

  return { total, items, amountById };
}

/**
 * Aggregates all fixed costs into a `YYYY-MM -> amount` map within `dateRange`.
 */
export function calculateMonthlyFixedCostsMap(
  costs: FixedCost[] = [],
  dateRange: FixedCostDateRange = {},
  now: Date = new Date()
): Map<string, number> {
  const merged = new Map<string, number>();
  for (const cost of costs) {
    const perCostMap = distributeCostByMonth(cost, dateRange, now);
    perCostMap.forEach((val, key) => {
      addToMonthMap(merged, key, val);
    });
  }
  return merged;
}

/**
 * Calculates current ongoing run-rate across only `active` fixed costs (excluding ended, scheduled, or disabled).
 */
export function calculateCurrentRunRate(
  costs: FixedCost[] = [],
  now: Date = new Date()
): FixedCostRunRate {
  const today = getTodayCalendarDate(now);
  const currentMonthDays = daysInMonth(today.year, today.month);

  let daily = 0;
  let monthly = 0;
  let yearly = 0;
  let activeCount = 0;

  for (const cost of costs) {
    if (getFixedCostStatus(cost, now) !== 'active') continue;
    if (typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || cost.amount <= 0) {
      continue;
    }

    activeCount += 1;

    switch (cost.frequency) {
      case 'monthly':
        monthly += cost.amount;
        yearly += cost.amount * 12;
        daily += cost.amount / currentMonthDays;
        break;
      case 'yearly':
        yearly += cost.amount;
        monthly += cost.amount / 12;
        daily += cost.amount / 12 / currentMonthDays;
        break;
      case 'weekly': {
        const d = cost.amount / 7;
        daily += d;
        monthly += d * currentMonthDays;
        yearly += cost.amount * (365 / 7);
        break;
      }
      case 'once': {
        if (cost.endDate) {
          const start = parseCalendarDate(cost.startDate);
          const rawEnd = parseCalendarDate(cost.endDate);
          if (start && rawEnd) {
            const startIdx = toDayIndex(start);
            const endIdx = Math.max(startIdx, toDayIndex(rawEnd));
            const totalDays = endIdx - startIdx + 1;
            const d = cost.amount / totalDays;
            daily += d;
            monthly += d * currentMonthDays;
            yearly += d * 365;
          }
        }
        break;
      }
    }
  }

  return { daily, monthly, yearly, activeCount };
}

/**
 * Estimates monthly/daily equivalents for the Fixed Cost creation/edit form live preview.
 */
export function estimateFixedCostPreview(draft: {
  amount: number;
  frequency: FixedCost['frequency'];
  startDate: string;
  endDate?: string;
}, now: Date = new Date()): FixedCostPreview {
  const amount = typeof draft.amount === 'number' && Number.isFinite(draft.amount) && draft.amount > 0
    ? draft.amount
    : 0;
  const today = getTodayCalendarDate(now);
  const currentMonthDays = daysInMonth(today.year, today.month);

  if (draft.frequency === 'once') {
    const start = parseCalendarDate(draft.startDate);
    const rawEnd = draft.endDate ? parseCalendarDate(draft.endDate) : null;
    if (start && rawEnd) {
      const startIdx = toDayIndex(start);
      const endIdx = Math.max(startIdx, toDayIndex(rawEnd));
      const totalDays = endIdx - startIdx + 1;
      const dailyEquivalent = amount / totalDays;
      return {
        mode: 'amortized',
        dailyEquivalent,
        monthlyEquivalent: dailyEquivalent * currentMonthDays,
        totalDays,
      };
    }
    return {
      mode: 'one-off',
      dailyEquivalent: amount,
      monthlyEquivalent: amount,
    };
  }

  switch (draft.frequency) {
    case 'weekly': {
      const dailyEquivalent = amount / 7;
      return {
        mode: 'recurring',
        dailyEquivalent,
        monthlyEquivalent: dailyEquivalent * currentMonthDays,
      };
    }
    case 'monthly':
      return {
        mode: 'recurring',
        dailyEquivalent: amount / currentMonthDays,
        monthlyEquivalent: amount,
      };
    case 'yearly':
      return {
        mode: 'recurring',
        dailyEquivalent: amount / 12 / currentMonthDays,
        monthlyEquivalent: amount / 12,
      };
  }
}
