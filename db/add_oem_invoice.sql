-- OEM 주문 세금계산서 발행 여부 (2026-12-01)
-- 주문관리 목록의 [발행전 | 발행완료] 버튼, '계산서 발행전' 필터에 쓴다. 기본은 발행전.
ALTER TABLE oem_orders ADD COLUMN IF NOT EXISTS invoice_issued BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE oem_orders ADD COLUMN IF NOT EXISTS invoice_dt DATE;   -- 발행완료로 바꾼 날(KST). 발행전으로 되돌리면 NULL
