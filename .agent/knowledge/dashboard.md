## [2026-05-24] Thêm tính năng Export Excel cho Business Dashboard
**Mode**: B (FEATURE)
**Files**:
- Read: `src/components/ai/BusinessDashboard.tsx`, `src/lib/excel-backup-service.ts`, `src/ai/analytics/business-intelligence-helpers.ts`
- Edited: `src/components/ai/BusinessDashboard.tsx`
- Created: `src/lib/export-financial-report.ts`

**Architecture decisions**: 
- Sử dụng `exceljs` để sinh file `.xlsx` trực tiếp ở Client Side nhằm bảo mật dữ liệu và tiết kiệm server resource. 
- Tách riêng hàm export ra thư mục `src/lib/` thay vì đặt trực tiếp trong component `BusinessDashboard.tsx` để code UI sạch sẽ và dễ maintain. Hàm lấy toàn bộ appData và dateRange để tự phân tích lại thành các bảng biểu.

**Changes**: 
- Tạo hàm `exportFinancialReportToExcel` gen ra 4 sheets: Summary, Revenue Items, Cost Items (gồm Fixed và Collaborator costs), Future & Lost Revenue.
- Thêm nút **Export Report** vào `BusinessDashboard.tsx` nằm ngay bên cạnh nút **Analyze with AI**, sử dụng chung state `isExporting` và loading spinner (lucide-react).

**Gotchas**: 
- Cần chú ý format tiền tệ trong file Excel, hiện tại đang fix dùng `Intl.NumberFormat` theo `currency` setting của app.
- Khi user tải báo cáo, các con số được generate chính xác theo period date range hiện tại đang chọn trên giao diện.

**Criteria passed**: Yes


## [2026-11-27] Tái kiến trúc logic & UX tính năng Chi phí cố định (Fixed Costs)
**Mode**: A + B (FIX & UX REDESIGN)
**Files**:
- Read: `src/components/ai/business/FixedCostsCard.tsx`, `src/components/ai/business/FinancialSummaryCard.tsx`, `src/ai/analytics/business-intelligence-helpers.ts`, `src/lib/supabase-data-service.ts`, `src/lib/export-financial-report.ts`, `src/lib/i18n/docs-translations.ts`
- Created: `src/lib/helpers/fixed-cost-calculator.ts`, `src/tests/fixed-cost-calculator.test.ts`
- Edited: `src/lib/supabase-data-service.ts`, `src/ai/analytics/business-intelligence-helpers.ts`, `src/components/ai/business/FinancialSummaryCard.tsx`, `src/components/ai/business/FixedCostsCard.tsx`, `src/lib/i18n/vi/fixedcosts.ts`, `src/lib/i18n/en/fixedcosts.ts`, `src/lib/i18n/docs-translations.ts`

**Architecture decisions**:
- Cô lập toàn bộ công thức chi phí cố định vào 1 nguồn sự thật duy nhất (`fixed-cost-calculator.ts`), xây dựng trên hàm phân bổ theo tháng lịch (`distributeCostByMonth`) để đảm bảo tuyệt đối tổng các tháng trên biểu đồ bằng tổng Summary, Dialog chi tiết và file Export Excel.
- Dùng chuẩn ngày lịch nguyên (Date-only `CalendarDate` không phụ thuộc giờ phút và xử lý tương thích chuỗi `YYYY-MM-DDT00:00:00.000Z` cũ) kết hợp tỷ lệ ngày thực tế của từng tháng lịch (`overlap / daysInMonth`) thay cho hằng số `30.44` / `365.25`.
- Với `once` có `endDate` (khấu hao), chế độ All Time tính trọn đến `endDate` theo quyết định của user. Giữ form tối giản (không thêm `category`).
- Bỏ nested Dialog trong `FixedCostsCard` bằng `viewMode: 'list' | 'form'`, thêm nút 1-click "Dừng từ hôm nay" (đặt `endDate = today` để bảo toàn lịch sử quá khứ), công tắc chia đều chi phí cho khoản `once`, Live Preview và `AlertDialog` xác nhận xóa.

**Changes**:
- Sửa lỗi `isActive: false` bị ép thành `true` khi load lại trang trong `supabase-data-service.ts`.
- Xóa toàn bộ 4 bản copy công thức cũ gây lệch số liệu giữa `FinancialSummaryCard`, `calculateFinancialSummary`, `calculateFixedCostDetails`, `calculateMonthlyFinancials`, và `FixedCostsCard`.
- Cập nhật đầy đủ song ngữ Việt/Anh và tài liệu hướng dẫn trong `docs-translations.ts`.

**Gotchas**:
- Chuỗi ISO UTC nửa đêm cũ (`YYYY-MM-DDT00:00:00.000Z`) khi parse qua `new Date()` ở múi giờ dương/âm có thể bị lệch ngày nếu không bắt regex trước; `parseCalendarDate` đã xử lý riêng trường hợp này.

**Criteria passed**: Yes (TypeScript & Vitest verified)
