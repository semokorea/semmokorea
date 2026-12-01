-- OEM 통화 (2026-12-01): 제안서·견적서·OEM 주문에 통화(KRW|USD|CNY) 추가
-- KRW(원화)만 부가세 10%, USD·CNY는 부가세 없음(vat_amount = 0). 외화는 소수점 2자리 단가가 있어 금액 칸을 NUMERIC(14,2)로 넓힘
-- (INTEGER → NUMERIC 은 값이 그대로 유지되는 안전한 변경)
ALTER TABLE oem_proposals  ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'KRW';
ALTER TABLE oem_quotations ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'KRW';
ALTER TABLE oem_orders     ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'KRW';
ALTER TABLE oem_proposals  ADD CONSTRAINT oem_proposals_currency_chk  CHECK (currency IN ('KRW', 'USD', 'CNY'));
ALTER TABLE oem_quotations ADD CONSTRAINT oem_quotations_currency_chk CHECK (currency IN ('KRW', 'USD', 'CNY'));
ALTER TABLE oem_orders     ADD CONSTRAINT oem_orders_currency_chk     CHECK (currency IN ('KRW', 'USD', 'CNY'));

ALTER TABLE oem_proposal_items  ALTER COLUMN unit_price TYPE NUMERIC(14,2), ALTER COLUMN total_price TYPE NUMERIC(14,2);
ALTER TABLE oem_proposals       ALTER COLUMN total_amount TYPE NUMERIC(14,2), ALTER COLUMN vat_amount TYPE NUMERIC(14,2);
ALTER TABLE oem_quotation_items ALTER COLUMN unit_price TYPE NUMERIC(14,2), ALTER COLUMN total_price TYPE NUMERIC(14,2);
ALTER TABLE oem_quotations      ALTER COLUMN total_amount TYPE NUMERIC(14,2), ALTER COLUMN vat_amount TYPE NUMERIC(14,2), ALTER COLUMN shipping_fee TYPE NUMERIC(14,2);
ALTER TABLE oem_order_items     ALTER COLUMN unit_price TYPE NUMERIC(14,2), ALTER COLUMN total_price TYPE NUMERIC(14,2);
ALTER TABLE oem_orders          ALTER COLUMN total_amount TYPE NUMERIC(14,2), ALTER COLUMN vat_amount TYPE NUMERIC(14,2), ALTER COLUMN shipping_fee TYPE NUMERIC(14,2);
