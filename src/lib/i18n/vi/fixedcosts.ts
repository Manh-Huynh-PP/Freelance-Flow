/**
 * Fixed Costs translations - Vietnamese
 */
export const vi_fixedcosts = {
    // Summary Card
    fixedCostsSummary: 'Tổng hợp chi phí cố định',
    avgPerDay: 'Trung bình / Ngày',
    avgPerMonth: 'Trung bình / Tháng',
    avgPerYear: 'Trung bình / Năm',
    selectedPeriodTotal: 'Trong kỳ đang xem',
    currentMonthlyRate: 'Mức chi hiện tại / Tháng',
    currentYearlyRate: 'Dự chi hiện tại / Năm',
    perDayApprox: '~{amount}/ngày',
    activeItemsCount: '{count} đang áp dụng',
    inSelectedPeriod: 'Trong kỳ này',
    allTimeLabel: 'Tất cả thời gian',

    // Table & Filters
    currentFixedCosts: 'Chi phí cố định hiện tại',
    status: 'Trạng thái',
    actions: 'Thao tác',
    filterAll: 'Tất cả',
    searchFixedCostsPlaceholder: 'Tìm chi phí cố định...',
    noMatchingFixedCosts: 'Không tìm thấy chi phí nào phù hợp',
    backToList: 'Quay lại danh sách',

    // Status
    fixedCostStatusActive: 'Đang hoạt động',
    fixedCostStatusInactive: 'Không hoạt động',
    fixedCostStatusScheduled: 'Sắp áp dụng',
    fixedCostStatusEnded: 'Đã kết thúc',
    fixedCostStatusDisabled: 'Đã tắt',
    fixedCostItem: 'mục',
    fixedCostItems: 'mục',

    // Empty State
    noFixedCostsYet: 'Chưa có chi phí cố định nào',
    addFirstFixedCost: 'Thêm chi phí cố định đầu tiên',

    // Placeholders & Form Helpers
    enterCostNamePlaceholder: 'Nhập tên chi phí',
    leaveEmptyOngoing: 'Để trống nếu lặp vô thời hạn',
    amortizeToggleLabel: 'Chia đều chi phí theo thời gian (Khấu hao)',
    amortizeToggleHint: 'Tắt: tính 100% vào ngày bắt đầu. Bật: chia đều đến ngày kết thúc.',
    quickDuration6m: '+6 tháng',
    quickDuration1y: '+1 năm',
    quickDuration2y: '+2 năm',
    quickDuration3y: '+3 năm',
    quickPresetsLabel: 'Mẫu gợi ý nhanh',
    presetSoftware: 'Phần mềm / SaaS',
    presetRent: 'Thuê phòng / Không gian',
    presetInternet: 'Internet / Điện nước',
    presetEquipment: 'Thiết bị (Khấu hao 3 năm)',

    // Preview & Validation
    previewTitle: 'Xem trước cách tính',
    previewOneOff: 'Tính 1 lần trọn gói ({amount}) vào ngày {date}.',
    previewAmortized: 'Chia đều {amount} trong {days} ngày (≈ {monthly}/tháng, {daily}/ngày).',
    previewRecurring: '{amount} {freq} (≈ {monthly}/tháng, {daily}/ngày).',
    validationRequiredFields: 'Vui lòng nhập tên và số tiền',
    validationInvalidAmount: 'Số tiền phải lớn hơn 0',
    validationEndDateBeforeStart: 'Ngày kết thúc không được nhỏ hơn ngày bắt đầu',
    validationEndDateRequiredAmortize: 'Vui lòng chọn ngày kết thúc để chia đều chi phí',

    // Quick Actions & Confirmations
    stopToday: 'Dừng từ hôm nay',
    stopTodayTooltip: 'Đặt ngày kết thúc là hôm nay (giữ nguyên lịch sử cũ)',
    fixedCostStopped: 'Đã dừng chi phí từ hôm nay. Lịch sử các kỳ trước vẫn được giữ nguyên.',
    duplicate: 'Nhân bản',
    deleteFixedCostTitle: 'Xóa chi phí cố định?',
    deleteFixedCostConfirm: 'Thao tác này sẽ xóa vĩnh viễn "{name}" khỏi mọi báo cáo quá khứ và tương lai. Mẹo: Dùng "Dừng từ hôm nay" nếu bạn muốn giữ lịch sử cũ.',

    // Card & Tooltips
    fixedCosts: 'Chi phí cố định',
    totalFixedCosts: 'Tổng chi phí cố định',
    fixedCostsTooltipTime: 'Chi phí cố định được tính theo thời gian đã chọn',
    calculatedForSelectedPeriod: 'Tính toán cho khoảng thời gian đã chọn',
    collaboratorCostsLabel: 'Chi phí CTV',

    // Frequency Labels
    frequencyOnce: 'Một lần',
    frequencyWeekly: 'Hàng tuần',
    frequencyMonthly: 'Hàng tháng',
    frequencyYearly: 'Hàng năm',
};
