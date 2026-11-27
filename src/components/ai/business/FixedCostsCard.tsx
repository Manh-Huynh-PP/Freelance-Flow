"use client";

import React, { useState, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Settings,
  Plus,
  Trash2,
  Edit2,
  CalendarOff,
  DollarSign,
  HelpCircle,
  Clock,
  Loader2,
  ArrowLeft,
  Search,
  Copy,
  Info,
} from 'lucide-react';
import { useDashboard } from '@/contexts/dashboard-context';
import { i18n } from '@/lib/i18n';
import { useToast } from '@/hooks/use-toast';
import type { FixedCost } from '@/lib/types';
import {
  calculateFixedCostsBreakdown,
  calculateCurrentRunRate,
  estimateFixedCostPreview,
  getFixedCostStatus,
  parseCalendarDate,
  formatCalendarDate,
  getTodayCalendarDate,
  daysInMonth,
  type FixedCostLifecycleStatus,
} from '@/lib/helpers/fixed-cost-calculator';

interface FixedCostsCardProps {
  dateRange: { from?: Date; to?: Date };
  currency?: string;
  locale?: string;
  embedded?: boolean;
  hideSummary?: boolean;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

type FilterStatus = 'all' | 'active' | 'ended' | 'disabled';

function addMonthsToDateString(startStr: string, months: number): string {
  const start = parseCalendarDate(startStr) || getTodayCalendarDate();
  const totalMonths = start.year * 12 + (start.month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const targetDay = Math.min(start.day, maxDay);

  // Subtract 1 day so e.g. Jan 1 + 12 months ends on Dec 31
  const utc = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay - 1));
  return formatCalendarDate({
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
  });
}

function formatDisplayDate(rawDate: string | undefined, language: 'en' | 'vi'): string {
  const cal = parseCalendarDate(rawDate);
  if (!cal) return '-';
  if (language === 'vi') {
    return `${String(cal.day).padStart(2, '0')}/${String(cal.month).padStart(2, '0')}/${cal.year}`;
  }
  const dt = new Date(cal.year, cal.month - 1, cal.day);
  return dt.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
}

