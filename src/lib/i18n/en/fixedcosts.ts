/**
 * Fixed Costs translations - English
 */
export const en_fixedcosts = {
    // Summary Card
    fixedCostsSummary: 'Fixed Costs Summary',
    avgPerDay: 'Average / Day',
    avgPerMonth: 'Average / Month',
    avgPerYear: 'Average / Year',
    selectedPeriodTotal: 'Selected Period',
    currentMonthlyRate: 'Current / Month',
    currentYearlyRate: 'Current / Year',
    perDayApprox: '~{amount}/day',
    activeItemsCount: '{count} active',
    inSelectedPeriod: 'In this period',
    allTimeLabel: 'All time',

    // Table & Filters
    currentFixedCosts: 'Current Fixed Costs',
    status: 'Status',
    actions: 'Actions',
    filterAll: 'All',
    searchFixedCostsPlaceholder: 'Search fixed costs...',
    noMatchingFixedCosts: 'No matching fixed costs',
    backToList: 'Back to list',

    // Status
    fixedCostStatusActive: 'Active',
    fixedCostStatusInactive: 'Inactive',
    fixedCostStatusScheduled: 'Scheduled',
    fixedCostStatusEnded: 'Ended',
    fixedCostStatusDisabled: 'Disabled',
    fixedCostItem: 'item',
    fixedCostItems: 'items',

    // Empty State
    noFixedCostsYet: 'No fixed costs added yet',
    addFirstFixedCost: 'Add your first fixed cost',

    // Placeholders & Form Helpers
    enterCostNamePlaceholder: 'Enter cost name',
    leaveEmptyOngoing: 'Leave empty if ongoing',
    amortizeToggleLabel: 'Spread cost evenly over time',
    amortizeToggleHint: 'Off: count 100% on start date. On: split evenly until end date.',
    quickDuration6m: '+6m',
    quickDuration1y: '+1y',
    quickDuration2y: '+2y',
    quickDuration3y: '+3y',
    quickPresetsLabel: 'Quick templates',
    presetSoftware: 'Software / SaaS',
    presetRent: 'Workspace / Rent',
    presetInternet: 'Internet / Utilities',
    presetEquipment: 'Equipment (3y)',

    // Preview & Validation
    previewTitle: 'How this will be calculated',
    previewOneOff: 'Counted once ({amount}) on {date}.',
    previewAmortized: 'Spread {amount} over {days} days (≈ {monthly}/month, {daily}/day).',
    previewRecurring: '{amount} {freq} (≈ {monthly}/month, {daily}/day).',
    validationRequiredFields: 'Please enter name and amount',
    validationInvalidAmount: 'Amount must be greater than 0',
    validationEndDateBeforeStart: 'End date cannot be earlier than start date',
    validationEndDateRequiredAmortize: 'Please choose an end date to spread this cost',

    // Quick Actions & Confirmations
    stopToday: 'Stop today',
    stopTodayTooltip: 'Set end date to today (keeps past history)',
    fixedCostStopped: 'Cost ended as of today. Past history is preserved.',
    duplicate: 'Duplicate',
    deleteFixedCostTitle: 'Delete fixed cost?',
    deleteFixedCostConfirm: 'This permanently removes "{name}" from all past and future reports. Tip: Use "Stop today" if you want to keep past history.',

    // Card & Tooltips
    fixedCosts: 'Fixed Costs',
    totalFixedCosts: 'Total Fixed Costs',
    fixedCostsTooltipTime: 'Fixed costs calculated for the selected period',
    calculatedForSelectedPeriod: 'Calculated for the selected period',
    collaboratorCostsLabel: 'Collaborator Costs',

    // Frequency Labels
    frequencyOnce: 'One time',
    frequencyWeekly: 'Weekly',
    frequencyMonthly: 'Monthly',
    frequencyYearly: 'Yearly',
};
