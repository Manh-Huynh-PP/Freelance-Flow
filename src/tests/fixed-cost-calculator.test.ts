import { describe, it, expect } from 'vitest';
import type { AppData, FixedCost } from '@/lib/types';
import {
  calculateFixedCostsBreakdown,
  calculateMonthlyFixedCostsMap,
  calculateCurrentRunRate,
  estimateFixedCostPreview,
  getFixedCostStatus,
  parseCalendarDate,
  formatCalendarDate,
} from '@/lib/helpers/fixed-cost-calculator';
import {
  calculateFinancialSummary,
  calculateFixedCostDetails,
  calculateMonthlyFinancials,
} from '@/ai/analytics/business-intelligence-helpers';

function makeCost(overrides: Partial<FixedCost>): FixedCost {
  return {
    id: overrides.id || 'fc-1',
    name: overrides.name || 'Test Cost',
    amount: overrides.amount ?? 3000000,
    frequency: overrides.frequency || 'monthly',
    startDate: overrides.startDate || '2026-01-01',
    endDate: overrides.endDate,
    isActive: overrides.isActive ?? true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeAppData(fixedCosts: FixedCost[]): AppData {
  return {
    tasks: [],
    clients: [],
    collaborators: [],
    categories: [],
    quotes: [],
    collaboratorQuotes: [],
    fixedCosts,
    expenses: [],
    projects: [],
    quoteTemplates: [],
    notes: [],
    events: [],
    workSessions: [],
    appSettings: {
      language: 'vi',
      currency: 'VND',
      statusColors: {},
      statusSettings: [],
    },
  } as unknown as AppData;
}

describe('fixed-cost-calculator', () => {
  it('calculates exact calendar monthly amounts (Feb 28d, Jan 31d, and half-month)', () => {
    const rent = makeCost({
      id: 'rent',
      name: 'Office Rent',
      amount: 3000000,
      frequency: 'monthly',
      startDate: '2026-01-01',
    });

    const feb = calculateFixedCostsBreakdown([rent], {
      from: new Date(2026, 1, 1, 0, 0, 0, 0),
      to: new Date(2026, 1, 28, 23, 59, 59, 999),
    });
    expect(feb.total).toBeCloseTo(3000000, 6);

    const jan = calculateFixedCostsBreakdown([rent], {
      from: new Date(2026, 0, 1, 0, 0, 0, 0),
      to: new Date(2026, 0, 31, 23, 59, 59, 999),
    });
    expect(jan.total).toBeCloseTo(3000000, 6);

    const halfNov = calculateFixedCostsBreakdown([rent], {
      from: new Date(2026, 10, 1, 0, 0, 0, 0),
      to: new Date(2026, 10, 15, 23, 59, 59, 999),
    });
    expect(halfNov.total).toBeCloseTo(1500000, 6);
  });

  it('calculates exact yearly amounts and preserves monthly-to-yearly additivity invariant', () => {
    const license = makeCost({
      id: 'license',
      name: 'Annual License',
      amount: 12000000,
      frequency: 'yearly',
      startDate: '2026-01-01',
    });

    const monthRange = {
      from: new Date(2026, 4, 1, 0, 0, 0, 0),
      to: new Date(2026, 4, 31, 23, 59, 59, 999),
    };
    const yearRange = {
      from: new Date(2026, 0, 1, 0, 0, 0, 0),
      to: new Date(2026, 11, 31, 23, 59, 59, 999),
    };

    expect(calculateFixedCostsBreakdown([license], monthRange).total).toBeCloseTo(1000000, 6);

    const yearBreakdown = calculateFixedCostsBreakdown([license], yearRange);
    expect(yearBreakdown.total).toBeCloseTo(12000000, 6);

    const monthlyMap = calculateMonthlyFixedCostsMap([license], yearRange);
    let monthlySum = 0;
    monthlyMap.forEach((v) => {
      monthlySum += v;
    });
    expect(monthlySum).toBeCloseTo(yearBreakdown.total, 6);
  });

  it('calculates exact 7-day weekly cost even when week end has 23:59:59.999', () => {
    const assistant = makeCost({
      id: 'weekly',
      amount: 700000,
      frequency: 'weekly',
      startDate: '2026-11-01',
    });

    const weekStart = new Date(2026, 10, 23, 0, 0, 0, 0); // Mon
    const weekEnd = new Date(2026, 10, 29, 23, 59, 59, 999); // Sun
    const res = calculateFixedCostsBreakdown([assistant], { from: weekStart, to: weekEnd });
    expect(res.total).toBeCloseTo(700000, 6);
  });

  it('handles one-off costs on last day of month and legacy UTC midnight ISO dates safely', () => {
    const legacyIso = makeCost({
      id: 'legacy-once',
      amount: 500000,
      frequency: 'once',
      startDate: '2026-11-30T00:00:00.000Z',
    });

    const parsed = parseCalendarDate(legacyIso.startDate);
    expect(parsed).toEqual({ year: 2026, month: 11, day: 30 });
    expect(formatCalendarDate(parsed!)).toBe('2026-11-30');

    // Month range without 23:59:59 still includes 2026-11-30 because comparisons are date-only
    const novBreakdown = calculateFixedCostsBreakdown([legacyIso], {
      from: new Date(2026, 10, 1),
      to: new Date(2026, 10, 30),
    });
    expect(novBreakdown.total).toBe(500000);
  });

  it('counts amortized one-time costs in All Time until endDate and matches monthly sum', () => {
    const laptop = makeCost({
      id: 'laptop',
      name: 'MacBook Pro',
      amount: 30000000,
      frequency: 'once',
      startDate: '2026-01-01',
      endDate: '2028-12-31',
    });

    const now = new Date(2026, 10, 27);
    const allTimeBreakdown = calculateFixedCostsBreakdown([laptop], {}, now);
    expect(allTimeBreakdown.total).toBeCloseTo(30000000, 4);

    const monthlyMap = calculateMonthlyFixedCostsMap([laptop], {}, now);
    let monthlySum = 0;
    monthlyMap.forEach((v) => {
      monthlySum += v;
    });
    expect(monthlySum).toBeCloseTo(30000000, 4);
    expect(monthlyMap.size).toBe(36);

    // Slice for Jan 2026 (31 days out of 1096 days in 2026-2028 including leap year 2028)
    const jan2026 = calculateFixedCostsBreakdown(
      [laptop],
      { from: new Date(2026, 0, 1), to: new Date(2026, 0, 31) },
      now
    );
    expect(jan2026.total).toBeCloseTo((30000000 / 1096) * 31, 4);
  });

  it('enforces lifecycle statuses, excludes ended/future/disabled from run-rate, and clamps reversed dates', () => {
    const now = new Date(2026, 10, 27); // 2026-11-27
    const activeCost = makeCost({ id: 'a', amount: 1000000, frequency: 'monthly', startDate: '2026-01-01' });
    const endedCost = makeCost({ id: 'e', amount: 2000000, frequency: 'monthly', startDate: '2025-01-01', endDate: '2025-12-31' });
    const futureCost = makeCost({ id: 'f', amount: 5000000, frequency: 'monthly', startDate: '2027-01-01' });
    const disabledCost = makeCost({ id: 'd', amount: 4000000, frequency: 'monthly', startDate: '2026-01-01', isActive: false });
    const reversedOnce = makeCost({ id: 'r', amount: 100000, frequency: 'once', startDate: '2026-11-10', endDate: '2026-11-05' });

    expect(getFixedCostStatus(activeCost, now)).toBe('active');
    expect(getFixedCostStatus(endedCost, now)).toBe('ended');
    expect(getFixedCostStatus(futureCost, now)).toBe('scheduled');
    expect(getFixedCostStatus(disabledCost, now)).toBe('disabled');

    // Run rate only counts activeCost (1,000,000 / month)
    const runRate = calculateCurrentRunRate([activeCost, endedCost, futureCost, disabledCost], now);
    expect(runRate.activeCount).toBe(1);
    expect(runRate.monthly).toBeCloseTo(1000000, 6);
    expect(runRate.yearly).toBeCloseTo(12000000, 6);

    // Future cost in All Time returns 0 (never negative)
    expect(calculateFixedCostsBreakdown([futureCost], {}, now).total).toBe(0);
    // Disabled cost returns 0
    expect(calculateFixedCostsBreakdown([disabledCost], {}, now).total).toBe(0);
    // Ended cost is still preserved in historical 2025 report
    expect(
      calculateFixedCostsBreakdown([endedCost], {
        from: new Date(2025, 0, 1),
        to: new Date(2025, 11, 31),
      }, now).total
    ).toBeCloseTo(24000000, 4);

    // Reversed dates clamp safely to 1 day (no NaN / Infinity)
    const reversedResult = calculateFixedCostsBreakdown([reversedOnce], {}, now);
    expect(Number.isFinite(reversedResult.total)).toBe(true);
    expect(reversedResult.total).toBeCloseTo(100000, 6);

    const preview = estimateFixedCostPreview({
      amount: 30000000,
      frequency: 'once',
      startDate: '2026-01-01',
      endDate: '2028-12-31',
    }, now);
    expect(preview.mode).toBe('amortized');
    expect(preview.totalDays).toBe(1096);
  });

  it('guarantees zero discrepancy across summary, details, and monthly financials for all period modes', () => {
    const appData = makeAppData([
      makeCost({ id: 'c1', name: 'Rent', amount: 3000000, frequency: 'monthly', startDate: '2026-01-01' }),
      makeCost({ id: 'c2', name: 'Domain', amount: 1200000, frequency: 'yearly', startDate: '2026-01-01' }),
      makeCost({ id: 'c3', name: 'Assistant', amount: 700000, frequency: 'weekly', startDate: '2026-10-01' }),
      makeCost({ id: 'c4', name: 'Camera', amount: 12000000, frequency: 'once', startDate: '2026-01-01', endDate: '2026-12-31' }),
      makeCost({ id: 'c5', name: 'Disabled', amount: 999999, frequency: 'monthly', startDate: '2026-01-01', isActive: false }),
    ]);

    const ranges: Array<{ from?: Date; to?: Date }> = [
      {},
      { from: new Date(2026, 10, 23, 0, 0, 0, 0), to: new Date(2026, 10, 29, 23, 59, 59, 999) },
      { from: new Date(2026, 10, 1, 0, 0, 0, 0), to: new Date(2026, 10, 30, 23, 59, 59, 999) },
      { from: new Date(2026, 0, 1, 0, 0, 0, 0), to: new Date(2026, 11, 31, 23, 59, 59, 999) },
    ];

    for (const range of ranges) {
      const summary = calculateFinancialSummary(appData, range);
      const details = calculateFixedCostDetails(appData, range);
      const monthly = calculateMonthlyFinancials(appData, range);
      const monthlyTotalCosts = monthly.reduce((acc, row) => acc + row.costs, 0);

      expect(summary.costs).toBeCloseTo(details.totalFixedCosts, 6);
      expect(monthlyTotalCosts).toBeCloseTo(summary.costs, 6);
    }
  });
});