export function FixedCostsCard({
  dateRange,
  currency = 'USD',
  locale,
  embedded = false,
  hideSummary = false,
  defaultOpen = false,
  open,
  onOpenChange,
}: FixedCostsCardProps) {
  const { appData, setAppData } = useDashboard();
  const language = (appData?.appSettings?.language || 'en') as 'en' | 'vi';
  const T = i18n[language] as any;
  const { toast } = useToast();

  const [internalIsDialogOpen, setInternalIsDialogOpen] = useState(!!defaultOpen);
  const isDialogOpen = open !== undefined ? open : internalIsDialogOpen;
  const setIsDialogOpen = onOpenChange || setInternalIsDialogOpen;

  const [viewMode, setViewMode] = useState<'list' | 'form'>('list');
  const [isSaving, setIsSaving] = useState(false);
  const [editingCost, setEditingCost] = useState<FixedCost | null>(null);
  const [deletingCost, setDeletingCost] = useState<FixedCost | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<FilterStatus>('all');
  const [formError, setFormError] = useState<string | null>(null);

  const todayStr = formatCalendarDate(getTodayCalendarDate());
  const [isAmortized, setIsAmortized] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    amount: '',
    frequency: 'monthly' as FixedCost['frequency'],
    startDate: todayStr,
    endDate: '',
    isActive: true,
  });

  const fixedCosts: FixedCost[] = appData?.fixedCosts || [];

  const breakdown = useMemo(
    () => calculateFixedCostsBreakdown(fixedCosts, dateRange),
    [fixedCosts, dateRange]
  );

  const runRate = useMemo(
    () => calculateCurrentRunRate(fixedCosts),
    [fixedCosts]
  );

  const totalFixedCosts = breakdown.total;

  const resolvedLocale = locale || (currency === 'VND' ? 'vi-VN' : 'en-US');
  const formatCurrency = (value: number) =>
    new Intl.NumberFormat(resolvedLocale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(value);

  const frequencyLabels: Record<FixedCost['frequency'], string> = {
    once: T.frequencyOnce || 'One time',
    weekly: T.frequencyWeekly || 'Weekly',
    monthly: T.frequencyMonthly || 'Monthly',
    yearly: T.frequencyYearly || 'Yearly',
  };

  const periodLabel = useMemo(() => {
    if (dateRange?.from && dateRange?.to) {
      return `${formatDisplayDate(formatCalendarDate(parseCalendarDate(dateRange.from)!), language)} – ${formatDisplayDate(formatCalendarDate(parseCalendarDate(dateRange.to)!), language)}`;
    }
    return T.allTimeLabel || 'All time';
  }, [dateRange, language, T]);

  const enrichedCosts = useMemo(() => {
    return fixedCosts.map((cost) => ({
      cost,
      status: getFixedCostStatus(cost),
      periodAmount: breakdown.amountById[cost.id] || 0,
    }));
  }, [fixedCosts, breakdown.amountById]);

  const statusCounts = useMemo(() => {
    const counts = { all: enrichedCosts.length, active: 0, ended: 0, disabled: 0 };
    for (const item of enrichedCosts) {
      if (item.status === 'active' || item.status === 'scheduled') counts.active += 1;
      else if (item.status === 'ended') counts.ended += 1;
      else if (item.status === 'disabled') counts.disabled += 1;
    }
    return counts;
  }, [enrichedCosts]);

  const filteredCosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedCosts.filter(({ cost, status }) => {
      if (q && !cost.name.toLowerCase().includes(q)) return false;
      if (statusFilter === 'active') return status === 'active' || status === 'scheduled';
      if (statusFilter === 'ended') return status === 'ended';
      if (statusFilter === 'disabled') return status === 'disabled';
      return true;
    });
  }, [enrichedCosts, searchQuery, statusFilter]);

  const parsedDraftAmount = parseFloat(formData.amount);
  const livePreview = useMemo(() => {
    if (!Number.isFinite(parsedDraftAmount) || parsedDraftAmount <= 0) return null;
    const effectiveEndDate =
      formData.frequency === 'once'
        ? (isAmortized ? formData.endDate : undefined)
        : (formData.endDate || undefined);
    return estimateFixedCostPreview({
      amount: parsedDraftAmount,
      frequency: formData.frequency,
      startDate: formData.startDate,
      endDate: effectiveEndDate,
    });
  }, [parsedDraftAmount, formData.frequency, formData.startDate, formData.endDate, isAmortized]);

  const handleDialogOpenChange = (nextOpen: boolean) => {
    setIsDialogOpen(nextOpen);
    if (!nextOpen) {
      setViewMode('list');
      setEditingCost(null);
      setFormError(null);
    }
  };

  const resetFormToAdd = () => {
    const currentToday = formatCalendarDate(getTodayCalendarDate());
    setEditingCost(null);
    setFormError(null);
    setIsAmortized(false);
    setFormData({
      name: '',
      amount: '',
      frequency: 'monthly',
      startDate: currentToday,
      endDate: '',
      isActive: true,
    });
    setViewMode('form');
  };

  const handleEditCost = (cost: FixedCost) => {
    const startCal = parseCalendarDate(cost.startDate) || getTodayCalendarDate();
    const endCal = cost.endDate ? parseCalendarDate(cost.endDate) : null;
    setEditingCost(cost);
    setFormError(null);
    setIsAmortized(cost.frequency === 'once' && Boolean(endCal));
    setFormData({
      name: cost.name,
      amount: cost.amount.toString(),
      frequency: cost.frequency,
      startDate: formatCalendarDate(startCal),
      endDate: endCal ? formatCalendarDate(endCal) : '',
      isActive: cost.isActive ?? true,
    });
    setViewMode('form');
  };

  const handleDuplicateCost = (cost: FixedCost) => {
    const currentToday = formatCalendarDate(getTodayCalendarDate());
    setEditingCost(null);
    setFormError(null);
    setIsAmortized(cost.frequency === 'once' && Boolean(cost.endDate));
    setFormData({
      name: cost.name,
      amount: cost.amount.toString(),
      frequency: cost.frequency,
      startDate: currentToday,
      endDate: cost.endDate ? (parseCalendarDate(cost.endDate) ? formatCalendarDate(parseCalendarDate(cost.endDate)!) : '') : '',
      isActive: true,
    });
    setViewMode('form');
  };

  const handleToggleActive = (cost: FixedCost, nextActive: boolean) => {
    const nowIso = new Date().toISOString();
    const updatedCosts = fixedCosts.map((c) =>
      c.id === cost.id ? { ...c, isActive: nextActive, updatedAt: nowIso } : c
    );
    setAppData((prev: any) => ({ ...prev, fixedCosts: updatedCosts }));
    toast({
      title: T.success || 'Success',
      description: T.fixedCostUpdated || 'Fixed cost updated successfully',
    });
  };

  const handleStopToday = (cost: FixedCost) => {
    const currentToday = formatCalendarDate(getTodayCalendarDate());
    const startCal = parseCalendarDate(cost.startDate);
    const effectiveEnd =
      startCal && formatCalendarDate(startCal) > currentToday
        ? formatCalendarDate(startCal)
        : currentToday;

    const nowIso = new Date().toISOString();
    const updatedCosts = fixedCosts.map((c) =>
      c.id === cost.id ? { ...c, endDate: effectiveEnd, isActive: true, updatedAt: nowIso } : c
    );
    setAppData((prev: any) => ({ ...prev, fixedCosts: updatedCosts }));
    toast({
      title: T.success || 'Success',
      description: T.fixedCostStopped || 'Cost ended as of today. Past history is preserved.',
    });
  };

  const confirmDeleteCost = () => {
    if (!deletingCost) return;
    const updatedCosts = fixedCosts.filter((cost) => cost.id !== deletingCost.id);
    setAppData((prev: any) => ({ ...prev, fixedCosts: updatedCosts }));
    setDeletingCost(null);
    toast({
      title: T.success || 'Success',
      description: T.fixedCostDeleted || 'Fixed cost deleted successfully',
    });
  };

  const applyQuickPreset = (preset: 'software' | 'rent' | 'internet' | 'equipment') => {
    const start = formData.startDate || formatCalendarDate(getTodayCalendarDate());
    if (preset === 'software') {
      setIsAmortized(false);
      setFormData((prev) => ({
        ...prev,
        name: T.presetSoftware || 'Software / SaaS',
        frequency: 'monthly',
        endDate: '',
      }));
    } else if (preset === 'rent') {
      setIsAmortized(false);
      setFormData((prev) => ({
        ...prev,
        name: T.presetRent || 'Workspace / Rent',
        frequency: 'monthly',
        endDate: '',
      }));
    } else if (preset === 'internet') {
      setIsAmortized(false);
      setFormData((prev) => ({
        ...prev,
        name: T.presetInternet || 'Internet / Utilities',
        frequency: 'monthly',
        endDate: '',
      }));
    } else {
      setIsAmortized(true);
      setFormData((prev) => ({
        ...prev,
        name: T.presetEquipment || 'Equipment (3y)',
        frequency: 'once',
        endDate: addMonthsToDateString(start, 36),
      }));
    }
    setFormError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!formData.name.trim() || !formData.amount.trim()) {
      setFormError(T.validationRequiredFields || 'Please enter name and amount');
      return;
    }

    const amount = parseFloat(formData.amount);
    if (Number.isNaN(amount) || amount <= 0) {
      setFormError(T.validationInvalidAmount || 'Amount must be greater than 0');
      return;
    }

    const requiresEndDate = formData.frequency === 'once' && isAmortized;
    if (requiresEndDate && !formData.endDate) {
      setFormError(T.validationEndDateRequiredAmortize || 'Please choose an end date to spread this cost');
      return;
    }

    const finalEndDate =
      formData.frequency === 'once'
        ? (isAmortized ? formData.endDate : undefined)
        : (formData.endDate || undefined);

    if (finalEndDate && formData.startDate && finalEndDate < formData.startDate) {
      setFormError(T.validationEndDateBeforeStart || 'End date cannot be earlier than start date');
      return;
    }

    setIsSaving(true);
    const nowIso = new Date().toISOString();
    const costData: FixedCost = {
      id: editingCost?.id || `fixed-cost-${Date.now()}`,
      name: formData.name.trim(),
      amount,
      frequency: formData.frequency,
      startDate: formData.startDate,
      endDate: finalEndDate,
      isActive: formData.isActive,
      createdAt: editingCost?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const updatedCosts = editingCost
      ? fixedCosts.map((c) => (c.id === editingCost.id ? costData : c))
      : [...fixedCosts, costData];

    setIsSaving(false);
    setViewMode('list');
    setEditingCost(null);
    setAppData((prev: any) => ({ ...prev, fixedCosts: updatedCosts }));

    toast({
      title: T.success || 'Success',
      description: editingCost
        ? (T.fixedCostUpdated || 'Fixed cost updated successfully')
        : (T.fixedCostAdded || 'Fixed cost added successfully'),
    });
  };

  const renderStatusBadge = (status: FixedCostLifecycleStatus) => {
    switch (status) {
      case 'active':
        return (
          <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800">
            {T.fixedCostStatusActive || 'Active'}
          </Badge>
        );
      case 'scheduled':
        return (
          <Badge variant="outline" className="text-blue-700 border-blue-300 dark:text-blue-300 dark:border-blue-700">
            {T.fixedCostStatusScheduled || 'Scheduled'}
          </Badge>
        );
      case 'ended':
        return (
          <Badge variant="secondary" className="text-muted-foreground">
            {T.fixedCostStatusEnded || 'Ended'}
          </Badge>
        );
      case 'disabled':
        return (
          <Badge variant="outline" className="text-muted-foreground opacity-75">
            {T.fixedCostStatusDisabled || 'Disabled'}
          </Badge>
        );
    }
  };

  const renderPreviewText = () => {
    if (!livePreview) return null;
    const formattedAmt = formatCurrency(parsedDraftAmount);
    const formattedMonthly = formatCurrency(livePreview.monthlyEquivalent);
    const formattedDaily = formatCurrency(livePreview.dailyEquivalent);

    if (livePreview.mode === 'one-off') {
      return (T.previewOneOff || 'Counted once ({amount}) on {date}.')
        .replace('{amount}', formattedAmt)
        .replace('{date}', formatDisplayDate(formData.startDate, language));
    }
    if (livePreview.mode === 'amortized') {
      return (T.previewAmortized || 'Spread {amount} over {days} days (≈ {monthly}/month, {daily}/day).')
        .replace('{amount}', formattedAmt)
        .replace('{days}', String(livePreview.totalDays || 1))
        .replace('{monthly}', formattedMonthly)
        .replace('{daily}', formattedDaily);
    }
    return (T.previewRecurring || '{amount} {freq} (≈ {monthly}/month, {daily}/day).')
      .replace('{amount}', formattedAmt)
      .replace('{freq}', frequencyLabels[formData.frequency].toLowerCase())
      .replace('{monthly}', formattedMonthly)
      .replace('{daily}', formattedDaily);
  };

  const formContent = (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b pb-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setViewMode('list');
            setEditingCost(null);
            setFormError(null);
          }}
        >
          <ArrowLeft className="w-4 h-4 mr-1" />
          {T.backToList || 'Back to list'}
        </Button>
        <h3 className="text-sm font-semibold">
          {editingCost ? (T.editFixedCost || 'Edit Fixed Cost') : (T.addFixedCost || 'Add Fixed Cost')}
        </h3>
      </div>

      {!editingCost && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">{T.quickPresetsLabel || 'Quick templates'}</p>
          <div className="flex flex-wrap gap-1.5">
            {(['software', 'rent', 'internet', 'equipment'] as const).map((preset) => (
              <Button
                key={preset}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => applyQuickPreset(preset)}
              >
                {preset === 'software'
                  ? (T.presetSoftware || 'Software / SaaS')
                  : preset === 'rent'
                    ? (T.presetRent || 'Workspace / Rent')
                    : preset === 'internet'
                      ? (T.presetInternet || 'Internet / Utilities')
                      : (T.presetEquipment || 'Equipment (3y)')}
              </Button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-3">
          <div>
            <Label htmlFor="form-name">{T.fixedCostName || 'Name'} *</Label>
            <Input
              id="form-name"
              value={formData.name}
              onChange={(e) => {
                setFormData((prev) => ({ ...prev, name: e.target.value }));
                if (formError) setFormError(null);
              }}
              placeholder={T.enterCostNamePlaceholder || 'Enter cost name'}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="form-amount">{T.fixedCostAmount || 'Amount'} ({currency}) *</Label>
              <Input
                id="form-amount"
                type="number"
                min="0"
                step="any"
                value={formData.amount}
                onChange={(e) => {
                  setFormData((prev) => ({ ...prev, amount: e.target.value }));
                  if (formError) setFormError(null);
                }}
                placeholder="0"
                required
              />
              {Number.isFinite(parsedDraftAmount) && parsedDraftAmount > 0 && (
                <p className="text-xs text-muted-foreground mt-1">
                  = {formatCurrency(parsedDraftAmount)}
                </p>
              )}
            </div>

            <div>
              <Label htmlFor="form-frequency">{T.fixedCostFrequency || 'Frequency'}</Label>
              <Select
                value={formData.frequency}
                onValueChange={(value: FixedCost['frequency']) => {
                  setFormData((prev) => ({ ...prev, frequency: value }));
                  if (value !== 'once') setIsAmortized(false);
                  if (formError) setFormError(null);
                }}
              >
                <SelectTrigger id="form-frequency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">{frequencyLabels.monthly}</SelectItem>
                  <SelectItem value="yearly">{frequencyLabels.yearly}</SelectItem>
                  <SelectItem value="weekly">{frequencyLabels.weekly}</SelectItem>
                  <SelectItem value="once">{frequencyLabels.once}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {formData.frequency === 'once' && (
            <div className="flex items-center justify-between rounded-lg border p-3 bg-muted/30">
              <div className="space-y-0.5 pr-3">
                <Label htmlFor="amortize-toggle" className="text-sm font-medium cursor-pointer">
                  {T.amortizeToggleLabel || 'Spread cost evenly over time'}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {T.amortizeToggleHint || 'Off: count 100% on start date. On: split evenly until end date.'}
                </p>
              </div>
              <Switch
                id="amortize-toggle"
                checked={isAmortized}
                onCheckedChange={(checked) => {
                  setIsAmortized(checked);
                  if (checked && !formData.endDate) {
                    setFormData((prev) => ({
                      ...prev,
                      endDate: addMonthsToDateString(prev.startDate, 12),
                    }));
                  }
                  if (!checked) {
                    setFormData((prev) => ({ ...prev, endDate: '' }));
                  }
                  if (formError) setFormError(null);
                }}
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="form-startDate">{T.fixedCostStartDate || 'Start Date'} *</Label>
              <Input
                id="form-startDate"
                type="date"
                value={formData.startDate}
                onChange={(e) => {
                  setFormData((prev) => ({ ...prev, startDate: e.target.value }));
                  if (formError) setFormError(null);
                }}
                required
              />
            </div>

            {(formData.frequency !== 'once' || isAmortized) && (
              <div>
                <Label htmlFor="form-endDate">
                  {formData.frequency === 'once'
                    ? `${(T.fixedCostEndDate || 'End Date').replace(/\s*\(.*?\)/, '')} *`
                    : (T.fixedCostEndDate || 'End Date (Optional)')}
                </Label>
                <Input
                  id="form-endDate"
                  type="date"
                  min={formData.startDate || undefined}
                  value={formData.endDate}
                  onChange={(e) => {
                    setFormData((prev) => ({ ...prev, endDate: e.target.value }));
                    if (formError) setFormError(null);
                  }}
                  required={formData.frequency === 'once' && isAmortized}
                />
                {formData.frequency !== 'once' && (
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {T.leaveEmptyOngoing || 'Leave empty if ongoing'}
                  </p>
                )}
              </div>
            )}
          </div>

          {formData.frequency === 'once' && isAmortized && (
            <div className="flex flex-wrap gap-1.5">
              {[
                { months: 6, label: T.quickDuration6m || '+6m' },
                { months: 12, label: T.quickDuration1y || '+1y' },
                { months: 24, label: T.quickDuration2y || '+2y' },
                { months: 36, label: T.quickDuration3y || '+3y' },
              ].map((opt) => (
                <Button
                  key={opt.months}
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => {
                    setFormData((prev) => ({
                      ...prev,
                      endDate: addMonthsToDateString(prev.startDate, opt.months),
                    }));
                    if (formError) setFormError(null);
                  }}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg border p-3">
            <Label htmlFor="form-isActive" className="cursor-pointer">
              {T.fixedCostActive || 'Active'}
            </Label>
            <Switch
              id="form-isActive"
              checked={formData.isActive}
              onCheckedChange={(checked) => setFormData((prev) => ({ ...prev, isActive: checked }))}
            />
          </div>
        </div>

        {livePreview && (
          <div className="rounded-lg border border-purple-200 dark:border-purple-800 bg-purple-50/60 dark:bg-purple-950/20 p-3 flex items-start gap-2.5 text-xs">
            <Info className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium text-purple-800 dark:text-purple-200">
                {T.previewTitle || 'How this will be calculated'}
              </p>
              <p className="text-purple-700 dark:text-purple-300 mt-0.5">{renderPreviewText()}</p>
            </div>
          </div>
        )}

        {formError && (
          <p className="text-xs font-medium text-destructive">{formError}</p>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setViewMode('list');
              setEditingCost(null);
              setFormError(null);
            }}
          >
            {T.cancel || 'Cancel'}
          </Button>
          <Button type="submit" disabled={isSaving}>
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                {T.saving || 'Saving...'}
              </>
            ) : (
              editingCost ? (T.save || 'Update') : (T.add || 'Add')
            )}
          </Button>
        </div>
      </form>
    </div>
  );

  const manageContent = viewMode === 'form' ? formContent : (
    <div className="space-y-5">
      {/* Header with Add button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {T.fixedCostsTooltip || 'Fixed costs calculated for the selected period'}
        </p>
        <Button onClick={resetFormToAdd} size="sm">
          <Plus className="w-4 h-4 mr-1.5" />
          {T.addFixedCost || 'Add Fixed Cost'}
        </Button>
      </div>

      {/* Summary KPIs */}
      {fixedCosts.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="p-3 bg-purple-50 dark:bg-purple-950/20 rounded-lg border border-purple-200 dark:border-purple-800">
            <p className="text-xs text-purple-600 dark:text-purple-400">
              {T.selectedPeriodTotal || 'Selected Period'}
            </p>
            <p className="text-lg font-bold text-purple-800 dark:text-purple-200 mt-0.5">
              {formatCurrency(totalFixedCosts)}
            </p>
            <p className="text-[11px] text-purple-600/80 dark:text-purple-400/80 mt-0.5 truncate">
              {periodLabel}
            </p>
          </div>

          <div className="p-3 bg-green-50 dark:bg-green-950/20 rounded-lg border border-green-200 dark:border-green-800">
            <p className="text-xs text-green-600 dark:text-green-400">
              {T.currentMonthlyRate || 'Current / Month'}
            </p>
            <p className="text-lg font-bold text-green-800 dark:text-green-200 mt-0.5">
              {formatCurrency(runRate.monthly)}
            </p>
            <p className="text-[11px] text-green-600/80 dark:text-green-400/80 mt-0.5">
              {(T.perDayApprox || '~{amount}/day').replace('{amount}', formatCurrency(runRate.daily))}
            </p>
          </div>

          <div className="p-3 bg-blue-50 dark:bg-blue-950/20 rounded-lg border border-blue-200 dark:border-blue-800">
            <p className="text-xs text-blue-600 dark:text-blue-400">
              {T.currentYearlyRate || 'Current / Year'}
            </p>
            <p className="text-lg font-bold text-blue-800 dark:text-blue-200 mt-0.5">
              {formatCurrency(runRate.yearly)}
            </p>
            <p className="text-[11px] text-blue-600/80 dark:text-blue-400/80 mt-0.5">
              {(T.activeItemsCount || '{count} active').replace('{count}', String(runRate.activeCount))}
            </p>
          </div>
        </div>
      )}

      {/* Search & Status Filter */}
      {fixedCosts.length > 0 && (
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={T.searchFixedCostsPlaceholder || 'Search fixed costs...'}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {([
              { key: 'all', label: `${T.filterAll || 'All'} (${statusCounts.all})` },
              { key: 'active', label: `${T.fixedCostStatusActive || 'Active'} (${statusCounts.active})` },
              { key: 'ended', label: `${T.fixedCostStatusEnded || 'Ended'} (${statusCounts.ended})` },
              { key: 'disabled', label: `${T.fixedCostStatusDisabled || 'Disabled'} (${statusCounts.disabled})` },
            ] as const).map((tab) => (
              <Button
                key={tab.key}
                type="button"
                size="sm"
                variant={statusFilter === tab.key ? 'default' : 'outline'}
                className="h-7 text-xs px-2.5"
                onClick={() => setStatusFilter(tab.key)}
              >
                {tab.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {/* List */}
      {fixedCosts.length > 0 && filteredCosts.length === 0 && (
        <div className="text-center py-6 text-sm text-muted-foreground border rounded-lg">
          {T.noMatchingFixedCosts || 'No matching fixed costs'}
        </div>
      )}

      {filteredCosts.length > 0 && (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block rounded-lg border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{T.fixedCostName || 'Name'}</TableHead>
                  <TableHead>{T.fixedCostAmount || 'Amount'}</TableHead>
                  <TableHead>{T.inSelectedPeriod || 'In this period'}</TableHead>
                  <TableHead>{T.status || 'Status'}</TableHead>
                  <TableHead className="text-right">{T.actions || 'Actions'}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredCosts.map(({ cost, status, periodAmount }) => (
                  <TableRow key={cost.id}>
                    <TableCell>
                      <div className="font-medium">{cost.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {formatDisplayDate(cost.startDate, language)}
                        {cost.endDate ? ` → ${formatDisplayDate(cost.endDate, language)}` : ' → ∞'}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{formatCurrency(cost.amount)}</div>
                      <div className="text-xs text-muted-foreground">
                        {frequencyLabels[cost.frequency]}
                      </div>
                    </TableCell>
                    <TableCell>
                      <span className={periodAmount > 0 ? 'font-semibold text-purple-700 dark:text-purple-300' : 'text-muted-foreground'}>
                        {formatCurrency(periodAmount)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={cost.isActive}
                          onCheckedChange={(checked) => handleToggleActive(cost, checked)}
                          aria-label={cost.name}
                        />
                        {renderStatusBadge(status)}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex gap-1 justify-end">
                        {status === 'active' && !cost.endDate && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleStopToday(cost)}
                                aria-label={T.stopToday || 'Stop today'}
                              >
                                <CalendarOff className="w-4 h-4 text-amber-600" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p className="text-xs">{T.stopTodayTooltip || 'Set end date to today (keeps past history)'}</p>
                            </TooltipContent>
                          </Tooltip>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDuplicateCost(cost)}
                          title={T.duplicate || 'Duplicate'}
                        >
                          <Copy className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleEditCost(cost)}
                          title={T.editFixedCost || 'Edit'}
                        >
                          <Edit2 className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setDeletingCost(cost)}
                          className="text-destructive hover:text-destructive"
                          title={T.delete || 'Delete'}
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {/* Mobile Card List */}
          <div className="md:hidden space-y-2.5">
            {filteredCosts.map(({ cost, status, periodAmount }) => (
              <Card key={cost.id} className="p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-sm">{cost.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatDisplayDate(cost.startDate, language)}
                      {cost.endDate ? ` → ${formatDisplayDate(cost.endDate, language)}` : ' → ∞'}
                    </p>
                  </div>
                  {renderStatusBadge(status)}
                </div>
                <div className="flex items-center justify-between text-xs pt-1 border-t">
                  <div>
                    <span className="text-muted-foreground">{frequencyLabels[cost.frequency]}: </span>
                    <span className="font-medium">{formatCurrency(cost.amount)}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{T.inSelectedPeriod || 'In this period'}: </span>
                    <span className="font-semibold text-purple-700 dark:text-purple-300">
                      {formatCurrency(periodAmount)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <Switch
                    checked={cost.isActive}
                    onCheckedChange={(checked) => handleToggleActive(cost, checked)}
                    aria-label={cost.name}
                  />
                  <div className="flex items-center gap-1">
                    {status === 'active' && !cost.endDate && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleStopToday(cost)}
                        title={T.stopToday || 'Stop today'}
                      >
                        <CalendarOff className="w-4 h-4 text-amber-600" />
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => handleDuplicateCost(cost)}>
                      <Copy className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => handleEditCost(cost)}>
                      <Edit2 className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDeletingCost(cost)}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {fixedCosts.length === 0 && (
        <div className="text-center py-8 text-muted-foreground">
          <Settings className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>{T.noFixedCostsYet || 'No fixed costs added yet'}</p>
          <Button onClick={resetFormToAdd} className="mt-4">
            <Plus className="w-4 h-4 mr-2" />
            {T.addFirstFixedCost || 'Add your first fixed cost'}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <TooltipProvider>
      {!embedded && !hideSummary && (
        <Card className="bg-gradient-to-br from-background to-muted/30 border-2">
          <CardHeader className="pb-3">
            <CardTitle className="text-xl font-bold flex items-center gap-2">
              <Settings className="w-6 h-6 text-primary" />
              {T.fixedCosts || 'Fixed Costs'}
              <Tooltip>
                <TooltipTrigger asChild>
                  <HelpCircle className="w-4 h-4 text-muted-foreground cursor-help" />
                </TooltipTrigger>
                <TooltipContent>
                  <p className="text-xs">
                    {T.fixedCostsTooltipTime || 'Fixed costs calculated for the selected period'}
                  </p>
                </TooltipContent>
              </Tooltip>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div
              className="bg-purple-50 dark:bg-purple-950/20 rounded-lg p-4 border border-purple-200 dark:border-purple-800 cursor-pointer hover:shadow-lg transition-shadow group"
              onClick={() => handleDialogOpenChange(true)}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium text-purple-700 dark:text-purple-300">
                    {T.totalFixedCosts || 'Total Fixed Costs'}
                  </p>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Clock className="w-3 h-3 text-purple-600 cursor-help" />
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="text-xs">
                        {T.calculatedForSelectedPeriod || 'Calculated for the selected period'}
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </div>
                <div className="flex items-center gap-2">
                  <DollarSign className="w-5 h-5 text-purple-600 flex-shrink-0" />
                  <Settings className="w-4 h-4 text-purple-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </div>
              <h3 className="text-2xl lg:text-3xl font-bold text-purple-800 dark:text-purple-200 break-all">
                {formatCurrency(totalFixedCosts)}
              </h3>
              <p className="text-xs text-purple-600 dark:text-purple-400 mt-2">
                {fixedCosts.length} {fixedCosts.length === 1 ? (T.fixedCostItem || 'item') : (T.fixedCostItems || 'items')}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {embedded ? (
        manageContent
      ) : (
        <Dialog open={isDialogOpen} onOpenChange={handleDialogOpenChange}>
          <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Settings className="w-5 h-5 text-purple-600" />
                {T.fixedCostsManagement || 'Manage Fixed Costs'}
              </DialogTitle>
            </DialogHeader>
            {manageContent}
          </DialogContent>
        </Dialog>
      )}

      <AlertDialog open={!!deletingCost} onOpenChange={(next) => !next && setDeletingCost(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{T.deleteFixedCostTitle || 'Delete fixed cost?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {(T.deleteFixedCostConfirm || 'This permanently removes "{name}" from all past and future reports.')
                .replace('{name}', deletingCost?.name || '')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{T.cancel || 'Cancel'}</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteCost}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {T.delete || 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  );
}
